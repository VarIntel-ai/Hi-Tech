"""The whole job work flow from a brand-new customer and part to a cancelled bill, with the awkward cases."""
from decimal import Decimal as D
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.core.models import Company, NumberSeries, State
from apps.core.validators import gstin_check_char
from apps.inventory.models import stock_on_hand
from apps.masters.models import Hsn, Item, Location, Uom


def _gstin(state, pan):
    body = f"{state}{pan}1Z"
    return body + gstin_check_char(body)


@override_settings(MEDIA_ROOT="/tmp/erp-test-media")
class EndToEndJobWork(TestCase):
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
        self.haryana = State.objects.get(code="06")
        self.jws = Location.objects.get(company=c, code="JWS")
        self.ge = NumberSeries.objects.get(company=c, doc_type="GE")
        self.jr = NumberSeries.objects.get(company=c, doc_type="JR")
        self.bj = NumberSeries.objects.get(company=c, doc_type="SI", code="BJ")
        plate = Item.objects.get(company=c, code="JW-BPL-650")
        res = self.client.post("/api/masters/parties/", {
            "code": "C900", "name": "Demo Auto Parts Pvt Ltd", "party_type": "C", "registration": "REG",
            "gstin": _gstin("06", "AAACN1234K"), "pan": "AAACN1234K", "address1": "Plot 1", "city": "Faridabad",
            "state": self.haryana.pk, "pincode": "121004"}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.party = res.data
        res = self.client.post("/api/masters/items/", {
            "code": "JW-NEW-1", "name": "Bracket zinc plating", "item_type": "FG", "uom": plate.uom_id, "hsn": plate.hsn_id,
            "sale_rate": "2.5"}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.item = res.data

    def _challan(self, no, qty, date="2026-06-15", rate="100", rejected="0"):
        entry = self.client.post("/api/gate/entries/", {
            "series": self.ge.pk, "entry_at": f"{date}T10:00:00+05:30", "entry_type": "JOB", "party": self.party["id"],
            "challan_no": no, "challan_date": date, "delivery_mode": "HAND",
            "lines": [{"item": self.item["id"], "challan_qty": qty}]}, format="json")
        self.assertEqual(entry.status_code, 201, entry.data)
        rec = self.client.post("/api/gate/job-work-receipts/", {
            "series": self.jr.pk, "date": date, "gate_entry": entry.data["id"],
            "lines": [{"gate_line": entry.data["lines"][0]["id"], "received_qty": qty, "rejected_qty": rejected, "rate": rate,
                       "location": self.jws.pk}]}, format="json")
        self.assertEqual(rec.status_code, 201, rec.data)
        res = self.client.post(f"/api/gate/job-work-receipts/{rec.data['id']}/authorise/")
        self.assertEqual(res.status_code, 200, res.data)
        return rec.data

    def _invoice(self, qty, date="2026-06-20", expect=201, **extra):
        res = self.client.post("/api/sales/invoices/", {
            "series": self.bj.pk, "date": date, "party": self.party["id"], "location": self.jws.pk, "job_work": True,
            "lines": [{"item": self.item["id"], "qty": qty, "rate": "2.5"}], **extra}, format="json")
        self.assertEqual(res.status_code, expect, res.data)
        return res.data

    def _post(self, inv):
        return self.client.post(f"/api/sales/invoices/{inv['id']}/post/")

    def _stock(self):
        return stock_on_hand(Item.objects.get(pk=self.item["id"]), self.jws)

    def test_full_flow(self):
        self._challan("A1", "500")
        inv = self._invoice("200")
        res = self._post(inv)
        self.assertEqual(res.status_code, 200, res.data)
        self.assertTrue(res.data["number"].startswith("BJ/26-27/"))
        self.assertEqual(self._stock(), D("300"))
        # posting twice, editing and deleting a posted bill are all refused
        self.assertEqual(self._post(inv).status_code, 400)
        self.assertEqual(self.client.patch(f"/api/sales/invoices/{inv['id']}/", {"remarks": "x"}, format="json").status_code, 400)
        self.assertEqual(self.client.delete(f"/api/sales/invoices/{inv['id']}/").status_code, 400)
        # e-way bill: parts value + bill value
        pre = self.client.get(f"/api/gst/eway-bills/prefill/?invoice={inv['id']}")
        self.assertEqual(pre.status_code, 200, pre.data)
        self.assertEqual(D(pre.data["total_inv_value"]), D("20000.00") + D(res.data["grand_total"]))
        # cancel: stock and challan balance come back
        res = self.client.post(f"/api/sales/invoices/{inv['id']}/cancel/", {"reason": "test"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(self._stock(), D("500"))
        rows = self.client.get(f"/api/gate/pending-challans/?party={self.party['id']}&as_on=2026-06-30").data
        self.assertEqual(rows[0]["balance_qty"], "500.000")
        self.assertEqual(self.client.post(f"/api/sales/invoices/{inv['id']}/cancel/", {"reason": "again"}, format="json").status_code, 400)

    def test_two_drafts_cannot_both_take_the_same_parts(self):
        self._challan("A1", "500")
        a, b = self._invoice("400"), self._invoice("400")
        self.assertEqual(self._post(a).status_code, 200)
        res = self._post(b)
        self.assertEqual(res.status_code, 400, res.data)
        # the stale draft now shows the shortfall
        self.assertEqual(self.client.get(f"/api/sales/invoices/{b['id']}/").data["job_work_short"][0]["missing_qty"], "300.000")

    def test_receipt_with_returns_cannot_be_cancelled(self):
        rec = self._challan("A1", "500")
        inv = self._invoice("500")
        self.assertEqual(self._post(inv).status_code, 200)
        res = self.client.post(f"/api/gate/job-work-receipts/{rec['id']}/cancel/", {"reason": "x"}, format="json")
        self.assertEqual(res.status_code, 400, res.data)
        # ... even when the company allows negative stock
        Company.objects.filter(pk=self.company.pk).update(allow_negative_stock=True)
        rec2 = self._challan("A2", "100")
        inv2 = self._invoice("60")
        self.assertEqual(self._post(inv2).status_code, 200)
        res = self.client.post(f"/api/gate/job-work-receipts/{rec2['id']}/cancel/", {"reason": "x"}, format="json")
        self.assertEqual(res.status_code, 400, res.data)

    def test_rejected_and_dates(self):
        self._challan("A1", "500", rejected="20")
        self.assertEqual(self._stock(), D("480"))
        # a bill dated before the challan can't use it
        early = self._invoice("10", date="2026-06-10")
        self.assertEqual(early["job_work_short"][0]["missing_qty"], "10.000")
        self.assertEqual(self._post(early).status_code, 400)
        # rejected parts are not available to send back
        inv = self._invoice("490")
        self.assertEqual(inv["job_work_short"][0]["missing_qty"], "10.000")
        # editing the draft re-matches it
        res = self.client.patch(f"/api/sales/invoices/{inv['id']}/", {
            "lines": [{"item": self.item["id"], "qty": "480", "rate": "2.5"}]}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["job_work_short"], [])
        self.assertEqual(res.data["annexure"][0]["balance_qty"], "0.000")

    def test_bad_lines(self):
        self._challan("A1", "500")
        for qty in ("0", "-5"):
            res = self.client.post("/api/sales/invoices/", {
                "series": self.bj.pk, "date": "2026-06-20", "party": self.party["id"], "location": self.jws.pk, "job_work": True,
                "lines": [{"item": self.item["id"], "qty": qty, "rate": "2.5"}]}, format="json")
            self.assertEqual(res.status_code, 400, (qty, res.data))
        res = self.client.post("/api/sales/invoices/", {
            "series": self.bj.pk, "date": "2026-06-20", "party": self.party["id"], "location": self.jws.pk, "job_work": True,
            "lines": [{"item": self.item["id"], "qty": "5", "rate": "-1"}]}, format="json")
        self.assertEqual(res.status_code, 400, res.data)
        empty = self.client.post("/api/sales/invoices/", {
            "series": self.bj.pk, "date": "2026-06-20", "party": self.party["id"], "location": self.jws.pk, "job_work": True,
            "lines": []}, format="json")
        if empty.status_code == 201:
            self.assertEqual(self._post(empty.data).status_code, 400)
        # same part on two lines of one bill shares the challan balance
        res = self.client.post("/api/sales/invoices/", {
            "series": self.bj.pk, "date": "2026-06-20", "party": self.party["id"], "location": self.jws.pk, "job_work": True,
            "lines": [{"item": self.item["id"], "qty": "300", "rate": "2.5"}, {"item": self.item["id"], "qty": "300", "rate": "2.5"}]},
            format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["job_work_short"][0]["missing_qty"], "100.000")

    def test_master_data_guards(self):
        self._challan("A1", "500")
        # a customer or part that is in use can't be deleted
        self.assertIn(self.client.delete(f"/api/masters/parties/{self.party['id']}/").status_code, (400, 409))
        self.assertIn(self.client.delete(f"/api/masters/items/{self.item['id']}/").status_code, (400, 409))
        # duplicate codes
        res = self.client.post("/api/masters/items/", {**{k: self.item[k] for k in ("code", "name", "item_type", "uom", "hsn")}}, format="json")
        self.assertEqual(res.status_code, 400)
        # an inactive customer can't be billed
        self.client.patch(f"/api/masters/parties/{self.party['id']}/", {"is_active": False}, format="json")
        inv = self.client.post("/api/sales/invoices/", {
            "series": self.bj.pk, "date": "2026-06-20", "party": self.party["id"], "location": self.jws.pk, "job_work": True,
            "lines": [{"item": self.item["id"], "qty": "5", "rate": "2.5"}]}, format="json")
        self.assertEqual(inv.status_code, 400, inv.data)
