"""Tests for a signed-in mother's own record (/api/my-record...)."""
import base64
import sys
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
        res = self.client.request("POST", "/api/register", body={"email": email, "name": name, "password": PASSWORD})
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
        row = self.db.execute("SELECT full_name, phone FROM patient_profiles").fetchone()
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


if __name__ == "__main__":
    unittest.main()
