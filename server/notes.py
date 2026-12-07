"""Caseload notes: short follow-up notes the care team writes for their list of patients."""
import re

from common import query_all, query_one


def setup_notes(db):
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS caseload_notes (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          author      TEXT NOT NULL,
          body        TEXT NOT NULL,
          created_at  TEXT NOT NULL DEFAULT (datetime('now'))
        )
        """
    )
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS contact_messages (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          name        TEXT NOT NULL,
          email       TEXT NOT NULL,
          phone       TEXT NOT NULL DEFAULT '',
          body        TEXT NOT NULL,
          created_at  TEXT NOT NULL DEFAULT (datetime('now'))
        )
        """
    )


EMAIL_PATTERN = r"^[^@\s]+@[^@\s]+\.[^@\s]+$"


def add_contact_message(db, body):
    """Saves a general enquiry from the public contact form. Returns {"message": ...} or {"status", "error"}."""
    name = str(body.get("name") or "").strip()
    email = str(body.get("email") or "").strip()
    phone = str(body.get("phone") or "").strip()
    text = str(body.get("comment") or "").strip()
    if not name or not email or not text:
        return {"status": 400, "error": "Enter your name, email and a message."}
    if not re.match(EMAIL_PATTERN, email):
        return {"status": 400, "error": "Enter a valid email address."}
    if len(name) > 120 or len(email) > 200 or len(phone) > 40:
        return {"status": 400, "error": "Name, email or phone is too long."}
    if len(text) > 2000:
        return {"status": 400, "error": "Messages can be up to 2,000 characters."}
    cursor = db.execute(
        "INSERT INTO contact_messages (name, email, phone, body) VALUES (?, ?, ?, ?)", (name, email, phone, text)
    )
    message = query_one(
        db, "SELECT id, name, email, phone, body, created_at FROM contact_messages WHERE id = ?", (cursor.lastrowid,)
    )
    return {"message": message}


def list_contact_messages(db, limit=100):
    return query_all(
        db, "SELECT id, name, email, phone, body, created_at FROM contact_messages ORDER BY id DESC LIMIT ?", (limit,)
    )


def list_notes(db, limit=50):
    return query_all(
        db, "SELECT id, author, body, created_at FROM caseload_notes ORDER BY id DESC LIMIT ?", (limit,)
    )


def add_note(db, user, body):
    """Returns {"note": ...} or {"status", "error"}."""
    text = str(body or "").strip()
    if not text:
        return {"status": 400, "error": "Enter a follow-up note first."}
    if len(text) > 1000:
        return {"status": 400, "error": "Notes can be up to 1,000 characters."}
    cursor = db.execute("INSERT INTO caseload_notes (author, body) VALUES (?, ?)", (user["name"], text))
    note = query_one(db, "SELECT id, author, body, created_at FROM caseload_notes WHERE id = ?", (cursor.lastrowid,))
    return {"note": note}
