"""New e-invoice from the E-invoice list: direct (an ERP bill), recorded (made on the IRP portal) and typed by hand."""
from datetime import date

from django.test import override_settings
from django.utils import timezone

from apps.core.models import Company, State
from apps.gst.models import EInvoice

from .test_plants import IrnPageTests


@override_settings(EINVOICE_PROVIDER="mock", EINVOICE_HOLD_MINUTES=30)
class NewEinvoiceTests(IrnPageTests):
    test_off_then_switched_on_later = None
    test_a_bad_hsn_is_flagged_before_sending = None

    def setUp(self):
        super().setUp()
        Company.objects.filter(pk=self.company.pk).update(einvoice_enabled=True)

    def _bill_without_irn(self):
        pk = self._posted_bill()
        EInvoice.objects.filter(invoice_id=pk).delete()  # as if e-invoicing was off when it was posted
        return pk

    def test_direct_gets_the_irn_of_a_posted_bill(self):
        pk = self._bill_without_irn()
        listed = self.client.get("/api/gst/einvoices/candidates/").data
        self.assertIn(pk, [r["document_id"] for r in listed if r["document_type"] == "invoice"])
        res = self.client.post("/api/gst/einvoices/start/", {"document_type": "invoice", "document_id": pk}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["status"], "GENERATED")
        self.assertNotIn(pk, [r["document_id"] for r in self.client.get("/api/gst/einvoices/candidates/").data if r["document_type"] == "invoice"])
        self.assertEqual(self.client.post("/api/gst/einvoices/start/", {"document_type": "invoice", "document_id": pk}, format="json").status_code, 400)

    def test_an_irn_made_on_the_portal_is_entered_and_checked(self):
        pk = self._bill_without_irn()
        bad = self.client.post("/api/gst/einvoices/record/", {"document_type": "invoice", "document_id": pk, "irn": "abc", "ack_no": "12", "ack_date": ""}, format="json")
        self.assertEqual(bad.status_code, 400)
        self.assertTrue({"irn", "ack_no", "ack_date"} <= set(bad.data), bad.data)
        res = self.client.post("/api/gst/einvoices/record/", {
            "document_type": "invoice", "document_id": pk, "irn": "a" * 64, "ack_no": "112610000123456",
            "ack_date": timezone.now().replace(microsecond=0).isoformat(), "signed_qr": "eyJ.x.y",
        }, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual((res.data["status"], res.data["recorded"]), ("GENERATED", True))
        self.assertTrue(res.data["request_payload"]["ItemList"])  # shown on the e-invoice page

    def _typed(self, **over):
        buyer_state = State.objects.exclude(pk=self.company.state_id).first()
        body = {
            "doc_type": "INV", "doc_no": "MAN/0001", "doc_date": date.today().isoformat(), "supply_type": "B2B",
            "buyer": {"gstin": f"{buyer_state.code}AABCT1234C1Z5", "name": "Typed Buyer Pvt Ltd", "address": "Plot 1",
                      "place": "Somewhere", "pincode": "400001", "state": buyer_state.pk},
            "lines": [{"description": "Zinc plating", "hsn": "998898", "qty": "10", "unit": "NOS", "rate": "100", "gst_rate": "18"}],
        }
        body.update(over)
        return body

    def test_a_typed_invoice_is_sent_with_its_taxes_worked_out(self):
        res = self.client.post("/api/gst/einvoices/manual/", self._typed(), format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual((res.data["status"], res.data["document_type"], res.data["document_number"]), ("GENERATED", "manual", "MAN/0001"))
        val = res.data["request_payload"]["ValDtls"]
        self.assertEqual((val["AssVal"], val["IgstVal"], val["CgstVal"], val["TotInvVal"]), (1000.0, 180.0, 0, 1180.0))
        self.assertEqual(res.data["amount"], "1180.0")
        # The same number again is refused.
        again = self.client.post("/api/gst/einvoices/manual/", self._typed(), format="json")
        self.assertEqual(again.status_code, 400)
        self.assertIn("doc_no", again.data)
        # It can be cancelled from its own page.
        cancel = self.client.post(f"/api/gst/einvoices/{res.data['id']}/cancel/", {"reason_code": "2", "remarks": "test"}, format="json")
        self.assertEqual(cancel.status_code, 200, cancel.data)
        self.assertEqual(cancel.data["status"], "CANCELLED")

    def test_a_typed_invoice_with_mistakes_says_where(self):
        res = self.client.post("/api/gst/einvoices/manual/", self._typed(
            doc_no="", buyer={"gstin": "X", "name": "", "address": "", "place": "", "pincode": "1", "state": None},
            lines=[{"description": "Thing", "hsn": "12", "qty": 1, "rate": 1, "gst_rate": 17}]), format="json")
        self.assertEqual(res.status_code, 400)
        self.assertTrue({"doc_no", "buyer.gstin", "buyer.name", "buyer.pincode", "lines.1"} <= set(res.data), res.data)
        self.assertFalse(EInvoice.objects.filter(manual=True).exists())

    def test_an_erp_bill_cannot_be_cancelled_from_the_e_invoice_page(self):
        pk = self._bill_without_irn()
        einv = self.client.post("/api/gst/einvoices/start/", {"document_type": "invoice", "document_id": pk}, format="json").data
        self.assertEqual(self.client.post(f"/api/gst/einvoices/{einv['id']}/cancel/", {}, format="json").status_code, 400)

    def test_only_posted_bills_of_registered_buyers_without_an_irn_are_listed(self):
        from apps.sales.models import SalesInvoice

        def listed():
            return {r["document_id"] for r in self.client.get("/api/gst/einvoices/candidates/").data if r["document_type"] == "invoice"}

        no_irn, failed, made, cancelled, b2c, draft = (self._bill_without_irn() for _ in range(6))
        SalesInvoice.objects.filter(pk=draft).update(status="D")
        self.client.post("/api/gst/einvoices/start/", {"document_type": "invoice", "document_id": made}, format="json")
        self.client.post("/api/gst/einvoices/start/", {"document_type": "invoice", "document_id": cancelled}, format="json")
        EInvoice.objects.filter(invoice_id=cancelled).update(status=EInvoice.Status.CANCELLED)
        EInvoice.objects.create(company=self.company, invoice_id=failed, status=EInvoice.Status.FAILED, error="Portal down")
        SalesInvoice.objects.filter(pk=b2c).update(bill_gstin="")
        got = listed()
        self.assertIn(no_irn, got)
        self.assertIn(failed, got)  # tried and failed: still no IRN, so it can be asked again
        for pk in (made, cancelled, b2c, draft):
            self.assertNotIn(pk, got)

    def test_the_bill_list_says_how_far_each_bill_has_got(self):
        from apps.gst.models import EwayBill
        from apps.sales.models import SalesInvoice, SalesInvoiceLine

        def stage(pk):
            return self.client.get(f"/api/sales/invoices/{pk}/").data["stage"]

        def listed(name):
            return {r["id"] for r in self.client.get(f"/api/sales/invoices/?stage={name}&page_size=500").data["results"]}

        neither, irn_only, both, small, services, b2c = (self._bill_without_irn() for _ in range(6))
        SalesInvoice.objects.filter(pk__in=[neither, irn_only, both, small, services, b2c]).update(job_work=False, grand_total=90000)
        self.client.post("/api/gst/einvoices/start/", {"document_type": "invoice", "document_id": irn_only}, format="json")
        self.client.post("/api/gst/einvoices/start/", {"document_type": "invoice", "document_id": both}, format="json")
        EInvoice.objects.filter(invoice_id=both).update(ewb_no="123456789012")
        SalesInvoice.objects.filter(pk=small).update(grand_total=40000)
        SalesInvoiceLine.objects.filter(invoice_id=services).update(hsn_code="998898")
        SalesInvoice.objects.filter(pk=b2c).update(bill_gstin="", invoice_type="B2C")

        self.assertEqual(stage(neither), {"ewb": "waiting", "irn": "waiting"})
        self.assertEqual(stage(irn_only), {"ewb": "waiting", "irn": "done"})
        self.assertEqual(stage(both), {"ewb": "done", "irn": "done"})
        self.assertEqual(stage(small)["ewb"], "none")  # ₹50,000 or less needs no e-way bill
        self.assertEqual(stage(services)["ewb"], "none")  # services move no goods
        self.assertEqual(stage(b2c)["irn"], "none")  # unregistered buyer: no IRN
        # Job work needs an e-way bill whatever the value.
        SalesInvoice.objects.filter(pk=small).update(job_work=True)
        self.assertEqual(stage(small)["ewb"], "waiting")
        # A stand-alone e-way bill counts too.
        EwayBill.objects.create(company=self.company, invoice_id=small, status=EwayBill.Status.GENERATED, ewb_no="223456789012",
                                doc_date=SalesInvoice.objects.get(pk=small).date, from_state=self.company.state,
                                to_state=SalesInvoice.objects.get(pk=small).place_of_supply)
        self.assertEqual(stage(small)["ewb"], "done")

        self.assertTrue({neither, irn_only} <= listed("waiting_ewb"))
        self.assertFalse({both, small, services} & listed("waiting_ewb"))
        self.assertIn(neither, listed("waiting_irn"))
        self.assertFalse({irn_only, both, b2c} & listed("waiting_irn"))
        self.assertIn(both, listed("done"))
        self.assertFalse({neither, irn_only} & listed("done"))
