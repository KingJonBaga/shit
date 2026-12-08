"""What a signed-in mother records about herself on the patient pages.

Every row belongs to one user account (users.id), so each mother only ever sees her own data.

patient_profiles              — one row per mother: contact details, due date, baseline and emergency contact
patient_readings              — blood pressure, weight and other readings she logs at home
patient_checklist_items       — which checklist items she has ticked (care plan, visit prep, postpartum)
patient_appointment_requests  — reschedule and cancel requests for her visits
patient_documents             — files she uploads (scans, lab results, letters)
"""
import base64
import binascii
import re
from datetime import date, timedelta

from common import account_id, query_all, query_one, table_columns

PATIENT_ROLES = ["mother", "patient"]

# Profile fields the patient pages can edit, in the order they are shown.
PROFILE_COLUMNS = [
    "full_name", "date_of_birth", "phone", "email", "street_address", "city_postcode", "expected_due_date",
    "occupation", "marital_status", "preferred_language",
    "blood_type", "height", "pre_pregnancy_weight",
    "emergency_contact_name", "emergency_contact_relationship", "emergency_contact_phone",
    "insurance_provider", "insurance_policy_number", "insurance_coverage",
]

CHECKLISTS = ["care_plan", "visit_preparation", "postpartum"]
MAX_DOCUMENT_BYTES = 700 * 1024  # stays under the server's 1 MB request limit once base64-encoded
ALLOWED_DOCUMENT_TYPES = {
    "application/pdf", "image/jpeg", "image/png", "text/plain",
    "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
}


def setup_patient_records(db):
    profile_columns = ",\n          ".join(f"{column:<32} TEXT NOT NULL DEFAULT ''" for column in PROFILE_COLUMNS)
    db.execute(
        f"""
        CREATE TABLE IF NOT EXISTS patient_profiles (
          user_id                          INTEGER PRIMARY KEY REFERENCES users(id),
          {profile_columns},
          updated_at                       TEXT NOT NULL DEFAULT (datetime('now'))
        )
        """
    )
    # Databases made before a column was added get it here.
    existing = table_columns(db, "patient_profiles")
    for column in PROFILE_COLUMNS:
        if column not in existing:
            db.execute(f"ALTER TABLE patient_profiles ADD COLUMN {column} TEXT NOT NULL DEFAULT ''")
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS patient_readings (
          id                INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id           INTEGER NOT NULL REFERENCES users(id),
          systolic          INTEGER NOT NULL,
          diastolic         INTEGER NOT NULL,
          weight_kg         REAL,
          fetal_heart_rate  INTEGER,
          glucose_mmol      REAL,
          note              TEXT NOT NULL DEFAULT '',
          bp_status         TEXT NOT NULL,
          recorded_at       TEXT NOT NULL DEFAULT (datetime('now'))
        )
        """
    )
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS patient_checklist_items (
          user_id     INTEGER NOT NULL REFERENCES users(id),
          checklist   TEXT NOT NULL,
          item        TEXT NOT NULL,
          checked     INTEGER NOT NULL DEFAULT 0,
          updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (user_id, checklist, item)
        )
        """
    )
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS patient_appointment_requests (
          id            INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id       INTEGER NOT NULL REFERENCES users(id),
          appointment   TEXT NOT NULL,
          request       TEXT NOT NULL CHECK (request IN ('reschedule', 'cancel')),
          new_date      TEXT NOT NULL DEFAULT '',
          new_time      TEXT NOT NULL DEFAULT '',
          reason        TEXT NOT NULL DEFAULT '',
          requested_at  TEXT NOT NULL DEFAULT (datetime('now'))
        )
        """
    )
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS patient_documents (
          id            INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id       INTEGER NOT NULL REFERENCES users(id),
          file_name     TEXT NOT NULL,
          content_type  TEXT NOT NULL,
          size_bytes    INTEGER NOT NULL,
          data          BLOB NOT NULL,
          uploaded_at   TEXT NOT NULL DEFAULT (datetime('now'))
        )
        """
    )


# ── Helpers ──────────────────────────────────────────────────────────────────

def _error(status, message):
    return {"status": status, "error": message}


