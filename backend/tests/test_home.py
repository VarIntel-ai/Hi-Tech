"""The home screen feed (GET /api/home/): sections by permission, the "Needs attention" rows and the query budget."""

from datetime import timedelta
from decimal import Decimal as D
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.management import call_command
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import OpenItem
from apps.core.home import PRIORITY, TONE_RANK, _challan_picture, _schedule_position
from apps.core.models import Company
from apps.masters.models import Item, Party

SECTIONS = {"sales", "money", "jobwork", "despatch", "production", "stock"}


class HomeFeedTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")
        cls.customer = Party.objects.get(company=cls.company, code="C001")

    def setUp(self):
        cache.clear()  # the open-challan list is kept for two minutes; every test starts without it
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))

    def home(self):
        res = self.client.get("/api/home/")
        self.assertEqual(res.status_code, 200, res.data)
        return res.data

    def test_admin_sees_every_section(self):
        data = self.home()
        self.assertTrue(SECTIONS <= set(data), set(data))
        self.assertEqual(data["today"], timezone.localdate().isoformat())
        self.assertEqual(len(data["sales"]["daily"]), 30)
        self.assertEqual(len(data["money"]["daily"]), 30)
        self.assertEqual(data["money"]["daily"][-1]["balance"], data["money"]["total"])
        self.assertEqual(D(data["money"]["bank"]) + D(data["money"]["cash"]), D(data["money"]["total"]))
        self.assertEqual(len(data["production"]["series"]), 14)
        for key in ("challans", "customers", "over_limit", "near_limit", "calm", "flagged", "limit_days", "today", "last_day"):
            self.assertIn(key, data["jobwork"])

    def test_attention_rows_are_ordered_and_complete(self):
        rows = self.home()["attention"]
        self.assertEqual({r["key"] for r in rows}, set(PRIORITY))  # the administrator may see every kind of row
        order = [(TONE_RANK[r["tone"]], PRIORITY.index(r["key"])) for r in rows]
        self.assertEqual(order, sorted(order))
        for r in rows:
            self.assertEqual(set(r), {"key", "label", "count", "tone", "to", "info"})
            self.assertTrue(r["to"].startswith("/"))

    def test_sections_follow_permissions(self):
        user = get_user_model().objects.get(username="billing")
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        data = client.get("/api/home/").data
        self.assertIn("sales", data)
        for section, perm in (("production", "production.view_productionentry"), ("stock", "inventory.view_stockmovement"),
                              ("jobwork", "gate.view_jobworkreceipt"), ("despatch", "despatch.view_monthlyschedule")):
            self.assertEqual(section in data, user.has_perm(perm), section)
        keys = {r["key"] for r in data["attention"]}
        # Rows built from a section never appear without it.
        self.assertEqual("jw_over_limit" in keys, "jobwork" in data)
        self.assertLessEqual(keys & {"stock_low"}, {"stock_low"} if "stock" in data else set())
        self.assertLessEqual(keys & {"payments_late"}, {"payments_late"} if "receivable" in data.get("money", {}) else set())

    def test_late_customer_payment_shows_in_the_money_section(self):
        today = timezone.localdate()
        before = D(self.home()["money"]["receivable"]["overdue"])
        common = dict(company=self.company, side=OpenItem.Side.RECEIVABLE, party=self.customer, doc_type="SI", doc_date=today - timedelta(days=40))
        OpenItem.objects.create(**common, doc_number="T-LATE", due_date=today - timedelta(days=10), amount=D("1500.00"), settled=D("500.00"))
        OpenItem.objects.create(**common, doc_number="T-TODAY", due_date=today, amount=D("700.00"))
        data = self.home()
        recv = data["money"]["receivable"]
        self.assertEqual(D(recv["overdue"]), before + D("1000.00"))
        self.assertGreaterEqual(D(recv["due_this_week"]), D("700.00"))  # a bill due today counts as due this week, not late
        self.assertGreaterEqual(recv["late"]["parties"], 1)
        row = next(r for r in data["attention"] if r["key"] == "payments_late")
        self.assertEqual((row["count"], row["tone"], row["to"]), (recv["late"]["parties"], "warning", "/reports/outstanding"))
        self.assertEqual(row["info"]["name"], recv["late"]["worst"]["name"])

    def test_another_customers_advance_does_not_hide_a_late_payment(self):
        today = timezone.localdate()
        other = Party.objects.filter(company=self.company).exclude(pk=self.customer.pk).first()
        common = dict(company=self.company, side=OpenItem.Side.RECEIVABLE, doc_date=today - timedelta(days=40))
        OpenItem.objects.create(**common, party=self.customer, doc_type="SI", doc_number="T-LATE", due_date=today - timedelta(days=20), amount=D("100000.00"))
        before = self.home()["money"]["receivable"]
        # Money another customer paid on account (a negative open item) must not shrink what is late.
        OpenItem.objects.create(**common, party=other, doc_type="RV", doc_number="T-ADV", due_date=today - timedelta(days=1), amount=D("-600000.00"))
        after = self.home()["money"]["receivable"]
        self.assertEqual(D(after["overdue"]), D(before["overdue"]))
        self.assertGreaterEqual(D(after["overdue"]), D("100000.00"))
        self.assertEqual(D(after["total"]), D(before["total"]) - D("600000.00"))
        self.assertEqual(after["late"], before["late"])

    def test_rejected_counts_the_quality_check_too(self):
        """A lot the inspector rejects is rejected, even when the line itself reported none (as the Rejection analysis report counts it)."""
        from apps.core.models import NumberSeries
        from apps.inventory.models import StockMovement
        from apps.masters.models import Location
        from apps.production.models import Inspection, Machine, Operator, ProductionEntry, ProductionLine, Reason, Shift

        c, today = self.company, timezone.localdate()
        part = Item.objects.get(company=c, code="JW-BPL-650")
        loc = {l.code: l for l in Location.objects.filter(company=c)}
        shift, machine = Shift.objects.get(company=c, code="A"), Machine.objects.get(company=c, code="ANO-01")
        StockMovement.objects.create(company=c, item=part, location=loc["JWS"], date=today - timedelta(days=5), qty_in=1000, reference="test receipt")
        StockMovement.objects.create(company=c, item=Item.objects.get(company=c, code="RM-SLR"), location=loc["RMS"], date=today - timedelta(days=5),
                                     qty_in=50, reference="test chemical")
        wo = self.client.post("/api/production/work-orders/", {
            "series": NumberSeries.objects.get(company=c, doc_type="WO").pk, "date": today.isoformat(), "wo_type": "JW",
            "party": Party.objects.get(company=c, code="C005").pk, "location": loc["ANO"].pk, "shift": shift.pk, "lot_no": "",
            "lines": [{"item": part.pk, "plan_qty": "500", "machine": machine.pk}]}, format="json")
        self.assertEqual(wo.status_code, 201, wo.data)
        self.assertEqual(self.client.post(f"/api/production/work-orders/{wo.data['id']}/approve/").status_code, 200)
        entry = self.client.post("/api/production/entries/", {
            "series": NumberSeries.objects.get(company=c, doc_type="PE").pk, "date": today.isoformat(), "shift": shift.pk, "from_location": loc["JWS"].pk,
            "lines": [{"wo_line": wo.data["lines"][0]["id"], "prod_qty": "200", "rej_qty": "0", "hours": "8",
                       "operator": Operator.objects.get(company=c, code="OP01").pk, "machine": machine.pk, "reasons": []}]}, format="json")
        self.assertEqual(entry.status_code, 201, entry.data)
        posted = self.client.post(f"/api/production/entries/{entry.data['id']}/post/")
        self.assertEqual(posted.status_code, 200, posted.data)
        line = ProductionLine.objects.get(entry_id=entry.data["id"])
        self.assertEqual(line.entry.status, ProductionEntry.Status.POSTED)

        before = self.home()["production"]
        self.assertEqual((D(before["today"]["made"]), D(before["today"]["rejected"])), (D("200"), D("0")))
        blister = Reason.objects.get(company=c, code="R02")
        Inspection.objects.create(company=c, production_line=line, date=today, rejected_qty=D("4"), dev_reject_qty=D("1"),
                                  accepted_qty=D("195"), reject_reason=blister, result=Inspection.Result.NG)
        Inspection.objects.create(company=c, production_line=line, date=today, rejected_qty=D("50"), result=Inspection.Result.NG, is_cancelled=True)
        after = self.home()["production"]
        self.assertEqual(D(after["today"]["rejected"]), D("5"))  # the cancelled inspection is not counted
        self.assertEqual(D(after["month"]["rejected"]), D(before["month"]["rejected"]) + 5)
        self.assertEqual(D(after["series"][-1]["rejected"]), D("5"))
        self.assertEqual(after["month"]["made"], before["month"]["made"])
        self.assertEqual(after["top_reason"], blister.name)

    def test_low_stock_shows_in_the_stock_section(self):
        item = Item.objects.filter(company=self.company, is_active=True, is_stocked=True).select_related("uom").first()
        item.reorder_level = D("99999999")
        item.save(update_fields=["reorder_level"])
        data = self.home()
        low = data["stock"]["low"]
        self.assertTrue(any(r["item"] == item.pk and r["uom_name"] == item.uom.name for r in low), low)
        row = next(r for r in data["attention"] if r["key"] == "stock_low")
        self.assertEqual((row["count"], row["info"]["name"]), (data["stock"]["low_count"], low[0]["name"]))
        # Running low is amber; a chemical that has run out is red.
        self.assertEqual(row["tone"], "error" if data["stock"]["out_count"] else "warning")
        self.assertEqual(row["info"]["out"], data["stock"]["out_count"])

    def test_quantities_name_their_unit_only_when_it_is_one_unit(self):
        """Pieces and kilograms added together are a bare number: the unit is sent only when every line shares it."""
        from apps.core.home import _unit
        from apps.inventory.models import StockMovement

        moved = StockMovement.objects.filter(company=self.company)
        units = set(moved.values_list("item__uom__gst_uqc", flat=True))
        self.assertTrue(units)
        one = next(iter(units))
        self.assertEqual(_unit((moved.filter(item__uom__gst_uqc=one), "item")), one)
        self.assertIsNone(_unit((moved.none(), "item")))
        if len(units) > 1:
            self.assertIsNone(_unit((moved, "item")))
            other = next(u for u in units if u != one)
            self.assertIsNone(_unit((moved.filter(item__uom__gst_uqc=one), "item"), (moved.filter(item__uom__gst_uqc=other), "item")))
        data = self.home()
        for section in ("jobwork", "despatch", "production"):
            self.assertIn("unit", data[section])

    def test_open_challans_are_recounted_when_a_receipt_changes(self):
        """The list of open challans is kept for two minutes, but dropped at once when a receipt is added or cancelled."""
        from apps.core.models import NumberSeries
        from apps.gate.models import JobWorkReceipt
        from apps.masters.models import Location

        c = self.company
        plate = Item.objects.get(company=c, code="JW-BPL-650")
        before = self.home()["jobwork"]["challans"]
        self.assertEqual(self.home()["jobwork"]["challans"], before)  # the second call reuses the kept list
        entry = self.client.post("/api/gate/entries/", {
            "series": NumberSeries.objects.get(company=c, doc_type="GE").pk, "entry_at": "2026-06-15T12:56:00+05:30", "entry_type": "JOB",
            "party": self.customer.pk, "challan_no": "HOME-1", "challan_date": "2026-06-14", "delivery_mode": "HAND",
            "lines": [{"item": plate.pk, "challan_qty": "100"}]}, format="json")
        self.assertEqual(entry.status_code, 201, entry.data)
        receipt = self.client.post("/api/gate/job-work-receipts/", {
            "series": NumberSeries.objects.get(company=c, doc_type="JR").pk, "date": "2026-06-15", "gate_entry": entry.data["id"],
            "lines": [{"gate_line": entry.data["lines"][0]["id"], "received_qty": "100", "rate": "120",
                       "location": Location.objects.get(company=c, code="JWS").pk}]}, format="json")
        self.assertEqual(receipt.status_code, 201, receipt.data)
        self.assertEqual(self.home()["jobwork"]["challans"], before)  # a receipt not yet approved is not a challan lying here
        self.assertEqual(self.client.post(f"/api/gate/job-work-receipts/{receipt.data['id']}/authorise/").status_code, 200)
        self.assertEqual(self.home()["jobwork"]["challans"], before + 1)
        JobWorkReceipt.objects.filter(pk=receipt.data["id"]).update(status=JobWorkReceipt.Status.CANCELLED)
        self.assertEqual(self.home()["jobwork"]["challans"], before)

    def test_query_budget(self):
        """One request for the whole screen must stay cheap: no query per row anywhere."""
        self.home()  # warm the permission cache and content types
        with CaptureQueriesContext(connection) as ctx:
            self.home()
        self.assertLess(len(ctx), 60, f"{len(ctx)} queries")


