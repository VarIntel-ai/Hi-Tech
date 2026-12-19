"""Open purchase-order lines (legacy PODATA.O_QTY 0): no quantity limit, never closed by receipts.

High Tech's purchase orders in CMC are mostly open: 117 of the 142 lines its PQ gate entries were received against
have order quantity 0.
"""

from decimal import Decimal as D

from apps.purchase.models import PurchaseOrder

from .test_purchase import PurchaseFlowTests


class OpenPurchaseLineTests(PurchaseFlowTests):
    def _open_order(self):
        # Quantity 0 on the PO screen is an open line, as CMC's orders (O_QTY 0).
        return self._authorise(self._order(self.local, [(self.caustic, "0", "3300")]))

    def test_open_line_is_saved_and_authorised_from_the_screen(self):
        order = self._open_order()
        self.assertEqual(order["status"], "A")
        self.assertEqual(D(order["lines"][0]["qty"]), 0)
        res = self.client.post("/api/purchase/orders/", {
            "series": self.po_series.pk, "date": "2026-10-01", "po_type": "P", "party": self.local.pk, "valid_upto": "2027-03-31",
            "lines": [{"item": self.caustic.pk, "qty": "-1", "rate": "3300"}]}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("qty", str(res.data))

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

    def test_open_line_may_leave_the_rate_to_the_receipt(self):
        order = self._authorise(self._order(self.local, [(self.caustic, "0", "0")]))
        self.assertEqual(order["status"], "A")
        res = self.client.post(f"/api/purchase/orders/{self._order(self.local, [(self.caustic, '5', '0')])['id']}/authorise/")
        self.assertEqual(res.status_code, 400)
        self.assertIn("enter a rate", str(res.data))

    def test_bill_prices_an_open_line_without_a_rate_difference(self):
        # High Tech PO 1: open line, no rate; the bill (P3 1, 3-Apr-2026) sets 205. Nothing to accept.
        order = self._authorise(self._order(self.local, [(self.caustic, "0", "0")]))
        receipt = self._receipt(order, "150")
        receipt["lines"][0]["assessable_rate"] = "205"
        self._ok(self.client.post(f"/api/purchase/receipts/{receipt['id']}/authorise/"))
        body = {"series": self.pb_series.pk, "date": "2026-10-10", "party": self.local.pk, "bill_no": "2600050", "bill_date": "2026-10-06",
                "lines": [{"mrn_line": receipt["lines"][0]["id"], "qty": "150", "rate": "205"}]}
        bill = self._ok(self.client.post("/api/purchase/bills/", body, format="json"), 201)
        self.assertEqual(bill["rate_differences"], [])
        self._ok(self.client.post(f"/api/purchase/bills/{bill['id']}/post/"))
        # A rated order line still asks for the tick.
        order = self._authorise(self._order(self.local, [(self.caustic, "0", "200")]))
        receipt = self._receipt(order, "10")
        self._ok(self.client.post(f"/api/purchase/receipts/{receipt['id']}/authorise/"))
        body.update(bill_no="2600051", lines=[{"mrn_line": receipt["lines"][0]["id"], "qty": "10", "rate": "205"}])
        bill = self._ok(self.client.post("/api/purchase/bills/", body, format="json"), 201)
        self.assertEqual(len(bill["rate_differences"]), 1)

    def test_open_line_with_receipts_can_be_amended(self):
        order = self._open_order()
        self._ok(self.client.post(f"/api/purchase/receipts/{self._receipt(order, '400')['id']}/authorise/"))
        self._ok(self.client.post(f"/api/purchase/orders/{order['id']}/amend/"))
        line = {"id": order["lines"][0]["id"], "item": self.caustic.pk, "qty": "0", "rate": "3400"}
        body = {k: order[k] for k in ("series", "date", "po_type", "party", "valid_upto")}
        res = self.client.put(f"/api/purchase/orders/{order['id']}/", {**body, "lines": [line]}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        res = self.client.put(f"/api/purchase/orders/{order['id']}/", {**body, "lines": [{**line, "qty": "100"}]}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("already received", str(res.data))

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
