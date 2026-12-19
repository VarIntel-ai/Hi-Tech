from datetime import date, timedelta
from decimal import Decimal as D
from io import StringIO

from django.contrib.auth import get_user_model
from django.core import mail
from django.core.management import call_command
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import OpenItem, Voucher
from apps.core.models import Company, NumberSeries
from apps.gst.models import EInvoice
from apps.gst.services import process_due
from apps.inventory.models import stock_on_hand
from apps.masters.models import Item, Location, Party
from apps.sales.models import SalesInvoice

TODAY = date(2026, 6, 15)


@override_settings(EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend", EINVOICE_PROVIDER="mock", EINVOICE_HOLD_MINUTES=0)
class BillingFlowTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        c = self.company
        self.series = NumberSeries.objects.get(company=c, doc_type="SI", code="GST")
        self.fgs = Location.objects.get(company=c, code="FGS")
        self.local = Party.objects.get(company=c, code="C001")
        self.interstate = Party.objects.get(company=c, code="C002")
        self.bracket = Item.objects.get(company=c, code="HT-BRK-101")
        self.bolt = Item.objects.get(company=c, code="HT-BLT-M8")

    def _create(self, party, lines, **extra):
        body = {"series": self.series.pk, "date": TODAY.isoformat(), "party": party.pk, "location": self.fgs.pk,
                "lines": lines, **extra}
        res = self.client.post("/api/sales/invoices/", body, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        return res.data

    def test_intra_state_invoice_end_to_end(self):
        data = self._create(self.local, [
            {"item": self.bracket.pk, "qty": "10", "rate": "145", "discount_pct": "2"},
            {"item": self.bolt.pk, "qty": "100", "rate": "4.20"},
        ], freight_amount="250", customer_po_no="PO-778", vehicle_no="HR51AB1234", distance_km=40)
        self.assertEqual(data["status"], "D")
        self.assertEqual(data["number"], "")
        self.assertEqual(data["invoice_type"], "B2B")
        self.assertEqual(data["lines"][0]["gst_rate"], "18.00")  # 8708 revised from 28% to 18% in Sept 2025
        self.assertEqual(D(data["igst_amount"]), 0)
        self.assertEqual(D(data["taxable_value"]), D("1421") + D("420") + D("250"))
        self.assertEqual(D(data["cgst_amount"]), D("127.89") + D("37.80") + D("22.50"))

        res = self.client.post(f"/api/sales/invoices/{data['id']}/post/")
        self.assertEqual(res.status_code, 200, res.data)
        posted = res.data
        self.assertEqual(posted["status"], "P")
        self.assertEqual(posted["number"], "HT1/26-27/0001")
        self.assertEqual(posted["einvoice"]["status"], "PENDING")

        invoice = SalesInvoice.objects.get(pk=data["id"])
        voucher = Voucher.objects.get(pk=invoice.voucher_id)
        lines = list(voucher.lines.all())
        self.assertEqual(sum(l.debit for l in lines), sum(l.credit for l in lines))
        party_line = next(l for l in lines if l.account_id == self.local.ledger_id)
        self.assertEqual(party_line.debit, invoice.grand_total)
        self.assertEqual(invoice.round_off, D("-0.38"))  # 2467.38 rounded to 2467, booked as a debit
        self.assertEqual(stock_on_hand(self.bracket, self.fgs), D("4990"))
        item = OpenItem.objects.get(source_id=invoice.pk, source_model="sales.SalesInvoice")
        self.assertEqual(item.amount, invoice.grand_total)
        self.assertEqual(item.due_date, TODAY + timedelta(days=30))

        # Posted invoices are locked
        self.assertEqual(self.client.patch(f"/api/sales/invoices/{invoice.pk}/", {"remarks": "x"}, format="json").status_code, 400)
        self.assertEqual(self.client.delete(f"/api/sales/invoices/{invoice.pk}/").status_code, 400)

        # Worker: IRN + e-way bill, then email with PDF
        self.assertEqual(process_due(), 1)
        einv = EInvoice.objects.get(invoice=invoice)
        self.assertEqual(einv.status, "GENERATED", einv.error)
        self.assertEqual(len(einv.irn), 64)
        self.assertTrue(einv.ewb_no)
        payload = einv.request_payload
        self.assertEqual(payload["DocDtls"]["No"], "HT1/26-27/0001")
        self.assertEqual(payload["ValDtls"]["TotInvVal"], float(invoice.grand_total))
        self.assertAlmostEqual(sum(i["AssAmt"] for i in payload["ItemList"]), payload["ValDtls"]["AssVal"], places=2)

        call_command("run_automation")
        self.assertEqual(len(mail.outbox), 1)
        self.assertEqual(mail.outbox[0].attachments[0][2], "application/pdf")
        invoice.refresh_from_db()
        self.assertIsNotNone(invoice.emailed_at)

        pdf = self.client.get(f"/api/sales/invoices/{invoice.pk}/pdf/")
        self.assertEqual(pdf.status_code, 200)
        self.assertTrue(pdf.content.startswith(b"%PDF"))

        # GSTR-1 for June 2026
        g = self.client.get("/api/gst/gstr1/?year=2026&month=6").data
        self.assertEqual(g["b2b"][0]["ctin"], self.local.gstin)
        self.assertEqual(g["b2b"][0]["inv"][0]["inum"], "HT1/26-27/0001")
        self.assertEqual(g["summary"]["invoices"], 1)

        # Cancel within 24 hours: IRN cancelled, books and stock reversed
        res = self.client.post(f"/api/sales/invoices/{invoice.pk}/cancel/", {"reason": "Wrong rate"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["status"], "X")
        self.assertEqual(res.data["number"], "HT1/26-27/0001")  # number is never reused
        self.assertEqual(EInvoice.objects.get(invoice=invoice).status, "CANCELLED")
        self.assertTrue(Voucher.objects.get(pk=invoice.voucher_id).is_cancelled)
        self.assertEqual(stock_on_hand(self.bracket, self.fgs), D("5000"))

    def test_inter_state_uses_igst_and_rate_list(self):
        data = self._create(self.interstate, [{"item": self.bracket.pk, "qty": "4", "rate": "139.50"}])
        self.assertEqual(D(data["cgst_amount"]), 0)
        self.assertEqual(D(data["igst_amount"]), D("100.44"))
        self.assertEqual(data["lines"][0]["customer_item_code"], "SM-77821")

    def test_ship_to_in_seller_state_makes_it_intra_state(self):
        ship_to = self.interstate.addresses.get()
        data = self._create(self.interstate, [{"item": self.bracket.pk, "qty": "4", "rate": "139.50"}], ship_to=ship_to.pk)
        self.assertGreater(D(data["cgst_amount"]), 0)
        self.assertEqual(D(data["igst_amount"]), 0)

    def test_stock_shortage_blocks_posting(self):
        data = self._create(self.local, [{"item": self.bracket.pk, "qty": "6000", "rate": "145"}])
        res = self.client.post(f"/api/sales/invoices/{data['id']}/post/")
        self.assertEqual(res.status_code, 400)
        self.assertIn("Not enough stock", str(res.data))
        self.assertEqual(SalesInvoice.objects.get(pk=data["id"]).number, "")
        self.assertEqual(NumberSeries.objects.get(pk=self.series.pk).next_number, 1)  # rolled back

    def test_date_outside_financial_year_rejected(self):
        body = {"series": self.series.pk, "date": "2027-05-01", "party": self.local.pk, "location": self.fgs.pk,
                "lines": [{"item": self.bracket.pk, "qty": "1", "rate": "1"}]}
        res = self.client.post("/api/sales/invoices/", body, format="json")
        self.assertEqual(res.status_code, 400)

    def test_company_isolation(self):
        other = Company.objects.get(code="HT2")
        foreign_item = Item.objects.get(company=other, code="HT-BRK-101")
        body = {"series": self.series.pk, "date": TODAY.isoformat(), "party": self.local.pk, "location": self.fgs.pk,
                "lines": [{"item": foreign_item.pk, "qty": "1", "rate": "1"}]}
        res = self.client.post("/api/sales/invoices/", body, format="json")
        self.assertEqual(res.status_code, 400)
        outsider = get_user_model().objects.create_user("outsider", password="x")
        client = APIClient()
        client.force_authenticate(outsider)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        self.assertEqual(client.get("/api/sales/invoices/").status_code, 403)

    def test_credit_note_for_rejection_returns_stock(self):
        inv = self._create(self.local, [{"item": self.bracket.pk, "qty": "10", "rate": "145"}])
        self.client.post(f"/api/sales/invoices/{inv['id']}/post/")
        cn_series = NumberSeries.objects.get(company=self.company, doc_type="CN")
        res = self.client.post("/api/sales/notes/", {
            "note_type": "CN", "series": cn_series.pk, "date": TODAY.isoformat(), "party": self.local.pk,
            "against_invoice": inv["id"], "reason": "REJ", "location": self.fgs.pk,
            "lines": [{"item": self.bracket.pk, "qty": "2", "rate": "145"}],
        }, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        res = self.client.post(f"/api/sales/notes/{res.data['id']}/post/")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["number"], "HT1CN/26-27/0001")
        self.assertEqual(stock_on_hand(self.bracket, self.fgs), D("4992"))
        receivable = sum(i.outstanding for i in OpenItem.objects.filter(party=self.local, is_cancelled=False))
        self.assertEqual(receivable, D("1711") - D("342"))  # 1450 + 18% = 1711; 290 + 18% = 342.20 -> 342

    def test_irn_older_than_24_hours_cannot_be_cancelled(self):
        inv = self._create(self.local, [{"item": self.bracket.pk, "qty": "1", "rate": "145"}])
        self.client.post(f"/api/sales/invoices/{inv['id']}/post/")
        process_due()
        EInvoice.objects.filter(invoice_id=inv["id"]).update(ack_date=timezone.now() - timedelta(hours=25))
        res = self.client.post(f"/api/sales/invoices/{inv['id']}/cancel/", {"reason": "late"}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("24 hours", str(res.data))

    def test_order_to_invoice(self):
        so_series = NumberSeries.objects.get(company=self.company, doc_type="SO")
        res = self.client.post("/api/sales/orders/", {
            "series": so_series.pk, "date": TODAY.isoformat(), "party": self.local.pk, "customer_po_no": "PO-1",
            "customer_po_date": TODAY.isoformat(),
            "lines": [{"item": self.bracket.pk, "qty": "10", "rate": "145"}],
        }, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        order = res.data
        pending = self.client.get(f"/api/sales/orders/pending-lines/?party={self.local.pk}").data
        self.assertEqual(pending[0]["balance_qty"], "10.000")
        # The PO number and its date travel together onto the bill.
        self.assertEqual((pending[0]["customer_po_no"], str(pending[0]["customer_po_date"])), ("PO-1", TODAY.isoformat()))
        ol = pending[0]["order_line"]
        inv = self._create(self.local, [{"item": self.bracket.pk, "qty": "10", "rate": "145", "order_line": ol}], order=order["id"])
        self.client.post(f"/api/sales/invoices/{inv['id']}/post/")
        self.assertEqual(self.client.get(f"/api/sales/orders/{order['id']}/").data["status"], "C")
        over = self._create(self.local, [{"item": self.bracket.pk, "qty": "1", "rate": "145", "order_line": ol}])
        self.assertEqual(self.client.post(f"/api/sales/invoices/{over['id']}/post/").status_code, 400)

    def test_billing_clerk_cannot_cancel(self):
        clerk = get_user_model().objects.get(username="billing")
        inv = self._create(self.local, [{"item": self.bracket.pk, "qty": "1", "rate": "145"}])
        client = APIClient()
        client.force_authenticate(clerk)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        self.assertEqual(client.post(f"/api/sales/invoices/{inv['id']}/post/").status_code, 200)
        self.assertEqual(client.post(f"/api/sales/invoices/{inv['id']}/cancel/", {"reason": "x"}, format="json").status_code, 403)
