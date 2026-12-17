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

    def test_deleting_a_draft_frees_its_challans_and_numbers_nothing(self):
        """The bill screen's Delete draft: a never-numbered draft goes, its challan picks are freed, the series
        is untouched; a posted bill, or one that was numbered before, is refused."""
        from apps.sales.models import SalesInvoice

        self._two_challans()
        draft = self._invoice("900")
        res = self.client.delete(f"/api/sales/invoices/{draft['id']}/")
        self.assertEqual(res.status_code, 204, getattr(res, "data", None))
        self.assertFalse(SalesInvoice.objects.filter(pk=draft["id"]).exists())
        nxt = self._invoice("900", date="2026-06-21")
        self.assertEqual([(r["f57_no"], r["previous_qty"]) for r in nxt["annexure"]], [("2146", "0.000"), ("2147", "0.000")])
        posted = self.client.post(f"/api/sales/invoices/{nxt['id']}/post/")
        self.assertEqual(posted.status_code, 200, posted.data)
        self.assertTrue(posted.data["number"].endswith("1") or posted.data["number"].endswith("0001"), posted.data["number"])
        res = self.client.delete(f"/api/sales/invoices/{nxt['id']}/")
        self.assertEqual(res.status_code, 400)
        self.assertIn("Only drafts", str(res.data))
        # a bill that was numbered and then reopened keeps its number: it cannot be deleted either
        SalesInvoice.objects.filter(pk=nxt["id"]).update(status="D")
        res = self.client.delete(f"/api/sales/invoices/{nxt['id']}/")
        self.assertEqual(res.status_code, 400)
        self.assertIn("keeps its number", str(res.data))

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

    def test_process_chain_from_any_document(self):
        r1, r2 = self._two_challans()
        inv = self._invoice("900")
        self.client.post(f"/api/sales/invoices/{inv['id']}/post/")
        chain = lambda kind, pk: self.client.get(f"/api/gate/process-chain/?kind={kind}&id={pk}").data  # noqa: E731
        c = chain("jw_receipt", r1["id"])
        self.assertEqual(c["flow"], "job_work")
        self.assertEqual([s["label"] for s in c["steps"]], ["Customer order", "Gate entry (party challan)", "Material receipt (job work)", "Sale invoice (parts sent back)"])
        self.assertEqual([x["id"] for x in c["steps"][2]["docs"]], [r1["id"]])
        self.assertTrue(c["steps"][2]["docs"][0]["current"])
        self.assertEqual([x["id"] for x in c["steps"][3]["docs"]], [inv["id"]])
        # From the invoice: both challans it returned parts of
        c = chain("invoice", inv["id"])
        self.assertEqual(len(c["steps"][1]["docs"]), 2)
        self.assertTrue(c["steps"][3]["docs"][0]["current"])
        # A cancelled invoice drops out
        self.client.post(f"/api/sales/invoices/{inv['id']}/cancel/", {"reason": "Wrong qty"}, format="json")
        self.assertEqual(chain("jw_receipt", r1["id"])["steps"][3]["docs"], [])
        self.assertEqual(self.client.get("/api/gate/process-chain/?kind=nope&id=1").status_code, 400)
