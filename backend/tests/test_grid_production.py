"""Column filters and heading sort on the production lists (work orders, production entries, held parts)."""
from tests.test_production import ProductionFlowTests


class ProductionGridTests(ProductionFlowTests):
    def _numbers(self, url, **params):
        res = self.client.get(url, params)
        self.assertEqual(res.status_code, 200, res.data)
        return [r["number"] for r in res.data["results"]]

    def test_work_order_filters_and_sort(self):
        small = self._wo(qty="50", lot_no="LOT-S")
        big = self._wo(qty="400", lot_no="LOT-B")
        self._ok(self._entry(big, "30"))
        url = "/api/production/work-orders/"
        self.assertEqual(self._numbers(url, f_lot="lot-s"), [small["number"]])
        self.assertEqual(self._numbers(url, f_planned=">100", f_lot="LOT-*"), [big["number"]])     # a total of the lines
        self.assertEqual(self._numbers(url, f_made="30"), [big["number"]])                          # posted production only
        self.assertEqual(self._numbers(url, f_lot="LOT-*", sort="planned"), [small["number"], big["number"]])
        self.assertEqual(self._numbers(url, f_lot="LOT-*", sort="-planned"), [big["number"], small["number"]])
        # Filtering through the lines' items lists each order once
        res = self.client.get(url, {"f_items": self.part.code, "f_lot": "LOT-*"})
        self.assertEqual(res.data["count"], 2)

    def test_entry_filters_and_sort(self):
        wo = self._wo(qty="500")
        a = self._ok(self._entry(wo, "40", rej="4", reasons=[(self.r_thick, "4")]))
        b = self._ok(self._entry(wo, "100"))
        url, mine = "/api/production/entries/", {"search": wo["number"]}   # only this work order's entries
        self.assertEqual(self._numbers(url, f_rejected=">0", **mine), [a["number"]])
        self.assertEqual(self._numbers(url, f_good="36", **mine), [a["number"]])
        self.assertEqual(self._numbers(url, sort="-made", **mine), [b["number"], a["number"]])
        self.assertEqual(self._numbers(url, f_status="P", sort="made", **mine), [a["number"], b["number"]])
        self.assertEqual(self._numbers(url, f_status="D", **mine), [])
        # The inspection lists (inspected, held) take their columns too
        res = self.client.get("/api/production/inspections/", {"sort": "-lot", "f_lot": ">0", "f_by": "adm", "f_hold_reason": "DEV", "on_hold": "1"})
        self.assertEqual(res.status_code, 200, res.data)


# Borrow the production tests' set-up only: their own tests already run in tests.test_production.
for _name in dir(ProductionFlowTests):
    if _name.startswith("test_") and _name not in ProductionGridTests.__dict__:
        setattr(ProductionGridTests, _name, None)
