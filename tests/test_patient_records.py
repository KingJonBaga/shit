"""Tests for a signed-in mother's own record (/api/my-record...)."""
import base64
import sys
from datetime import date, timedelta
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "server"))
sys.path.insert(0, str(ROOT / "tests"))

from app import create_app  # noqa: E402
from db import open_database  # noqa: E402
from test_api import Client, STAFF_PASSWORD  # noqa: E402

PASSWORD = "mother-test-pass-1"


class PatientRecordTests(unittest.TestCase):
    def setUp(self):
        self.db = open_database(":memory:", shared_password=STAFF_PASSWORD)
        self.client = Client(create_app(self.db, log=lambda *args: None), [])
        self.token = self._register("ana@example.com", "Ana Cruz")

    def tearDown(self):
        self.db.close()

    def _register(self, email, name):
        res = self.client.request("POST", "/api/register", body={"phone": "0917 123 4567", "dateOfBirth": "1996-03-14", "address": "12 Mabini St, Poblacion", "email": email, "name": name, "password": PASSWORD})
        self.assertEqual(res.status, 201, res.data)
        return self.client.sign_in(email, PASSWORD)

    def call(self, method, path, body=None, token=None):
        return self.client.request(method, path, body=body, token=token or self.token)

    def test_new_mother_starts_with_her_account_details(self):
        res = self.call("GET", "/api/my-record")
        self.assertEqual(res.status, 200)
        self.assertEqual(res.data["profile"]["full_name"], "Ana Cruz")
        self.assertEqual(res.data["profile"]["email"], "ana@example.com")
        self.assertEqual(res.data["readings"], [])

    def test_profile_is_saved(self):
        profile = {"full_name": "Ana M. Cruz", "phone": "0917 000 0000", "email": "ana@example.com"}
        self.assertEqual(self.call("PATCH", "/api/my-record/profile", profile).status, 200)
        saved = self.call("GET", "/api/my-record").data["profile"]
        self.assertEqual(saved["full_name"], "Ana M. Cruz")
        self.assertEqual(saved["phone"], "0917 000 0000")
        row = self.db.execute("SELECT full_name, phone FROM patient_profiles WHERE email = 'ana@example.com'").fetchone()
        self.assertEqual(tuple(row), ("Ana M. Cruz", "0917 000 0000"))

    def test_profile_needs_a_name(self):
        self.assertEqual(self.call("PATCH", "/api/my-record/profile", {"full_name": ""}).status, 400)

    def test_reading_is_saved_with_bp_status(self):
        res = self.call("POST", "/api/my-record/readings", {"systolic": "142", "diastolic": "92", "weight": "66.4"})
        self.assertEqual(res.status, 201)
        self.assertEqual(res.data["reading"]["bp_status"], "High")
        readings = self.call("GET", "/api/my-record").data["readings"]
        self.assertEqual((readings[0]["systolic"], readings[0]["weight_kg"]), (142, 66.4))

    def test_reading_out_of_range_is_rejected(self):
        self.assertEqual(self.call("POST", "/api/my-record/readings", {"systolic": "999", "diastolic": "80"}).status, 400)

    def test_checklist_tick_is_saved_and_updated(self):
        tick = {"checklist": "care_plan", "item": "Pack hospital bag", "checked": True}
        self.call("PATCH", "/api/my-record/checklist", tick)
        self.call("PATCH", "/api/my-record/checklist", {**tick, "checked": False})
        items = self.call("GET", "/api/my-record").data["checklists"]
        self.assertEqual(items, [{"checklist": "care_plan", "item": "Pack hospital bag", "checked": 0}])

    def test_appointment_requests(self):
        bad = self.call("POST", "/api/my-record/appointment-requests", {"appointment": "Scan", "request": "reschedule"})
        self.assertEqual(bad.status, 400)
        ok = self.call("POST", "/api/my-record/appointment-requests",
                       {"appointment": "Scan", "request": "reschedule", "newDate": "2026-12-16", "newTime": "11:00"})
        self.assertEqual(ok.status, 201)
        self.call("POST", "/api/my-record/appointment-requests", {"appointment": "Class", "request": "cancel"})
        requests = self.call("GET", "/api/my-record").data["appointmentRequests"]
        self.assertEqual([r["request"] for r in requests], ["reschedule", "cancel"])

    def test_documents_upload_download_delete(self):
        data = base64.b64encode(b"lab result").decode()
        res = self.call("POST", "/api/my-record/documents", {"fileName": "lab.txt", "contentType": "text/plain", "data": data})
        self.assertEqual(res.status, 201)
        doc_id = res.data["document"]["id"]
        got = self.call("GET", f"/api/my-record/documents/{doc_id}").data["document"]
        self.assertEqual(base64.b64decode(got["data"]), b"lab result")
        self.assertEqual(self.call("DELETE", f"/api/my-record/documents/{doc_id}").status, 200)
        self.assertEqual(self.call("GET", "/api/my-record").data["documents"], [])

    def test_document_type_is_checked(self):
        data = base64.b64encode(b"MZ").decode()
        res = self.call("POST", "/api/my-record/documents", {"fileName": "x.exe", "contentType": "application/x-msdownload", "data": data})
        self.assertEqual(res.status, 400)

    def test_mothers_only_see_their_own_record(self):
        data = base64.b64encode(b"private").decode()
        doc_id = self.call("POST", "/api/my-record/documents",
                           {"fileName": "a.txt", "contentType": "text/plain", "data": data}).data["document"]["id"]
        self.call("POST", "/api/my-record/readings", {"systolic": "120", "diastolic": "80"})
        other = self._register("bea@example.com", "Bea Santos")
        record = self.call("GET", "/api/my-record", token=other).data
        self.assertEqual((record["readings"], record["documents"]), ([], []))
        self.assertEqual(self.call("GET", f"/api/my-record/documents/{doc_id}", token=other).status, 404)
        self.assertEqual(self.call("DELETE", f"/api/my-record/documents/{doc_id}", token=other).status, 404)

    def test_staff_and_signed_out_users_are_refused(self):
        self.assertEqual(self.client.request("GET", "/api/my-record").status, 401)
        staff = self.db.execute("SELECT email FROM users WHERE role = 'midwife' LIMIT 1").fetchone()[0]
        token = self.client.sign_in(staff, STAFF_PASSWORD)
        self.assertEqual(self.call("GET", "/api/my-record", token=token).status, 403)


