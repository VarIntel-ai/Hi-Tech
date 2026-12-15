from decimal import Decimal as D

from django.test import override_settings

from apps.gst import payload
from apps.masters.models import Hsn
from apps.sales.models import JobWorkReturn, SalesInvoice

from . import test_gate


@override_settings(MEDIA_ROOT="/tmp/erp-test-media")
class JobWorkInvoiceTests(test_gate.GateFlowTests):
    """Job work invoices are matched to the customer's 57F4 challans, oldest first."""

    # Do not re-run the gate tests from the parent class here.
    test_gate_entry_to_authorised_receipt = None
    test_fifo_across_two_challans = None
    test_validation_rules = None
    test_open_order_lines_are_listed_for_gate = None

    def _two_challans(self):
        first = self._gate_entry()
        r1 = self._receipt(first, received=("800", "592"))
        self.client.post(f"/api/gate/job-work-receipts/{r1['id']}/authorise/")
        second = self._gate_entry(challan_no="2147", challan_date="2026-06-15")
        r2 = self._receipt(second)
        self.client.post(f"/api/gate/job-work-receipts/{r2['id']}/authorise/")
        return r1, r2

    def _invoice(self, qty, date="2026-06-20", job_work=True):
        res = self.client.post("/api/sales/invoices/", {
            "series": self.inv_series.pk, "date": date, "party": self.party.pk, "location": self.jws.pk,
            "job_work": job_work, "driver_name": "Suresh",
            "lines": [{"item": self.plate.pk, "qty": qty, "rate": "4.29"}],
        }, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        return res.data

    def test_allocation_and_annexure(self):
        self._two_challans()
        inv = self._invoice("900")
        self.assertEqual(inv["job_work_short"], [])
        rows = [(r["f57_no"], r["qty"], r["previous_qty"], r["balance_qty"], r["value"]) for r in inv["annexure"]]
        self.assertEqual(rows, [("2146", "800.000", "0.000", "0.000", "96000.00"), ("2147", "100.000", "0.000", "900.000", "12000.00")])

        res = self.client.post(f"/api/sales/invoices/{inv['id']}/post/")
        self.assertEqual(res.status_code, 200, res.data)

        # The next invoice starts on the second challan, after the 100 already sent back
        nxt = self._invoice("50", date="2026-06-21")
        self.assertEqual([(r["f57_no"], r["previous_qty"], r["qty"], r["balance_qty"]) for r in nxt["annexure"]],
                         [("2147", "100.000", "50.000", "850.000")])

        # Reprinting the first invoice does not change after the second is posted
        self.assertEqual(self.client.post(f"/api/sales/invoices/{nxt['id']}/post/").status_code, 200)
        again = self.client.get(f"/api/sales/invoices/{inv['id']}/").data
        self.assertEqual([r["previous_qty"] for r in again["annexure"]], ["0.000", "0.000"])

        # The pending challan report uses the same matching
        rows = {r["challan_no"]: r for r in self.client.get("/api/gate/pending-challans/?show=all&as_on=2026-06-30").data
                if r["item_code"] == "JW-BPL-650"}
        self.assertEqual(rows["2146"]["balance_qty"], "0.000")
        self.assertEqual(rows["2147"]["balance_qty"], "850.000")

        # The PDF prints with the annexure
        pdf = self.client.get(f"/api/sales/invoices/{inv['id']}/pdf/")
        self.assertEqual(pdf.status_code, 200)
        self.assertTrue(pdf.content.startswith(b"%PDF"))

    def test_pick_a_newer_challan_by_hand(self):
        r1, r2 = self._two_challans()
        old_line, new_line = r1["lines"][0]["id"], r2["lines"][0]["id"]
        inv = self._invoice("300")
        url = f"/api/sales/invoices/{inv['id']}/job-work-challans/"
        self.assertEqual([(r["f57_no"], r["qty"], r["chosen"]) for r in inv["annexure"]], [("2146", "300.000", False)])

        options = self.client.get(url).data
        self.assertEqual(len(options), 1)
        self.assertEqual((options[0]["item_code"], options[0]["qty"], options[0]["chosen"]), ("JW-BPL-650", "300.000", False))
        self.assertEqual([(c["f57_no"], c["balance_qty"], c["taken"]) for c in options[0]["challans"]],
                         [("2146", "800.000", "300.000"), ("2147", "1000.000", "0")])

        # The parts going back are the newer challan's
        res = self.client.post(url, {"item": self.plate.pk, "picks": [{"receipt_line": new_line, "qty": "300"}]}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual([(r["f57_no"], r["qty"], r["chosen"]) for r in res.data["annexure"]], [("2147", "300.000", True)])

        # The choice survives saving the draft again; extra quantity goes to the oldest challan
        res = self.client.patch(f"/api/sales/invoices/{inv['id']}/", {
            "lines": [{"item": self.plate.pk, "qty": "350", "rate": "4.29"}]}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(sorted((r["f57_no"], r["qty"]) for r in res.data["annexure"]), [("2146", "50.000"), ("2147", "300.000")])

        # Checks: total must match, no more than is left, only this customer's open challans
        bad = [
            [{"receipt_line": new_line, "qty": "100"}],
            [{"receipt_line": old_line, "qty": "900"}],
            [{"receipt_line": 999999, "qty": "350"}],
            [{"receipt_line": new_line, "qty": "200"}, {"receipt_line": new_line, "qty": "150"}],
        ]
        for picks in bad:
            res = self.client.post(url, {"item": self.plate.pk, "picks": picks}, format="json")
            self.assertEqual(res.status_code, 400, picks)
        res = self.client.post(url, {"item": self.charger.pk, "picks": []}, format="json")
        self.assertEqual(res.status_code, 400)

        # Split across both, then post: the pending challan report follows the choice
        res = self.client.post(url, {"item": self.plate.pk, "picks": [
            {"receipt_line": new_line, "qty": "250"}, {"receipt_line": old_line, "qty": "100"}]}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(self.client.post(f"/api/sales/invoices/{inv['id']}/post/").status_code, 200)
        rows = {r["challan_no"]: r for r in self.client.get("/api/gate/pending-challans/?show=all&as_on=2026-06-30").data
                if r["item_code"] == "JW-BPL-650"}
        self.assertEqual((rows["2146"]["dispatched_qty"], rows["2147"]["dispatched_qty"]), ("100.000", "250.000"))

        # A posted invoice's challans can't be changed
        res = self.client.post(url, {"item": self.plate.pk, "picks": None}, format="json")
        self.assertEqual(res.status_code, 400)

    def test_back_to_oldest_first(self):
        _, r2 = self._two_challans()
        inv = self._invoice("300")
        url = f"/api/sales/invoices/{inv['id']}/job-work-challans/"
        self.client.post(url, {"item": self.plate.pk, "picks": [{"receipt_line": r2["lines"][0]["id"], "qty": "300"}]}, format="json")
        res = self.client.post(url, {"item": self.plate.pk, "picks": None}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual([(r["f57_no"], r["chosen"]) for r in res.data["annexure"]], [("2146", False)])

    def test_posting_blocked_when_challans_are_short(self):
        self._two_challans()
        inv = self._invoice("2000")
        self.assertEqual(inv["job_work_short"], [{"line_no": 1, "item_code": "JW-BPL-650", "missing_qty": "200.000"}])
        res = self.client.post(f"/api/sales/invoices/{inv['id']}/post/")
        self.assertEqual(res.status_code, 400)
        self.assertIn("job work challans", str(res.data))

    def test_cancelled_invoice_frees_the_challan(self):
        self._two_challans()
        inv = self._invoice("900")
        self.client.post(f"/api/sales/invoices/{inv['id']}/post/")
        res = self.client.post(f"/api/sales/invoices/{inv['id']}/cancel/", {"reason": "Wrong qty"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        nxt = self._invoice("100", date="2026-06-21")
        self.assertEqual([(r["f57_no"], r["previous_qty"]) for r in nxt["annexure"]], [("2146", "0.000")])

    def test_normal_invoice_has_no_annexure(self):
        self._two_challans()
        inv = self._invoice("100", job_work=False)
        self.assertEqual(inv["annexure"], [])
        self.assertFalse(JobWorkReturn.objects.filter(invoice_id=inv["id"]).exists())

    def test_service_only_invoice_has_no_ewb_in_irn_payload(self):
        self._two_challans()
        inv_data = self._invoice("100")
        inv = SalesInvoice.objects.get(pk=inv_data["id"])
        inv.distance_km, inv.vehicle_no = 40, "HR55AB1234"
        inv.save()
        # A job work invoice never asks for the e-way bill with its IRN (the parts' value must be on it)
        self.assertNotIn("EwbDtls", payload.build(inv))
        inv.job_work = False
        inv.save()
        hsn = self.plate.hsn
        Hsn.objects.filter(pk=hsn.pk).update(is_service=True)
        self.assertNotIn("EwbDtls", payload.build(inv))
        Hsn.objects.filter(pk=hsn.pk).update(is_service=False)
        self.assertIn("EwbDtls", payload.build(SalesInvoice.objects.get(pk=inv.pk)))
