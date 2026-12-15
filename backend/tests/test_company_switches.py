"""Audit of the company switches on Administration > Settings: each one is flipped off and on and the system must
behave differently. (The F57 switch is covered in test_receipt_fields.ReceiptFieldTests.)"""
from decimal import Decimal as D

from apps.core.models import NumberSeries
from apps.gst.models import EInvoice
from apps.gst.services import process_due
from apps.inventory.models import stock_on_hand

from .test_billing_flow import TODAY, BillingFlowTests
from .test_purchase import PurchaseFlowTests


class SalesSwitchTests(BillingFlowTests):
    def _switch(self, **flags):
        type(self.company).objects.filter(pk=self.company.pk).update(**flags)

    def _post(self, inv):
        return self.client.post(f"/api/sales/invoices/{inv['id']}/post/")

    def test_invoice_above_order_balance(self):
        so_series = NumberSeries.objects.get(company=self.company, doc_type="SO")
        order = self.client.post("/api/sales/orders/", {
            "series": so_series.pk, "date": TODAY.isoformat(), "party": self.local.pk, "customer_po_no": "PO-9",
            "lines": [{"item": self.bracket.pk, "qty": "10", "rate": "145"}]}, format="json").data
        ol = order["lines"][0]["id"]
        self._switch(allow_over_order_invoice=False)
        over = self._create(self.local, [{"item": self.bracket.pk, "qty": "12", "rate": "145", "order_line": ol}])
        res = self._post(over)
        self.assertEqual(res.status_code, 400)
        self.assertIn("exceeds the balance", str(res.data))
        self._switch(allow_over_order_invoice=True)
        self.assertEqual(self._post(over).status_code, 200)

    def test_invoice_without_enough_stock(self):
        qty = str(stock_on_hand(self.bracket, self.fgs) + 5)
        self._switch(allow_negative_stock=False)
        inv = self._create(self.local, [{"item": self.bracket.pk, "qty": qty, "rate": "1"}])
        self.assertEqual(self._post(inv).status_code, 400)
        self._switch(allow_negative_stock=True)
        self.assertEqual(self._post(inv).status_code, 200)
        self.assertEqual(stock_on_hand(self.bracket, self.fgs), -5)

    def test_round_off(self):
        line = [{"item": self.bracket.pk, "qty": "1", "rate": "145.37"}]   # 145.37 + CGST 13.08 + SGST 13.08 = 171.53
        self._switch(round_off_invoice=False)
        exact = self._create(self.local, line)
        self.assertEqual(D(exact["round_off"]), 0)
        self.assertEqual(D(exact["grand_total"]), D("171.53"))
        self._switch(round_off_invoice=True)
        rounded = self._create(self.local, line)
        self.assertEqual(D(rounded["grand_total"]), D("172.00"))
        self.assertEqual(D(rounded["round_off"]), D("0.47"))

    def test_einvoicing(self):
        line = [{"item": self.bracket.pk, "qty": "1", "rate": "145"}]
        self._switch(einvoice_enabled=False)
        off = self._create(self.local, line)
        self.assertEqual(self._post(off).status_code, 200)
        self._switch(einvoice_enabled=True)
        on = self._create(self.local, line)
        self.assertEqual(self._post(on).status_code, 200)
        process_due()
        self.assertFalse(EInvoice.objects.filter(invoice_id=off["id"]).exists())
        self.assertTrue(EInvoice.objects.filter(invoice_id=on["id"]).exists())


class PurchaseSwitchTests(PurchaseFlowTests):
    def test_receipt_needs_purchase_order(self):
        type(self.company).objects.filter(pk=self.company.pk).update(purchase_receipt_needs_po=False)
        body = {"series": self.mr_series.pk, "date": "2026-10-05", "party": self.local.pk, "challan_no": "77",
                "lines": [{"item": self.caustic.pk, "received_qty": "5", "rate": "100", "location": self.rms.pk}]}
        self._ok(self.client.post("/api/purchase/receipts/", body, format="json"), 201)

        type(self.company).objects.filter(pk=self.company.pk).update(purchase_receipt_needs_po=True)
        res = self.client.post("/api/purchase/receipts/", {**body, "challan_no": "78"}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("receipts need a purchase order", str(res.data))
        # a line picked from an authorised order still goes through
        order = self._authorise(self._order(self.local, [(self.caustic, "10", "3300")]))
        self._receipt(order, "10")


# Only the switch tests run here, not the inherited flows.
for _base, _cls in ((BillingFlowTests, SalesSwitchTests), (PurchaseFlowTests, PurchaseSwitchTests)):
    for _name in [n for n in dir(_base) if n.startswith("test_")]:
        setattr(_cls, _name, None)