def _number(value, low, high, label, integer=False, required=False):
    """Returns (number or None, error message or None)."""
    if value in (None, ""):
        return (None, f"Enter {label}.") if required else (None, None)
    try:
        number = int(value) if integer else round(float(value), 1)
    except (TypeError, ValueError):
        return None, f"{label.capitalize()} must be a number."
    if not low <= number <= high:
        return None, f"{label.capitalize()} must be between {low} and {high}."
    return number, None


def bp_status(systolic, diastolic):
    if systolic >= 140 or diastolic >= 90:
        return "High"
    if systolic < 90 or diastolic < 60:
        return "Low"
    return "Normal"


# ── Everything for one mother ────────────────────────────────────────────────

def get_record(db, user):
    uid = user["id"]
    profile = query_one(db, "SELECT * FROM patient_profiles WHERE user_id = ?", (uid,))
    if profile:
        profile = {column: profile[column] for column in PROFILE_COLUMNS}
    else:
        # First visit: start from what the account already knows.
        profile = {column: "" for column in PROFILE_COLUMNS}
        profile.update(full_name=user.get("name") or "", email=user.get("email") or "")
    return {
        "profile": profile,
        "readings": query_all(
            db,
            """SELECT id, systolic, diastolic, weight_kg, fetal_heart_rate, glucose_mmol, note, bp_status, recorded_at
               FROM patient_readings WHERE user_id = ? ORDER BY id DESC LIMIT 50""",
            (uid,),
        ),
        "checklists": query_all(
            db, "SELECT checklist, item, checked FROM patient_checklist_items WHERE user_id = ?", (uid,)
        ),
        "appointmentRequests": query_all(
            db,
            """SELECT id, appointment, request, new_date, new_time, reason, requested_at
               FROM patient_appointment_requests WHERE user_id = ? ORDER BY id""",
            (uid,),
        ),
        "documents": list_documents(db, user),
    }


# ── Profile ──────────────────────────────────────────────────────────────────

def save_profile(db, user, data):
    """Saves the profile fields that were sent; fields not sent keep their saved value."""
    values = {}
    for column in PROFILE_COLUMNS:
        if column not in data:
            continue
        value = str(data.get(column) or "").strip()
        if len(value) > 200:
            return _error(400, "Each profile field can be up to 200 characters.")
        values[column] = value
    if not values.get("full_name", "x"):
        return _error(400, "Enter your full name.")
    if values.get("email") and not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", values["email"]):
        return _error(400, "Enter a valid email address.")
    if values.get("expected_due_date") and not _parse_date(values["expected_due_date"]):
        return _error(400, "Enter the due date as YYYY-MM-DD.")
    if not query_one(db, "SELECT user_id FROM patient_profiles WHERE user_id = ?", (user["id"],)):
        db.execute(
            "INSERT INTO patient_profiles (user_id, full_name, email) VALUES (?, ?, ?)",
            (user["id"], user.get("name") or "", user.get("email") or ""),
        )
    if values:
        assignments = ", ".join(f"{column} = ?" for column in values)
        db.execute(
            f"UPDATE patient_profiles SET {assignments}, updated_at = datetime('now') WHERE user_id = ?",
            (*values.values(), user["id"]),
        )
    if values.get("full_name"):
        # Keep the caseload the care team sees in step with her name.
        db.execute("UPDATE patients SET name = ? WHERE user_id = ?", (values["full_name"], user["id"]))
    profile = query_one(db, "SELECT * FROM patient_profiles WHERE user_id = ?", (user["id"],))
    return {"profile": {column: profile[column] for column in PROFILE_COLUMNS}}


# ── Readings ─────────────────────────────────────────────────────────────────

