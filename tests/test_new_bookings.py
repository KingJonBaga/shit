"""A visit a mother books shows on the care team's dashboard as a new appointment."""
import sys
import unittest
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "server"))
sys.path.insert(0, str(ROOT / "tests"))

from app import create_app  # noqa: E402
from db import open_database  # noqa: E402
from test_api import Client, STAFF_PASSWORD  # noqa: E402

PASSWORD = "mother-test-pass-1"


def next_weekday(days_ahead=7):
    day = date.today() + timedelta(days=days_ahead)
    while day.weekday() > 4:
        day += timedelta(days=1)
    return day.isoformat()


class NewBookingTests(unittest.TestCase):
    def setUp(self):
        self.db = open_database(":memory:", shared_password=STAFF_PASSWORD)
        self.client = Client(create_app(self.db, log=lambda *args: None), [])
        self.client.request("POST", "/api/register", body={
            "name": "Rosa Lim", "email": "rosa@example.com", "password": PASSWORD,
            "phone": "0917 222 3333", "dateOfBirth": "1994-02-02", "address": "8 Luna St, Poblacion"})
        self.mother = self.client.sign_in("rosa@example.com", PASSWORD)
        doctor = self.db.execute("SELECT email FROM users WHERE role = 'physician' LIMIT 1").fetchone()[0]
        midwife = self.db.execute("SELECT email FROM users WHERE role = 'midwife' LIMIT 1").fetchone()[0]
        self.doctor = self.client.sign_in(doctor, STAFF_PASSWORD)
        self.midwife = self.client.sign_in(midwife, STAFF_PASSWORD)

    def tearDown(self):
        self.db.close()

    def book(self, time="10:00"):
        return self.client.request("POST", "/api/bookings", token=self.mother,
                                   body={"date": next_weekday(), "time": time, "visitType": "Prenatal check-up"})

    def recent(self, token):
        return self.client.request("GET", "/api/bookings/recent", token=token)

    def test_a_booking_shows_as_new_for_the_doctor_and_midwife(self):
        self.assertEqual(self.book().status, 201)
        for token in (self.doctor, self.midwife):
            res = self.recent(token)
            self.assertEqual(res.status, 200)
            self.assertEqual(res.data["unseen"], 1)
            booking = res.data["bookings"][0]
            self.assertEqual((booking["patient_name"], booking["title"], booking["seen"]), ("Rosa Lim", "Prenatal check-up", False))
            self.assertTrue(booking["patient_id"], "the booking is linked to her caseload record")

    def test_marking_seen(self):
        first = self.book("10:00").data["booking"]["id"]
        self.book("11:00")
        self.assertEqual(self.client.request("PATCH", f"/api/bookings/{first}/seen", token=self.doctor).status, 200)
        self.assertEqual(self.recent(self.doctor).data["unseen"], 1)
        self.assertEqual(self.client.request("POST", "/api/bookings/seen", token=self.doctor).status, 200)
        self.assertEqual(self.recent(self.doctor).data["unseen"], 0)

    def test_booking_sets_next_visit_on_her_caseload_record(self):
        self.book("09:00")
        appointment = self.db.execute(
            "SELECT p.appointment FROM patients p JOIN users u ON u.id = p.user_id WHERE u.email = 'rosa@example.com'"
        ).fetchone()[0]
        self.assertIn("9:00 AM · Prenatal check-up", appointment)

    def test_staff_visits_are_not_listed_and_mothers_cannot_read_the_list(self):
        self.assertEqual(self.recent(self.doctor).data["bookings"], [])
        self.assertEqual(self.recent(self.mother).status, 403)


if __name__ == "__main__":
    unittest.main()