class HomeArithmeticTests(TestCase):
    def test_challan_picture(self):
        pic = _challan_picture([(1, "Alpha", 5), (1, "Alpha", 160), (2, "Beta", 200), (2, "Beta", 170), (3, "Gamma", 150), (4, "Delta", 180)], limit=180, warn=150)
        self.assertEqual((pic["challans"], pic["customers"], pic["over_limit"], pic["near_limit"], pic["customers_over"]), (6, 4, 1, 4, 1))
        self.assertEqual(pic["calm"], {"challans": 1, "newest_days": 5, "oldest_days": 5})
        self.assertEqual([(p["name"], p["days"], p["days_left"], p["challans"], p["over"]) for p in pic["flagged"]],
                         [("Beta", 200, -20, 2, 1), ("Delta", 180, 0, 1, 0), ("Alpha", 160, 20, 1, 0), ("Gamma", 150, 30, 1, 0)])
        self.assertEqual(pic["worst_over"], {"name": "Beta", "days": 200})
        self.assertEqual(pic["nearest"], {"name": "Delta", "days_left": 0})  # exactly on the limit is not yet over it

    def test_challan_picture_calm_plant(self):
        pic = _challan_picture([(1, "Alpha", 3), (2, "Beta", 40)], limit=180, warn=150)
        self.assertEqual((pic["over_limit"], pic["near_limit"], pic["flagged"], pic["worst_over"], pic["nearest"]), (0, 0, [], None, None))
        self.assertEqual(pic["calm"], {"challans": 2, "newest_days": 3, "oldest_days": 40})
        self.assertIsNone(_challan_picture([])["calm"])

    def test_challan_picture_names_only_a_few(self):
        pic = _challan_picture([(i, f"Customer {i}", 181 + i) for i in range(7)], limit=180, warn=150)
        self.assertEqual((len(pic["flagged"]), pic["flagged_more"], pic["customers_over"]), (4, 3, 7))
        self.assertEqual(pic["flagged"][0]["name"], "Customer 6")

    def test_schedule_due_by_today_uses_the_day_wise_quantities(self):
        lines = [(1, "Alpha", 10, {"2": "100", "5": "100", "20": "100", "25": "100"}), (2, "Beta", 11, {"3": "50", "9": "50", "28": "100"})]
        pos = _schedule_position(lines, {(1, 10): D("200"), (2, 11): D("20")}, day=10, days_in_month=30)
        self.assertEqual((pos["scheduled"], pos["despatched"], pos["achieved_pct"], pos["due_pct"], pos["daywise"]), ("600", "220", "36.7", "50.0", True))
        self.assertEqual(pos["behind"], {"party": 2, "name": "Beta"})  # Alpha has sent everything due so far

    def test_sending_one_customer_extra_does_not_cover_another(self):
        lines = [(1, "Alpha", 10, {"2": "500", "9": "500"}), (2, "Beta", 11, {"3": "1000", "12": "1000"})]
        pos = _schedule_position(lines, {(1, 10): D("3000")}, day=28, days_in_month=30)
        self.assertEqual((pos["scheduled"], pos["despatched"], pos["achieved_pct"]), ("3000", "1000", "33.3"))
        self.assertEqual(pos["behind"], {"party": 2, "name": "Beta"})
        # A part billed this month with nothing scheduled on its line adds nothing to the target.
        pos = _schedule_position([(1, "Alpha", 10, {"5": "1000"}), (1, "Alpha", 12, {})], {(1, 10): D("100"), (1, 12): D("5000")}, day=10, days_in_month=30)
        self.assertEqual((pos["scheduled"], pos["despatched"], pos["achieved_pct"]), ("1000", "100", "10.0"))

    def test_schedule_entered_as_one_lump_falls_back_to_days_gone_by(self):
        pos = _schedule_position([(1, "Alpha", 10, {"1": "900"})], {(1, 10): D("300")}, day=10, days_in_month=30)
        self.assertEqual((pos["daywise"], pos["due_pct"], pos["achieved_pct"]), (False, "33.3", "33.3"))
        self.assertIsNone(pos["behind"])
        empty = _schedule_position([], {}, day=10, days_in_month=30)
        self.assertEqual((empty["scheduled"], empty["achieved_pct"], empty["due_pct"], empty["behind"]), ("0", None, None, None))
