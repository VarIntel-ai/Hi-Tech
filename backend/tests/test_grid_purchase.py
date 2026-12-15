"""Column filters and heading sort (apps/core/grid.py) on the purchase lists: orders, receipts, bills, indents,
inspections, returns and the supplier list."""
from tests.test_purchase import PurchaseFlowTests


class PurchaseGridTests(PurchaseFlowTests):
    def _rows(self, url, **params):
        res = self.client.get(url, params)
        self.assertEqual(res.status_code, 200, res.data)
        return res.data["results"]

    def test_orders_filter_and_sort(self):
        small = self._order(self.local, [(self.caustic, "1", "100")])           # intra-state: CGST + SGST
        big = self._order(self.outside, [(self.caustic, "10", "3300")])        # inter-state: IGST
        numbers = lambda **p: [r["number"] for r in self._rows("/api/purchase/orders/", **p)]
        self.assertEqual(numbers(f_party=self.outside.name[:6], f_type="P"), [big["number"]])
        self.assertEqual(numbers(f_gst=">1000"), [big["number"]])              # computed GST column
        self.assertEqual(numbers(sort="total"), [small["number"], big["number"]])
        self.assertEqual(numbers(sort="-gst"), [big["number"], small["number"]])

    def test_receipts_value_filter_and_sort(self):
        order = self._authorise(self._order(self.local, [(self.caustic, "10", "100")]))
        whole = self._receipt(order, "4")
        part = self._receipt(order, "5", rejected="3")                         # accepted 2 x 100
        numbers = lambda **p: [r["number"] for r in self._rows("/api/purchase/receipts/", **p)]
        self.assertEqual(numbers(f_value="200"), [part["number"]])
        self.assertEqual(numbers(sort="-value"), [whole["number"], part["number"]])
        self.assertEqual(numbers(f_challan="=16265", sort="value"), [part["number"], whole["number"]])

    def test_suppliers_filter_and_sort(self):
        rows = self._rows("/api/masters/parties/", supplier="true", f_code="=SC0002")
        self.assertEqual([r["code"] for r in rows], ["SC0002"])
        codes = [r["code"] for r in self._rows("/api/masters/parties/", supplier="true", sort="-code", page_size=500)]
        self.assertEqual(codes, sorted(codes, reverse=True))

    def test_other_lists_take_their_columns(self):
        for url, params in [
            ("/api/purchase/bills/", {"f_net": ">0", "f_gst": "<10", "sort": "-gst"}),
            ("/api/purchase/indents/", {"f_items": "RM", "f_priority": "U", "sort": "needed_by"}),
            ("/api/purchase/incoming-inspections/", {"f_party": "x", "f_status": "P", "sort": "-accepted"}),
            ("/api/purchase/returns/", {"f_bill": "x", "f_value": "1..10", "sort": "value"}),
        ]:
            self.assertEqual(self._rows(url, **params), [], url)


# Borrow the purchase tests' set-up only: their own tests already run in tests.test_purchase.
for _name in dir(PurchaseFlowTests):
    if _name.startswith("test_") and _name not in PurchaseGridTests.__dict__:
        setattr(PurchaseGridTests, _name, None)
