"""The job work board on the management dashboard (GET /api/home/management/job-work/)."""
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.core.models import Company, NumberSeries, State
from apps.core.validators import gstin_check_char
from apps.masters.models import Item, Location

URL = "/api/home/management/job-work/"


def _gstin(state, pan):
    body = f"{state}{pan}1Z"
    return body + gstin_check_char(body)


@override_settings(MEDIA_ROOT="/tmp/erp-test-media")
class JobWorkBoard(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")

    def setUp(self):
        c = self.company
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(c.pk))
        self.jws = Location.objects.get(company=c, code="JWS")
        self.ge = NumberSeries.objects.get(company=c, doc_type="GE")
        self.jr = NumberSeries.objects.get(company=c, doc_type="JR")
        self.bj = NumberSeries.objects.get(company=c, doc_type="SI", code="BJ")
        plate = Item.objects.get(company=c, code="JW-BPL-650")
        res = self.client.post("/api/masters/parties/", {
            "code": "C901", "name": "Board Test Auto", "party_type": "C", "registration": "REG",
            "gstin": _gstin("06", "AAACB1234K"), "pan": "AAACB1234K", "address1": "Plot 1", "city": "Faridabad",
            "state": State.objects.get(code="06").pk, "pincode": "121004"}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.party = res.data
        res = self.client.post("/api/masters/items/", {
            "code": "JW-BRD-1", "name": "Board bracket plating", "item_type": "FG", "uom": plate.uom_id, "hsn": plate.hsn_id,
            "sale_rate": "2.5"}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.item = res.data

    def _entry(self, no, qty, date):
        res = self.client.post("/api/gate/entries/", {
            "series": self.ge.pk, "entry_at": f"{date}T10:00:00+05:30", "entry_type": "JOB", "party": self.party["id"],
            "challan_no": no, "challan_date": date, "delivery_mode": "HAND",
            "lines": [{"item": self.item["id"], "challan_qty": qty}]}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        return res.data

    def _challan(self, no, qty, date):
        entry = self._entry(no, qty, date)
        rec = self.client.post("/api/gate/job-work-receipts/", {
            "series": self.jr.pk, "date": date, "gate_entry": entry["id"],
            "lines": [{"gate_line": entry["lines"][0]["id"], "received_qty": qty, "rejected_qty": "0", "rate": "100",
                       "location": self.jws.pk}]}, format="json")
        self.assertEqual(rec.status_code, 201, rec.data)
        self.assertEqual(rec.data["status"], "A")  # received in full: authorised on saving

    def _bill(self, qty, date):
        res = self.client.post("/api/sales/invoices/", {
            "series": self.bj.pk, "date": date, "party": self.party["id"], "location": self.jws.pk, "job_work": True,
            "lines": [{"item": self.item["id"], "qty": qty, "rate": "2.5"}]}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(self.client.post(f"/api/sales/invoices/{res.data['id']}/post/").status_code, 200)

    def test_pipeline_ageing_and_deadline(self):
        self._challan("OLD", "100", "2026-04-02")      # the oldest challan, billed first
        self._challan("PART", "200", "2026-06-10")     # partly billed below
        self._bill("150", "2026-06-12")                # takes 100 from OLD first (oldest first), then 50 from PART
        self._entry("GATE", "40", "2026-06-29")        # at the gate, no receipt yet
        res = self.client.get(URL, {"as_on": "2026-06-30", "period": "fy"})
        self.assertEqual(res.status_code, 200, res.data)
        p = res.data["pipeline"]
        self.assertGreaterEqual(p["at_gate"]["count"], 1)
        self.assertEqual(p["part_billed"]["count"] >= 1, True)
        self.assertEqual(res.data["ageing"]["total"] >= 1, True)
        # PART has 150 left at 100 a piece on the customer's challan
        self.assertGreaterEqual(int(res.data["deadline"]["material_value"]), 15000)
        self.assertEqual(len(res.data["billing"]), 12)
        self.assertGreaterEqual(res.data["customers"]["active"]["customers_billed"], 1)

    def test_as_on_must_be_a_past_date(self):
        self.assertEqual(self.client.get(URL, {"as_on": "2999-01-01"}).status_code, 400)
        self.assertEqual(self.client.get(URL, {"period": "week"}).status_code, 400)

    def test_needs_rights(self):
        clerk = get_user_model().objects.create_user("noboard", "x@example.com", "pw-12345678")
        client = APIClient()
        client.force_authenticate(clerk)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        self.assertIn(client.get(URL).status_code, (403, 400))
