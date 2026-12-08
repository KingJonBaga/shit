"""Patient appointment booking (dashboard schedule).

A booking is saved as a clinic visit in the `visits` table, so it also appears on the
staff schedule. Rules enforced here:
- Only weekdays (Monday to Friday), today or later.
- Only the fixed appointment times in SLOT_TIMES.
- A time that is already taken cannot be booked again (conflict check).
- A patient sees which times are taken, but never another patient's name or details.
"""
import re
from datetime import date, datetime, timezone

from common import query_all, query_one, table_columns, text

BOOKING_ROLES = ("mother",)

SLOT_TIMES = [
    "09:00", "09:30", "10:00", "10:30", "11:00", "11:30", "12:00",
    "13:00", "13:30", "14:00", "14:30", "15:00", "15:30",
]

VISIT_TYPES = (
    "Prenatal check-up",
    "Blood pressure check",
    "Antenatal class",
    "Question for the care team",
)

CLINIC_LOCATION = "Bayview Women's Health"
DATE_RE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")


def setup_bookings(db):
    """New bookings made by a mother are marked unseen until someone in the care team opens them."""
    if "seen_by_care_team" not in table_columns(db, "visits"):
        # Visits that already exist count as seen; only new bookings show as new.
        db.execute("ALTER TABLE visits ADD COLUMN seen_by_care_team INTEGER NOT NULL DEFAULT 1")
    if "booked_at" not in table_columns(db, "visits"):
        db.execute("ALTER TABLE visits ADD COLUMN booked_at TEXT NOT NULL DEFAULT ''")


def _today():
    return datetime.now(timezone.utc).date()


def _parse_day(value):
    """Returns a date for a weekday today or later, or an error dict."""
    if not DATE_RE.fullmatch(str(value or "")):
        return None, {"status": 400, "error": "Please choose a date."}
    try:
        day = date.fromisoformat(value)
    except ValueError:
        return None, {"status": 400, "error": "Please choose a valid date."}
    if day < _today():
        return None, {"status": 400, "error": "You cannot book a date in the past."}
    if day.weekday() > 4:
        return None, {"status": 400, "error": "Appointments are on weekdays (Monday to Friday)."}
    return day, None


def availability(db, user, day_value):
    """Returns every appointment time for the day, with its status.
    status: 'free' (can book), 'booked' (taken by someone else, no details), 'yours' (your own)."""
    day, error = _parse_day(day_value)
    if error:
        return error
    rows = query_all(
        db,
        "SELECT starts_at, created_by FROM visits WHERE starts_on = ?",
        (day.isoformat(),),
    )
    taken = {row["starts_at"]: row["created_by"] for row in rows}
    slots = []
    for time in SLOT_TIMES:
        if time not in taken:
            status = "free"
        elif taken[time] == user["email"]:
            status = "yours"
        else:
            status = "booked"
        slots.append({"time": time, "status": status})
    return {"date": day.isoformat(), "slots": slots}


def book(db, user, data):
    """Books a time for the signed-in patient. Returns {"booking": ...} or {"status", "error"}."""
    day, error = _parse_day(data.get("date"))
    if error:
        return error
    time = str(data.get("time") or "")
    if time not in SLOT_TIMES:
        return {"status": 400, "error": "Please choose one of the listed times."}
    visit_type = text(data.get("visitType"))
    if visit_type not in VISIT_TYPES:
        return {"status": 400, "error": "Please choose a visit type."}
    if query_one(db, "SELECT id FROM visits WHERE starts_on = ? AND starts_at = ?", (day.isoformat(), time)):
        return {"status": 409, "error": "That time is already booked. Please choose another time."}
    patient = query_one(db, "SELECT id FROM patients WHERE user_id = ?", (user["id"],))
    cursor = db.execute(
        """
        INSERT INTO visits (patient_id, patient_name, starts_on, starts_at, title, clinician, location, room, status,
                            created_by, seen_by_care_team, booked_at)
        VALUES (?, ?, ?, ?, ?, '', ?, '', 'scheduled', ?, 0, datetime('now'))
        """,
        (patient["id"] if patient else None, user["name"], day.isoformat(), time, visit_type, CLINIC_LOCATION, user["email"]),
    )
    if patient:
        _update_next_visit(db, patient["id"])
    row = query_one(db, "SELECT id, starts_on, starts_at, title, location FROM visits WHERE id = ?", (cursor.lastrowid,))
    return {"booking": row}


def _update_next_visit(db, patient_id):
    """Shows the mother's soonest upcoming visit as 'Next visit' on her caseload record."""
    visit = query_one(
        db,
        """SELECT starts_on, starts_at, title FROM visits
           WHERE patient_id = ? AND starts_on >= ? AND status != 'cancelled'
           ORDER BY starts_on, starts_at LIMIT 1""",
        (patient_id, _today().isoformat()),
    )
    if not visit:
        return
    day = date.fromisoformat(visit["starts_on"])
    hour, minute = (int(part) for part in visit["starts_at"].split(":"))
    clock = f"{(hour % 12) or 12}:{minute:02d} {'AM' if hour < 12 else 'PM'}"
    label = f"{day.strftime('%a')}, {day.strftime('%b')} {day.day} · {clock} · {visit['title']}"
    db.execute("UPDATE patients SET appointment = ?, updated_at = datetime('now') WHERE id = ?", (label, patient_id))


def my_bookings(db, user):
    return query_all(
        db,
        """SELECT id, starts_on, starts_at, title, location FROM visits
           WHERE created_by = ? AND starts_on >= ? ORDER BY starts_on, starts_at""",
        (user["email"], _today().isoformat()),
    )


# ── Care team: new bookings ──────────────────────────────────────────────────

def recent_bookings(db, limit=20):
    """Visits mothers booked themselves, newest first, with whether the care team has seen them."""
    rows = query_all(
        db,
        """SELECT v.id, v.patient_id, v.patient_name, v.starts_on, v.starts_at, v.title, v.location, v.status,
                  v.seen_by_care_team, v.booked_at
           FROM visits v JOIN users u ON u.email = v.created_by
           WHERE u.role IN ('mother', 'patient') AND v.starts_on >= ?
           ORDER BY v.id DESC LIMIT ?""",
        (_today().isoformat(), limit),
    )
    for row in rows:
        row["seen"] = bool(row.pop("seen_by_care_team"))
    return rows


def mark_seen(db, visit_id=None):
    """Marks one booking (or every booking when visit_id is None) as seen. Returns how many changed."""
    if visit_id is None:
        return db.execute("UPDATE visits SET seen_by_care_team = 1 WHERE seen_by_care_team = 0").rowcount
    return db.execute("UPDATE visits SET seen_by_care_team = 1 WHERE id = ?", (visit_id,)).rowcount
