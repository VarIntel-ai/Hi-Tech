"""Excel-style column filters and heading sort on list screens (apps/core/grid.py), tried on the gate register."""
from tests.test_gate import GateFlowTests


class GridFilterTests(GateFlowTests):
    def setUp(self):
        super().setUp()
        self.a = self._gate_entry(challan_no="TAL-100", bill_no="B1", vehicle_no="HR55A1234", invoice_value="1000",
                                  entry_at="2026-06-10T10:00:00+05:30")
        self.b = self._gate_entry(challan_no="TAL-200", bill_no="B2", vehicle_no="", invoice_value="60000", no_eway_bill=True,
                                  no_eway_bill_reason="test", entry_at="2026-06-12T10:00:00+05:30")
        self.c = self._gate_entry(challan_no="XYZ-300", bill_no="B3", vehicle_no="DL1C9999", invoice_value="250",
                                  entry_at="2026-06-14T10:00:00+05:30",
                                  lines=[{"item": self.plate.pk, "order_line": self.order_lines[self.plate.pk].pk, "challan_qty": "5"}])

    def _numbers(self, **params):
        res = self.client.get("/api/gate/entries/", params)
        self.assertEqual(res.status_code, 200, res.data)
        return [r["challan_no"] for r in res.data["results"]]

    def test_text_operators(self):
        self.assertEqual(set(self._numbers(f_challan="tal")), {"TAL-100", "TAL-200"})          # contains
        self.assertEqual(set(self._numbers(f_challan="*00")), {"TAL-100", "TAL-200", "XYZ-300"})  # ends with
        self.assertEqual(self._numbers(f_challan="XYZ*"), ["XYZ-300"])                         # starts with
        self.assertEqual(self._numbers(f_challan="=tal-100"), ["TAL-100"])                     # exactly
        self.assertEqual(self._numbers(f_challan="!tal"), ["XYZ-300"])                         # does not contain
        self.assertEqual(set(self._numbers(f_challan="TAL-100,XYZ")), {"TAL-100", "XYZ-300"})  # any of
        self.assertEqual(self._numbers(f_vehicle="="), ["TAL-200"])                            # blank
        self.assertEqual(set(self._numbers(f_vehicle="!=")), {"TAL-100", "XYZ-300"})           # not blank

    def test_number_and_date_operators(self):
        self.assertEqual(self._numbers(f_value=">50000"), ["TAL-200"])
        self.assertEqual(set(self._numbers(f_value="200..1000")), {"TAL-100", "XYZ-300"})
        self.assertEqual(self._numbers(f_value="250"), ["XYZ-300"])
        self.assertEqual(self._numbers(f_qty="<10"), ["XYZ-300"])          # a total of the lines
        self.assertEqual(set(self._numbers(f_lines="2")), {"TAL-100", "TAL-200"})
        # Only From: that day onwards (the chip reads "from 12-06-2026"); only To: up to that day.
        self.assertEqual(set(self._numbers(f_date_from="12-06-2026")), {"TAL-200", "XYZ-300"})
        self.assertNotIn("TAL-200", self._numbers(f_date_to="11-06-2026"))
        self.assertEqual(self._numbers(f_date_from="12-06-2026", f_date_to="12-06-2026"), ["TAL-200"])
        self.assertEqual(set(self._numbers(f_date_from="2026-06-11", f_date_to="2026-06-30")), {"TAL-200", "XYZ-300"})

    def test_bad_values_say_which_column(self):
        res = self.client.get("/api/gate/entries/", {"f_value": "abc", "f_date_from": "31-31-2026"})
        self.assertEqual(res.status_code, 400)
        self.assertIn("not a number", str(res.data["f_value"]))
        self.assertIn("not a date", str(res.data["f_date_from"]))

    def test_heading_sort_and_counts_stay_right(self):
        self.assertEqual(self._numbers(sort="value"), ["XYZ-300", "TAL-100", "TAL-200"])
        qty_desc = self.client.get("/api/gate/entries/", {"sort": "-qty"}).data["results"]
        self.assertEqual(qty_desc[-1]["challan_no"], "XYZ-300")
        # Filtering by a receipt number shows each entry once, and the count is right
        self._receipt(self.a)
        res = self.client.get("/api/gate/entries/", {"f_receipt": "JR", "sort": "-qty"})
        self.assertEqual(res.data["count"], 1)
        self.assertEqual(res.data["results"][0]["total_challan_qty"], "1808.000")


# Borrow the gate tests' set-up only: their own tests already run in tests.test_gate.
for _name in dir(GateFlowTests):
    if _name.startswith("test_") and _name not in GridFilterTests.__dict__:
        setattr(GridFilterTests, _name, None)


from django.test import SimpleTestCase  # noqa: E402

from apps.core.grid import BOOL, CHOICE, DATE, DATETIME, NUMBER, TEXT, auto_col, column_q  # noqa: E402
from apps.gate.models import GateEntry  # noqa: E402


class AutoColumnTests(SimpleTestCase):
    """grid_fields: the kind of each column is read from the model."""

    def test_kinds_come_from_the_model(self):
        kinds = {p: (auto_col(GateEntry, p).kind, auto_col(GateEntry, p).many) for p in
                 ["number", "entry_at", "challan_date", "invoice_value", "status", "party__name", "no_eway_bill", "receipts__number", "party"]}
        self.assertEqual(kinds["number"], (TEXT, False))
        self.assertEqual(kinds["entry_at"], (DATETIME, False))
        self.assertEqual(kinds["challan_date"], (DATE, False))
        self.assertEqual(kinds["invoice_value"], (NUMBER, False))
        self.assertEqual(kinds["status"], (CHOICE, False))
        self.assertEqual(kinds["party__name"], (TEXT, False))
        self.assertEqual(kinds["no_eway_bill"], (BOOL, False))
        self.assertEqual(kinds["receipts__number"], (TEXT, True))
        self.assertEqual(kinds["party"][0], NUMBER)  # a foreign key alone filters by its id
        self.assertEqual(auto_col(GateEntry, "party").field, "party__pk")

    def test_yes_no(self):
        col = auto_col(GateEntry, "no_eway_bill")
        self.assertEqual(str(column_q(col, "yes")), str(column_q(col, "true")))
        with self.assertRaises(ValueError):
            column_q(col, "maybe")
