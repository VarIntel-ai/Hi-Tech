"""Customer schedule -> production plan -> material requirement / shortage -> draft work orders."""

from decimal import Decimal as D

from apps.production.models import WorkOrder

from . import test_production


class PlanningTests(test_production.ProductionFlowTests):
    # Do not re-run the production tests from the parent class here.
    test_bom_revision_lock = test_work_order_rules = test_production_backflush_rejection_and_qc = None
    test_cancel_production_and_inspection = test_not_enough_material = test_item_without_qc_goes_straight_to_store = None
    test_roles = None

    def _schedule(self):
        body = {"party": self.party.pk, "year": 2026, "month": 12, "schedule_date": "2026-12-01",
                "lines": [{"item": self.part.pk, "days": {"5": "300", "20": "500"}}]}
        return self._ok(self.client.post("/api/despatch/schedules/", body, format="json"), 201)

    def _need(self, item, qty):
        line = self.bom.lines.get(component=item)
        return line.need_for(D(qty))

    def _row(self, rows, item):
        return next(r for r in rows if r["item"] == item.pk)

    def test_plan_material_and_work_orders(self):
        self._schedule()
        data = self._ok(self.client.get("/api/production/plan/?year=2026&month=12"))
        row = self._row(data["plan"], self.part)
        self.assertEqual((D(row["scheduled"]), D(row["despatched"]), D(row["on_work_orders"]), D(row["to_make"])),
                         (D("800"), D("0"), D("0"), D("800") - D(row["finished_stock"])))
        self.assertTrue(row["is_jobwork"])
        # Job-work parts waiting in the job-work store are not finished stock
        self.assertEqual(D(row["finished_stock"]), D("0"))
        chem = self._row(data["rows"], self.chem)
        self.assertEqual(D(chem["required"]), self._need(self.chem, "800"))
        self.assertEqual(D(chem["in_stock"]), D("50"))
        self.assertEqual(D(chem["shortage"]), max(D("0"), self._need(self.chem, "800") - D("50")))
        if self.bom.lines.filter(component=self.part).exists():
            self.assertTrue(self._row(data["rows"], self.part)["customer_supplied"])
        # Up to the 10th only the first delivery counts
        early = self._ok(self.client.get("/api/production/plan/?year=2026&month=12&upto=10"))
        self.assertEqual(D(self._row(early["plan"], self.part)["scheduled"]), D("300"))

        # An approved work order covers part of it and its material is committed
        self._wo("500")
        data = self._ok(self.client.get("/api/production/plan/?year=2026&month=12"))
        self.assertEqual(D(self._row(data["plan"], self.part)["to_make"]), D("300"))
        short = self._ok(self.client.get("/api/production/shortage/"))
        self.assertEqual(D(self._row(short["rows"], self.chem)["committed"]), self._need(self.chem, "500"))

        # Job work needs the customer
        body = {"series": self.wo_series.pk, "date": "2026-12-02", "lines": [{"item": self.part.pk, "qty": "300"}]}
        self._ok(self.client.post("/api/production/plan/work-orders/", body, format="json"), 400)
        body["lines"][0]["party"] = self.party.pk
        made = self._ok(self.client.post("/api/production/plan/work-orders/", body, format="json"), 201)["work_orders"]
        self.assertEqual(len(made), 1)
        wo = WorkOrder.objects.get(pk=made[0]["id"])
        self.assertEqual((wo.status, wo.wo_type, wo.party_id, wo.location_id), ("D", "JW", self.party.pk, self.bom.location_id))
        self.assertEqual(wo.lines.get().plan_qty, D("300"))
        data = self._ok(self.client.get("/api/production/plan/?year=2026&month=12"))
        self.assertEqual(D(self._row(data["plan"], self.part)["to_make"]), D("0"))
        # It is approved on the work order screen as usual
        self._ok(self.client.post(f"/api/production/work-orders/{wo.pk}/approve/"))

    def test_nothing_scheduled(self):
        data = self._ok(self.client.get("/api/production/plan/?year=2026&month=12"))
        self.assertEqual(data["plan"], [])
        self._ok(self.client.get("/api/production/plan/?year=2026&month=13"), 400)
