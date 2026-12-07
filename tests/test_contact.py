"""Tests for the public contact form endpoint (POST /api/contact) and the admin list."""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "server"))
sys.path.insert(0, str(ROOT / "tests"))

from app import create_app  # noqa: E402
from db import open_database  # noqa: E402
from test_api import Client, STAFF_PASSWORD  # noqa: E402


class ContactTests(unittest.TestCase):
    def setUp(self):
        self.db = open_database(":memory:", shared_password=STAFF_PASSWORD)
        self.client = Client(create_app(self.db, log=lambda line: None), [])

    def tearDown(self):
        self.db.close()

    def test_anyone_can_send_a_message(self):
        res = self.client.request("POST", "/api/contact", body={
            "name": "Ana", "email": "ana@example.com", "phone": "", "comment": "Do you have weekend hours?"})
        self.assertEqual(res.status, 201)
        self.assertTrue(res.data["ok"])
        row = self.db.execute("SELECT name, body FROM contact_messages").fetchone()
        self.assertEqual(tuple(row), ("Ana", "Do you have weekend hours?"))

    def test_missing_fields_are_rejected(self):
        res = self.client.request("POST", "/api/contact", body={"name": "Ana", "email": "", "comment": "Hi"})
        self.assertEqual(res.status, 400)

    def test_bad_email_is_rejected(self):
        res = self.client.request("POST", "/api/contact", body={"name": "Ana", "email": "nope", "comment": "Hi"})
        self.assertEqual(res.status, 400)

    def test_only_admins_can_list_messages(self):
        self.client.request("POST", "/api/contact", body={"name": "Ana", "email": "ana@example.com", "comment": "Hi"})
        self.assertEqual(self.client.request("GET", "/api/contact").status, 401)
        admin = self.db.execute("SELECT email FROM users WHERE role IN ('admin','sysadmin','rhu_admin') LIMIT 1").fetchone()[0]
        token = self.client.sign_in(admin, STAFF_PASSWORD)
        res = self.client.request("GET", "/api/contact", token=token)
        self.assertEqual(res.status, 200)
        self.assertEqual(res.data["messages"][0]["email"], "ana@example.com")


if __name__ == "__main__":
    unittest.main()