def add_reading(db, user, data):
    checks = [
        ("systolic", _number(data.get("systolic"), 60, 250, "the top blood pressure number", integer=True, required=True)),
        ("diastolic", _number(data.get("diastolic"), 30, 160, "the bottom blood pressure number", integer=True, required=True)),
        ("weight_kg", _number(data.get("weight"), 30, 250, "weight")),
        ("fetal_heart_rate", _number(data.get("fetalHeartRate"), 60, 220, "baby heart rate", integer=True)),
        ("glucose_mmol", _number(data.get("glucose"), 1, 35, "blood glucose")),
    ]
    values = {}
    for column, (number, message) in checks:
        if message:
            return _error(400, message)
        values[column] = number
    note = str(data.get("note") or "").strip()
    if len(note) > 500:
        return _error(400, "Notes can be up to 500 characters.")
    status = bp_status(values["systolic"], values["diastolic"])
    cursor = db.execute(
        """INSERT INTO patient_readings
           (user_id, systolic, diastolic, weight_kg, fetal_heart_rate, glucose_mmol, note, bp_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
        (user["id"], values["systolic"], values["diastolic"], values["weight_kg"],
         values["fetal_heart_rate"], values["glucose_mmol"], note, status),
    )
    return {"reading": query_one(db, "SELECT * FROM patient_readings WHERE id = ?", (cursor.lastrowid,))}


# ── Checklists ───────────────────────────────────────────────────────────────

def set_checklist_item(db, user, data):
    checklist = str(data.get("checklist") or "")
    item = str(data.get("item") or "").strip()
    if checklist not in CHECKLISTS:
        return _error(400, "Unknown checklist.")
    if not item or len(item) > 200:
        return _error(400, "Checklist item is missing or too long.")
    checked = 1 if data.get("checked") else 0
    db.execute(
        """INSERT INTO patient_checklist_items (user_id, checklist, item, checked) VALUES (?, ?, ?, ?)
           ON CONFLICT(user_id, checklist, item) DO UPDATE SET checked = excluded.checked, updated_at = datetime('now')""",
        (user["id"], checklist, item, checked),
    )
    return {"item": {"checklist": checklist, "item": item, "checked": checked}}


# ── Appointment requests ─────────────────────────────────────────────────────

def add_appointment_request(db, user, data):
    appointment = str(data.get("appointment") or "").strip()
    request = data.get("request")
    if not appointment or len(appointment) > 200:
        return _error(400, "Appointment is missing.")
    if request not in ("reschedule", "cancel"):
        return _error(400, "Request must be reschedule or cancel.")
    new_date = str(data.get("newDate") or "")
    new_time = str(data.get("newTime") or "")
    reason = str(data.get("reason") or "").strip()[:500]
    if request == "reschedule":
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", new_date) or not re.match(r"^\d{2}:\d{2}$", new_time):
            return _error(400, "Choose a new date and time.")
    else:
        new_date = new_time = ""
    cursor = db.execute(
        """INSERT INTO patient_appointment_requests (user_id, appointment, request, new_date, new_time, reason)
           VALUES (?, ?, ?, ?, ?, ?)""",
        (user["id"], appointment, request, new_date, new_time, reason),
    )
    return {"request": query_one(db, "SELECT * FROM patient_appointment_requests WHERE id = ?", (cursor.lastrowid,))}


# ── Documents ────────────────────────────────────────────────────────────────

def list_documents(db, user):
    return query_all(
        db,
        """SELECT id, file_name, content_type, size_bytes, uploaded_at
           FROM patient_documents WHERE user_id = ? ORDER BY id DESC""",
        (user["id"],),
    )


def add_document(db, user, data):
    name = str(data.get("fileName") or "").strip()
    content_type = str(data.get("contentType") or "application/octet-stream")
    if not name or len(name) > 200:
        return _error(400, "File name is missing or too long.")
    if content_type not in ALLOWED_DOCUMENT_TYPES:
        return _error(400, "Upload a PDF, image, Word or text file.")
    try:
        raw = base64.b64decode(str(data.get("data") or ""), validate=True)
    except (binascii.Error, ValueError):
        return _error(400, "The file could not be read.")
    if not raw:
        return _error(400, "The file is empty.")
    if len(raw) > MAX_DOCUMENT_BYTES:
        return _error(400, "Files can be up to 700 KB.")
    cursor = db.execute(
        "INSERT INTO patient_documents (user_id, file_name, content_type, size_bytes, data) VALUES (?, ?, ?, ?, ?)",
        (user["id"], name, content_type, len(raw), raw),
    )
    return {"document": query_one(
        db, "SELECT id, file_name, content_type, size_bytes, uploaded_at FROM patient_documents WHERE id = ?",
        (cursor.lastrowid,),
    )}


def get_document(db, user, document_id):
    row = query_one(
        db,
        "SELECT id, file_name, content_type, size_bytes, data FROM patient_documents WHERE id = ? AND user_id = ?",
        (document_id, user["id"]),
    )
    if not row:
        return None
    row = dict(row)
    row["data"] = base64.b64encode(row["data"]).decode("ascii")
    return row


def delete_document(db, user, document_id):
    cursor = db.execute("DELETE FROM patient_documents WHERE id = ? AND user_id = ?", (document_id, user["id"]))
    return cursor.rowcount > 0


# ── Registration ─────────────────────────────────────────────────────────────

PHONE_RE = re.compile(r"^\+?[0-9 ()\-]{7,20}$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _parse_date(value):
    if not DATE_RE.match(str(value or "")):
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def check_registration_details(data, today=None):
    """Checks the details a mother gives when she signs up.
    Returns ({column: value}, None) or (None, error message)."""
    today = today or date.today()
    phone = str(data.get("phone") or "").strip()
    address = str(data.get("address") or "").strip()
    born = _parse_date(data.get("dateOfBirth"))
    due_text = str(data.get("dueDate") or "").strip()
    if not PHONE_RE.match(phone):
        return None, "Please enter a valid phone number."
    if not born:
        return None, "Please enter your date of birth."
    age = (today - born).days / 365.25
    if not 10 <= age <= 60:
        return None, "Please check your date of birth."
    if len(address) < 3 or len(address) > 200:
        return None, "Please enter your home address."
    due = None
    if due_text:
        due = _parse_date(due_text)
        if not due or not (today - timedelta(weeks=8) <= due <= today + timedelta(weeks=42)):
            return None, "Please check your expected due date."
    return {
        "phone": phone,
        "date_of_birth": born.isoformat(),
        "street_address": address,
        "expected_due_date": due.isoformat() if due else "",
    }, None


def _gestation(due, today):
    """Weeks and days of pregnancy from the due date (40 weeks), or '' when unknown."""
    if not due:
        return ""
    days = 280 - (due - today).days
    if days < 0:
        return ""
    if days > 280:
        return f"Postpartum · week {max(1, (days - 280) // 7)}"
    return f"{days // 7}w {days % 7}d"


def create_registration_records(db, user, details, today=None):
    """Saves a new mother's profile and adds her to the care team's caseload."""
    today = today or date.today()
    profile = {column: "" for column in PROFILE_COLUMNS}
    profile.update(full_name=user["name"], email=user["email"], **details)
    columns = ", ".join(PROFILE_COLUMNS)
    db.execute(
        f"INSERT INTO patient_profiles (user_id, {columns}) VALUES (?, {', '.join('?' for _ in PROFILE_COLUMNS)})",
        (user["id"], *profile.values()),
    )
    add_to_caseload(db, user, details.get("expected_due_date", ""), today)


def add_to_caseload(db, user, due_text="", today=None):
    """Adds a registered mother to the patients table the care team works from (once)."""
    today = today or date.today()
    if query_one(db, "SELECT id FROM patients WHERE user_id = ?", (user["id"],)):
        return
    patient_id = account_id(user["id"])
    due = _parse_date(due_text)
    gestation = _gestation(due, today)
    stage = "New patient" + (f" · due {due.strftime('%d %b %Y')}" if due else "")
    db.execute(
        """INSERT INTO patients (id, user_id, name, display_id, stage, gestation, update_text, status, flag, history)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'Needs review', 'New registration', ?)""",
        (patient_id, user["id"], user["name"], patient_id, stage, gestation,
         f"Registered online on {today.strftime('%d %b %Y')}", "Signed up through the patient registration page"),
    )


def backfill_registered_mothers(db):
    """Mothers who signed up before registration saved a full record get a profile row and a
    caseload entry, so every registered mother is in the database the same way."""
    mothers = query_all(
        db, "SELECT id, name, email FROM users WHERE role IN ('mother', 'patient') AND status = 'active'"
    )
    for user in mothers:
        if not query_one(db, "SELECT user_id FROM patient_profiles WHERE user_id = ?", (user["id"],)):
            db.execute(
                "INSERT INTO patient_profiles (user_id, full_name, email) VALUES (?, ?, ?)",
                (user["id"], user["name"], user["email"]),
            )
        if query_one(db, "SELECT id FROM patients WHERE user_id = ?", (user["id"],)):
            continue
        # A sample record with the same name is this mother: link it instead of adding a copy.
        same_name = query_one(db, "SELECT id FROM patients WHERE name = ? AND user_id IS NULL", (user["name"],))
        if same_name:
            db.execute("UPDATE patients SET user_id = ? WHERE id = ?", (user["id"], same_name["id"]))
        else:
            add_to_caseload(db, user)
