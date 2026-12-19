"""Column filters and heading sort on the despatch lists (packing lists, DI, monthly schedules)."""
from apps.despatch.models import DeliveryInstruction, DeliveryInstructionLine, MonthlySchedule, MonthlyScheduleLine
from tests.test_despatch import DespatchFlowTests


class DespatchGridTests(DespatchFlowTests):
    def test_packing_list_filters_and_sort(self):
        order = self._order([(self.bracket, "500", "100"), (self.hinge, "100", "300")])
        b, h = order["lines"]
        small = self._ok(self._packing([{"order_line": b["id"], "qty": "10"}], vehicle_no="HR55A1"), 201)
        big = self._ok(self._packing([{"order_line": b["id"], "qty": "100"}, {"order_line": h["id"], "qty": "20"}]), 201)
        get = lambda **p: [r["number"] for r in self._ok(self.client.get("/api/despatch/packing-lists/", {"status": "A", **p}))["results"]]
        self.assertEqual(get(f_qty=">50"), [big["number"]])                     # total of the lines
        self.assertEqual(get(f_value="1000"), [small["number"]])                # 10 x 100
        self.assertEqual(get(f_vehicle="hr55"), [small["number"]])
        self.assertEqual(get(f_party=self.customer.name[:5], sort="qty"), [small["number"], big["number"]])
        self.assertEqual(get(sort="-packets"), [big["number"], small["number"]])
        # A search through the lines does not multiply the totals it is sorted or filtered by
        self.assertEqual(get(search=small["number"], f_qty="10"), [small["number"]])

    def test_di_and_schedule_filters_and_sort(self):
        c = self.company
        d1 = DeliveryInstruction.objects.create(company=c, party=self.customer, date="2026-12-01")
        DeliveryInstructionLine.objects.create(di=d1, line_no=1, item=self.bracket, di_no="DI-111", qty="40")
        d2 = DeliveryInstruction.objects.create(company=c, party=self.other, date="2026-12-02")
        DeliveryInstructionLine.objects.create(di=d2, line_no=1, item=self.bracket, di_no="DI-222", qty="10")
        DeliveryInstructionLine.objects.create(di=d2, line_no=2, item=self.hinge, di_no="DI-223", qty="10")
        get = lambda **p: [r["id"] for r in self._ok(self.client.get("/api/despatch/delivery-instructions/", p))["results"]]
        self.assertEqual(get(f_di_numbers="DI-22"), [d2.pk])                    # each DI once, though two lines match
        self.assertEqual(get(f_lines="2"), [d2.pk])
        self.assertEqual(get(sort="-qty"), [d1.pk, d2.pk])
        self.assertEqual(get(f_date_from="2026-12-01", f_date_to="2026-12-01"), [d1.pk])
        self.assertEqual(sorted(get(f_date_from="2026-12-01")), sorted([d1.pk, d2.pk]))  # From alone: that day onwards

        s1 = MonthlySchedule.objects.create(company=c, party=self.customer, year=2026, month=11, schedule_date="2026-10-25")
        s2 = MonthlySchedule.objects.create(company=c, party=self.customer, year=2027, month=1, schedule_date="2026-12-28")
        MonthlyScheduleLine.objects.create(schedule=s2, line_no=1, item=self.bracket, days={"5": "100"})
        rows = lambda **p: [r["id"] for r in self._ok(self.client.get("/api/despatch/schedules/", p))["results"] if r["id"] in (s1.pk, s2.pk)]
        self.assertEqual(rows(sort="month"), [s1.pk, s2.pk])
        self.assertEqual(rows(sort="-month"), [s2.pk, s1.pk])
        self.assertEqual(rows(f_items="1"), [s2.pk])


# Borrow the despatch tests' set-up only: their own tests already run in tests.test_despatch.
for _name in dir(DespatchFlowTests):
    if _name.startswith("test_") and _name not in DespatchGridTests.__dict__:
        setattr(DespatchGridTests, _name, None)
