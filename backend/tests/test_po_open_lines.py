"""Open purchase-order lines (legacy PODATA.O_QTY 0): no quantity limit, never closed by receipts.

High Tech's purchase orders in CMC are mostly open: 117 of the 142 lines its PQ gate entries were received against
have order quantity 0.
"""

from decimal import Decimal as D

from apps.purchase.models import PurchaseOrder, PurchaseOrderLine

from .test_purchase import PurchaseFlowTests


class OpenPurchaseLineTests(PurchaseFlowTests):
    def _open_order(self):
        order = self._authorise(self._order(self.local, [(self.caustic, "10", "3300")]))
        # The PO screen asks for a quantity; open lines come from CMC's orders (qty 0 there).
        PurchaseOrderLine.objects.filter(pk=order["lines"][0]["id"]).update(qty=0)
        return order

    def test_open_line_is_pending_and_takes_any_quantity(self):
        order = self._open_order()
        rows = self._ok(self.client.get("/api/purchase/orders/pending-lines/", {"party": self.local.pk}))
        row = next(r for r in rows if r["po_line"] == order["lines"][0]["id"])
        self.assertTrue(row["open_ended"])
        receipt = self._receipt(order, "500")
        self._ok(self.client.post(f"/api/purchase/receipts/{receipt['id']}/authorise/"))
        # Still open, still offered: an open line is never "fully received".
        self.assertEqual(PurchaseOrder.objects.get(pk=order["id"]).status, "A")
        rows = self._ok(self.client.get("/api/purchase/orders/pending-lines/", {"party": self.local.pk}))
        self.assertIn(order["lines"][0]["id"], [r["po_line"] for r in rows])
        self.assertEqual(D(self._receipt(order, "50")["lines"][0]["received_qty"]), D("50"))

    def test_line_with_quantity_still_stops_over_receipt(self):
        order = self._authorise(self._order(self.local, [(self.caustic, "10", "3300")]))
        rows = self._ok(self.client.get("/api/purchase/orders/pending-lines/", {"party": self.local.pk}))
        self.assertFalse(next(r for r in rows if r["po_line"] == order["lines"][0]["id"])["open_ended"])
        res = self.client.post("/api/purchase/receipts/", {"series": self.mr_series.pk, "date": "2026-10-05", "party": self.local.pk,
                               "lines": [{"po_line": order["lines"][0]["id"], "received_qty": "11", "location": self.rms.pk}]}, format="json")
        self.assertEqual(res.status_code, 400)

    def test_pending_lines_refuse_an_impossible_date(self):
        res = self.client.get("/api/purchase/orders/pending-lines/?on=2026-02-31")
        self.assertEqual(res.status_code, 400)
