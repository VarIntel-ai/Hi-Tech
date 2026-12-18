"""Data-safety rules: protected deletes, frozen GST rate history, party ledger groups, packed stock, Autopack
job work and GST unit codes."""

from datetime import date
from decimal import Decimal as D

from django.db.models.deletion import ProtectedError
from django.utils import timezone

from apps.accounts.models import AccountGroup, LedgerAccount
from apps.core.models import FinancialYear, NumberSeries
from apps.gate.models import GateEntry, JobWorkReceipt, JobWorkReceiptLine
from apps.masters.models import Hsn, Party, Uom
from apps.sales.models import SalesInvoice

from . import test_despatch


class DataSafetyTests(test_despatch.DespatchFlowTests):
    # Do not re-run the despatch tests from the parent class here.
    test_packing_packets_weights_and_order_balance = None
    test_open_order_has_no_quantity_limit_but_stock_is_checked = None
    test_other_customers_order_line_is_rejected = None
    test_di_balance_limits_packing_and_locks_lines = None
    test_di_excel_import = None
    test_autopack_post_and_cancel = None
    test_deleting_draft_autopack_invoice_frees_lines = None
    test_open_order_stays_open_after_invoice = None
    test_expire_releases_order_balance = None
    test_schedule_and_performance = None
    test_despatch_role_cannot_post_invoices = None

    def _manual_invoice(self, party, qty, when="2026-12-05"):
        res = self._ok(self.client.post("/api/sales/invoices/", {
            "series": self.si_series.pk, "date": when, "party": party.pk, "location": self.fgs.pk,
            "lines": [{"item": self.bracket.pk, "qty": qty, "rate": "139.5"}]}, format="json"), 201)
        return self.client.post(f"/api/sales/invoices/{res['id']}/post/")

    def test_company_with_records_cannot_be_deleted(self):
        with self.assertRaises(ProtectedError):
            self.company.delete()

    def test_used_gst_rate_is_frozen(self):
        self._ok(self._manual_invoice(self.other, "10"))
        hsn = self.bracket.hsn
        old = list(hsn.rates.values("effective_from", "gst_rate", "cess_rate"))
        url = f"/api/masters/hsn/{hsn.pk}/"
        base = {"code": hsn.code, "description": hsn.description}
        changed = [{**r, "gst_rate": "12" if r["gst_rate"] != D("12") else "5"} for r in old]
        res = self.client.put(url, {**base, "rates": changed}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("already used on posted documents", str(res.data))
        res = self.client.put(url, {**base, "rates": old + [{"effective_from": "2026-12-01", "gst_rate": "12", "cess_rate": "0"}]}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("must start after 05-12-2026", str(res.data))
        # Adding a future rate is fine, and the used one keeps its row
        first_id = hsn.rates.order_by("effective_from").first().pk
        self._ok(self.client.put(url, {**base, "rates": old + [{"effective_from": "2027-04-01", "gst_rate": "12", "cess_rate": "0"}]}, format="json"))
        self.assertEqual(Hsn.objects.get(pk=hsn.pk).rates.count(), len(old) + 1)
        self.assertTrue(hsn.rates.filter(pk=first_id).exists())

    def test_cancelled_document_does_not_freeze_the_gst_rate(self):
        res = self._ok(self._manual_invoice(self.other, "10"))
        hsn = self.bracket.hsn
        old = list(hsn.rates.values("effective_from", "gst_rate", "cess_rate"))
        url = f"/api/masters/hsn/{hsn.pk}/"
        body = {"code": hsn.code, "description": hsn.description, "rates": old + [{"effective_from": "2026-12-01", "gst_rate": "5", "cess_rate": "0"}]}
        self.assertEqual(self.client.put(url, body, format="json").status_code, 400)
        self._ok(self.client.post(f"/api/sales/invoices/{res['id']}/cancel/", {"reason": "posted at the old rate"}, format="json"))
        self._ok(self.client.put(url, body, format="json"))
        self.assertTrue(hsn.rates.filter(effective_from="2026-12-01", gst_rate=5).exists())

    def test_party_ledger_follows_type(self):
        party = self.customer
        self.assertEqual(party.ledger.group.name, "Sundry Debtors")
        self._ok(self.client.patch(f"/api/masters/parties/{party.pk}/", {"party_type": "S"}, format="json"))
        self.assertEqual(LedgerAccount.objects.get(pk=party.ledger_id).group.name, "Sundry Creditors")
        # A ledger moved to another group by hand stays where it was put
        other_group = AccountGroup.objects.filter(company=self.company).exclude(name__in=("Sundry Debtors", "Sundry Creditors")).first()
        LedgerAccount.objects.filter(pk=party.ledger_id).update(group=other_group)
        self._ok(self.client.patch(f"/api/masters/parties/{party.pk}/", {"party_type": "C"}, format="json"))
        self.assertEqual(LedgerAccount.objects.get(pk=party.ledger_id).group_id, other_group.pk)

    def test_manual_invoice_cannot_use_packed_stock(self):
        from apps.inventory.models import stock_on_hand

        on_hand = stock_on_hand(self.bracket, self.fgs)
        order = self._order([(self.bracket, str(on_hand), "139.5")])
        self._ok(self._packing([{"order_line": order["lines"][0]["id"], "qty": str(on_hand - 50)}]), 201)
        res = self._manual_invoice(self.other, "100")
        self.assertEqual(res.status_code, 400)
        self.assertIn("packed for other invoices", str(res.data))
        self._ok(self._manual_invoice(self.other, "50"))
        # The packing list itself can still be billed through Autopack and posted
        rows = self._ok(self.client.get(f"/api/despatch/billable/?party={self.customer.pk}"))
        inv = self._ok(self.client.post("/api/despatch/autopack/", {
            "party": self.customer.pk, "series": self.si_series.pk, "date": "2026-12-05", "lines": [r["id"] for r in rows]}, format="json"), 201)
        self._ok(self.client.post(f"/api/sales/invoices/{inv['invoice']}/post/"))

    def _challan(self, item, qty):
        c = self.company
        fy = FinancialYear.for_date(c, date(2026, 12, 1))
        ge = GateEntry.objects.create(company=c, financial_year=fy, series=NumberSeries.objects.filter(company=c).first(),
                                      number="GE-T1", entry_at=timezone.now(), party=self.customer)
        rec = JobWorkReceipt.objects.create(company=c, financial_year=fy, series=ge.series, number="JR-T1", date="2026-12-01",
                                            gate_entry=ge, party=self.customer, status=JobWorkReceipt.Status.AUTHORISED)
        JobWorkReceiptLine.objects.create(receipt=rec, line_no=1, item=item, challan_qty=qty, received_qty=qty, location=self.fgs)

    def test_autopack_marks_job_work(self):
        order = self._order([(self.bracket, "100", "4.5"), (self.hinge, "40", "6")])
        b, h = order["lines"]
        self._ok(self._packing([{"order_line": b["id"], "qty": "100"}]), 201)
        rows = self._ok(self.client.get(f"/api/despatch/billable/?party={self.customer.pk}"))
        plain = self._ok(self.client.post("/api/despatch/autopack/", {
            "party": self.customer.pk, "series": self.si_series.pk, "date": "2026-12-05", "lines": [r["id"] for r in rows]}, format="json"), 201)
        self.assertFalse(SalesInvoice.objects.get(pk=plain["invoice"]).job_work)

        self._challan(self.hinge, D("40"))
        self._ok(self._packing([{"order_line": h["id"], "qty": "40"}]), 201)
        rows = self._ok(self.client.get(f"/api/despatch/billable/?party={self.customer.pk}"))
        jw = self._ok(self.client.post("/api/despatch/autopack/", {
            "party": self.customer.pk, "series": self.si_series.pk, "date": "2026-12-05", "lines": [r["id"] for r in rows]}, format="json"), 201)
        inv = SalesInvoice.objects.get(pk=jw["invoice"])
        self.assertTrue(inv.job_work)
        self.assertEqual(sum(r.qty for r in inv.job_work_returns.all()), D("40"))

    def test_gst_unit_code_must_be_valid(self):
        res = self.client.post("/api/masters/uoms/", {"code": "PC2", "name": "Piece", "gst_uqc": "PCE", "decimals": 0}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("gst_uqc", res.data)
        self._ok(self.client.post("/api/masters/uoms/", {"code": "PC2", "name": "Piece", "gst_uqc": "pcs", "decimals": 0}, format="json"), 201)
        self.assertEqual(Uom.objects.get(company=self.company, code="PC2").gst_uqc, "PCS")
        self.assertTrue(Party.objects.filter(company=self.company).exists())