class RegistrationRecordTests(unittest.TestCase):
    """Signing up saves the account, the mother's profile and her caseload entry together."""

    def setUp(self):
        self.db = open_database(":memory:", shared_password=STAFF_PASSWORD)
        self.client = Client(create_app(self.db, log=lambda *args: None), [])

    def tearDown(self):
        self.db.close()

    def register(self, **changes):
        body = {"name": "Lia Gomez", "email": "lia@example.com", "password": PASSWORD,
                "phone": "+63 917 555 0101", "dateOfBirth": "1995-05-20", "address": "4 Rizal Ave, San Isidro",
                "dueDate": ""}
        body.update(changes)
        return self.client.request("POST", "/api/register", body=body)

    def test_all_details_are_recorded(self):
        res = self.register(dueDate=(date.today() + timedelta(weeks=12)).isoformat())
        self.assertEqual(res.status, 201, res.data)
        uid = res.data["user"]["id"]
        profile = self.db.execute(
            "SELECT full_name, email, phone, date_of_birth, street_address, expected_due_date FROM patient_profiles WHERE user_id = ?",
            (uid,)).fetchone()
        self.assertEqual(tuple(profile)[:5], ("Lia Gomez", "lia@example.com", "+63 917 555 0101", "1995-05-20", "4 Rizal Ave, San Isidro"))
        self.assertTrue(profile["expected_due_date"])
        patient = self.db.execute("SELECT id, name, status, flag, gestation FROM patients WHERE user_id = ?", (uid,)).fetchone()
        self.assertEqual((patient["name"], patient["status"], patient["flag"]), ("Lia Gomez", "Needs review", "New registration"))
        self.assertEqual(patient["gestation"], "28w 0d")

    def test_missing_details_are_refused_and_nothing_is_saved(self):
        for changes in ({"phone": "abc"}, {"dateOfBirth": ""}, {"dateOfBirth": "2024-01-01"}, {"address": ""},
                        {"dueDate": "2020-01-01"}):
            self.assertEqual(self.register(**changes).status, 400, changes)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM users WHERE email = 'lia@example.com'").fetchone()[0], 0)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM patient_profiles WHERE email = 'lia@example.com'").fetchone()[0], 0)

    def test_duplicate_email_is_refused(self):
        self.assertEqual(self.register().status, 201)
        self.assertEqual(self.register(email="LIA@example.com").status, 409)

    def test_care_team_sees_the_new_patient(self):
        self.register()
        staff = self.db.execute("SELECT email FROM users WHERE role = 'physician' LIMIT 1").fetchone()[0]
        token = self.client.sign_in(staff, STAFF_PASSWORD)
        names = [p["name"] for p in self.client.request("GET", "/api/patients", token=token).data["patients"]]
        self.assertIn("Lia Gomez", names)

    def test_older_accounts_are_backfilled(self):
        from patient_records import backfill_registered_mothers
        self.db.execute("INSERT INTO users (email, name, role, password_hash) VALUES ('old@example.com', 'Old Account', 'mother', 'x')")
        backfill_registered_mothers(self.db)
        uid = self.db.execute("SELECT id FROM users WHERE email = 'old@example.com'").fetchone()[0]
        self.assertIsNotNone(self.db.execute("SELECT 1 FROM patient_profiles WHERE user_id = ?", (uid,)).fetchone())
        self.assertIsNotNone(self.db.execute("SELECT 1 FROM patients WHERE user_id = ?", (uid,)).fetchone())


if __name__ == "__main__":
    unittest.main()
