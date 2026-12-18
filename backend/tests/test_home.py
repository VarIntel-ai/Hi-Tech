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
from apps.core.home import PRIORITY, TONE_RANK, _challan_picture, _customer_stock
from apps.core.models import Company
from apps.masters.models import Item, Party

SECTIONS = {"sales", "money", "jobwork", "production", "stock", "customers", "finance"}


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
                              ("jobwork", "gate.view_jobworkreceipt"), ("customers", "sales.view_salesinvoice")):
            self.assertEqual(section in data, user.has_perm(perm), section)
        self.assertEqual("finance" in data, user.has_perm("accounts.view_accountvoucher") or user.has_perm("accounts.view_openitem"))
        if "finance" in data:
            self.assertEqual("received" in data["finance"], user.has_perm("accounts.view_accountvoucher"))
            self.assertEqual("due" in data["finance"], user.has_perm("accounts.view_openitem"))
        keys = {r["key"] for r in data["attention"]}
        # Rows built from a section never appear without it.
        self.assertEqual("jw_over_limit" in keys, "jobwork" in data)
        self.assertLessEqual(keys & {"stock_low"}, {"stock_low"} if "stock" in data else set())
        self.assertLessEqual(keys & {"payments_late"}, {"payments_late"} if "receivable" in data.get("money", {}) else set())

    def test_preview_as_a_role_matches_what_that_role_sees(self):
        from django.contrib.auth.models import Group

        user = get_user_model().objects.get(username="billing")
        role = Group.objects.get(name="Billing clerk")
        self.assertEqual(list(user.groups.values_list("name", flat=True)), ["Billing clerk"])
        own = APIClient()
        own.force_authenticate(user)
        own.credentials(HTTP_X_COMPANY=str(self.company.pk))
        theirs = own.get("/api/home/").data

        res = self.client.get(f"/api/home/?as_role={role.pk}")
        self.assertEqual(res.status_code, 200, res.data)
        ours = res.data
        self.assertEqual(ours["preview"]["role"], {"id": role.pk, "name": "Billing clerk"})
        self.assertIn("sales.add_salesinvoice", ours["preview"]["permissions"])
        self.assertEqual(set(ours) - {"preview", "generated_at"}, set(theirs) - {"generated_at"})
        self.assertEqual([r["key"] for r in ours["attention"]], [r["key"] for r in theirs["attention"]])
        self.assertNotIn("preview", theirs)

    def test_billing_desk_is_for_those_who_make_bills(self):
        from apps.sales.models import DocStatus, SalesInvoice

        user = get_user_model().objects.get(username="billing")
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        desk = client.get("/api/home/").data["billing"]
        self.assertEqual(len(desk["daily"]), 14)
        self.assertEqual(desk["drafts"]["count"], SalesInvoice.objects.filter(company=self.company, status=DocStatus.DRAFT).count())
        posted = SalesInvoice.objects.filter(company=self.company, status=DocStatus.POSTED)
        self.assertEqual(desk["month"]["count"], posted.filter(date__gte=timezone.localdate().replace(day=1), date__lte=timezone.localdate()).count())
        self.assertLessEqual(len(desk["recent"]), 6)
        for key in ("failed", "waiting", "late", "done_today"):
            self.assertIn(key, desk["einvoice"])
        self.assertIn("ewb_missing", desk)
        # Someone who may not make bills never receives the desk.
        nobody = get_user_model().objects.create_user("viewer", password="x")
        from apps.core.models import CompanyMembership
        CompanyMembership.objects.create(user=nobody, company=self.company, is_default=True)
        other = APIClient()
        other.force_authenticate(nobody)
        other.credentials(HTTP_X_COMPANY=str(self.company.pk))
        self.assertNotIn("billing", other.get("/api/home/").data)

    def test_preview_as_a_role_is_only_for_those_who_see_roles(self):
        from django.contrib.auth.models import Group

        role = Group.objects.get(name="Billing clerk")
        user = get_user_model().objects.get(username="billing")
        self.assertFalse(user.has_perm("auth.view_user"))
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        self.assertEqual(client.get(f"/api/home/?as_role={role.pk}").status_code, 403)
        self.assertEqual(self.client.get("/api/home/?as_role=999999").status_code, 404)
        self.assertEqual(self.client.get("/api/home/?as_role=abc").status_code, 404)
        self.assertEqual(self.client.get("/api/home/?as_role=" + "9" * 30).status_code, 404)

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

    def test_finance_card_month(self):
        today = timezone.localdate()
        before = self.home()["finance"]
        OpenItem.objects.create(company=self.company, side=OpenItem.Side.RECEIVABLE, party=self.customer, doc_type="SI", doc_number="T-DUE",
                                doc_date=today - timedelta(days=20), due_date=today, amount=D("900.00"), settled=D("100.00"))
        data = self.home()
        f = data["finance"]
        # A bill due today, part paid: what is left of it is still due this month, and it is not late.
        self.assertEqual(D(f["due"]["from_customers"]["total"]), D(before["due"]["from_customers"]["total"]) + D("800.00"))
        self.assertEqual(f["due"]["from_customers"]["bills"], before["due"]["from_customers"]["bills"] + 1)
        self.assertEqual(f["due"]["late"]["total"], data["money"]["receivable"]["overdue"])
        self.assertEqual(f["due"]["next"][0]["date"], today.isoformat())  # soonest first, and nothing earlier than today
        self.assertTrue(all(r["date"] >= today.isoformat() for r in f["due"]["next"]))
        # Customers who paid this month: biggest first.
        paid = [D(c["amount"]) for c in f["received"]["customers"]]
        self.assertEqual(paid, sorted(paid, reverse=True))
        self.assertTrue(all(p > 0 for p in paid))
        self.assertTrue(all(r["date"] >= today.isoformat() for r in f["cheques"]["rows"]))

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
        # The late customer's own payment on account, made today (so "due" today), pays their late bill at once.
        OpenItem.objects.create(company=self.company, side=OpenItem.Side.RECEIVABLE, doc_date=today, party=self.customer, doc_type="RV",
                                doc_number="T-PAID", due_date=today, amount=D("-40000.00"))
        paid = self.home()["money"]["receivable"]
        self.assertEqual(D(paid["overdue"]), D(after["overdue"]) - D("40000.00"))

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
        StockMovement.objects.create(company=c, item=part, location=loc["JWS"], date=today - timedelta(days=5), qty_in=1000, reference="test receipt",
                                     owner=Party.objects.get(company=c, code="C005"))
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
        # In rupees, each part at the rate its customer is billed at (the rate list, or else the part's sale rate).
        from apps.masters.models import PartyItem

        listed = PartyItem.current(line.wo_line.work_order.party, part, today)
        rate = listed.rate * (100 - listed.discount_pct) / 100 if listed else part.sale_rate
        self.assertEqual(D(after["month"]["rejected_value"]) - D(before["month"]["rejected_value"]), (5 * rate).quantize(D("0.01")))
        self.assertGreaterEqual(D(after["month"]["made_value"]), (200 * rate).quantize(D("0.01")))

    def test_low_stock_shows_in_the_stock_section(self):
        item = Item.objects.filter(company=self.company, is_active=True, is_stocked=True).select_related("uom").first()
        item.reorder_level = D("99999999")
        item.save(update_fields=["reorder_level"])
        data = self.home()
        low = data["stock"]["low"]
        self.assertTrue(any(r["item"] == item.pk and r["uom_name"] == item.uom.name for r in low), low)
        row = next(r for r in data["attention"] if r["key"] == "stock_low")
        self.assertEqual((row["count"], row["info"]["name"]), (data["stock"]["low_count"], low[0]["name"]))
        # Running low is amber; an item that has run out, or is below 40% of its minimum, is red.
        self.assertEqual(row["tone"], "error" if data["stock"]["critical_count"] else "warning")
        self.assertEqual((row["info"]["out"], row["info"]["critical"]), (data["stock"]["out_count"], data["stock"]["critical_count"]))
        self.assertGreaterEqual(data["stock"]["critical_count"], 1)  # a minimum this high leaves well under 40% of it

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
        for section in ("jobwork", "production"):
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
            "lines": [{"gate_line": entry.data["lines"][0]["id"], "received_qty": "99", "rate": "120",
                       "location": Location.objects.get(company=c, code="JWS").pk}]}, format="json")
        self.assertEqual(receipt.status_code, 201, receipt.data)
        self.assertEqual(receipt.data["status"], "D")  # one short, so it waits for authorisation
        self.assertEqual(self.home()["jobwork"]["challans"], before)  # a receipt not yet approved is not a challan lying here
        self.assertEqual(self.client.post(f"/api/gate/job-work-receipts/{receipt.data['id']}/authorise/").status_code, 200)
        self.assertEqual(self.home()["jobwork"]["challans"], before + 1)
        JobWorkReceipt.objects.filter(pk=receipt.data["id"]).update(status=JobWorkReceipt.Status.CANCELLED)
        self.assertEqual(self.home()["jobwork"]["challans"], before)

    def bill(self, day, total, number, party=None):
        """A posted bill made directly (no lines): enough for the figures that only add bill totals."""
        from apps.core.models import FinancialYear, NumberSeries
        from apps.masters.models import Location
        from apps.sales.models import DocStatus, SalesInvoice

        c = self.company
        return SalesInvoice.objects.create(
            company=c, financial_year=FinancialYear.objects.filter(company=c).first(), series=NumberSeries.objects.get(company=c, doc_type="SI", code="GST"),
            number=number, date=day, party=party or self.customer, location=Location.objects.filter(company=c).first(), status=DocStatus.POSTED, grand_total=D(total))

    def test_sales_target_is_the_three_month_average_plus_year_on_year_growth(self):
        from apps.sales.models import SalesInvoice

        SalesInvoice.objects.filter(company=self.company).delete()
        today = timezone.localdate()
        self.assertIsNone(self.home()["sales"]["target"])  # nothing to work a target out from
        first = today.replace(day=1)
        m1 = (first - timedelta(days=1)).replace(day=1)
        m2 = (m1 - timedelta(days=1)).replace(day=1)
        m3 = (m2 - timedelta(days=1)).replace(day=1)
        self.bill(m3 + timedelta(days=12), "60", "T-1")  # the company's first bill, late in its month
        self.bill(m2 + timedelta(days=3), "300", "T-2")
        self.bill(m1 + timedelta(days=3), "600", "T-3")
        target = self.home()["sales"]["target"]
        # The month of the first bill is left out (it started late in it), and there is no last year: (600 + 300) / 2
        self.assertEqual((target["value"], target["average"], target["growth_pct"]), ("450", "450", None))
        self.assertEqual((target["day"], target["months"][0]["month"]), (today.day, m1.isoformat()))
        self.bill(m3 + timedelta(days=2), "0", "T-4")  # now the company has billed from the start of that month
        self.assertEqual(self.home()["sales"]["target"]["value"], "320")  # (600 + 300 + 60) / 3

        # A year earlier the same three months sold 800 in all; now 960, so 20% growth: 320 x 1.2
        y3 = m3.replace(year=m3.year - 1)
        self.bill(y3 + timedelta(days=1), "200", "T-5")
        self.bill(m2.replace(year=m2.year - 1) + timedelta(days=1), "300", "T-6")
        self.bill(m1.replace(year=m1.year - 1) + timedelta(days=1), "300", "T-7")
        target = self.home()["sales"]["target"]
        self.assertEqual((target["value"], target["average"], target["growth_pct"]), ("384", "320", "20.0"))
        self.assertEqual([m["last_year"] for m in target["months"]], ["300.00", "300.00", "200.00"])

        # A thin year earlier (900% growth) is held at +100%: 320 x 2
        SalesInvoice.objects.filter(number__in=["T-5", "T-6", "T-7"]).update(grand_total=D("32"))
        self.assertEqual(self.home()["sales"]["target"]["value"], "640")

    def test_customer_stock_adds_value_and_lists_customers(self):
        data = self.home()["jobwork"]
        self.assertEqual(set(data["stock"]), {"qty", "value", "items", "unit"})
        self.assertLessEqual(sum(D(c["value"]) for c in data["by_customer"]), D(data["stock"]["value"]))
        if data["challans"]:
            self.assertEqual(sum(c["challans"] for c in data["by_customer"]) <= data["challans"], True)

    def test_customers_not_ordering(self):
        from apps.gate.models import JobWorkReceipt
        from apps.sales.models import CustomerOrder, SalesInvoice

        today = timezone.localdate()
        quiet_day = today - timedelta(days=120)
        before = self.home()["customers"]
        # The customer's last order of any kind was 120 days ago.
        for model in (JobWorkReceipt, CustomerOrder, SalesInvoice):
            model.objects.filter(company=self.company, party=self.customer).update(date=quiet_day)
        SalesInvoice.objects.filter(company=self.company, party=self.customer).update(job_work=False)
        self.bill(quiet_day, "5000", "T-Q1")
        data = self.home()["customers"]
        self.assertEqual(data["quiet_days"], 90)
        row = next(r for r in data["rows"] if r["party"] == self.customer.pk)
        self.assertEqual((row["days"], row["last"], row["name"]), (120, quiet_day.isoformat(), self.customer.name))
        self.assertGreaterEqual(D(row["billed"]), D("5000"))
        self.assertGreaterEqual(data["active"], 1)
        # A job work bill only follows parts sent earlier: it does not make them an active customer again.
        SalesInvoice.objects.filter(pk=self.bill(today, "100", "T-Q2").pk).update(job_work=True)
        self.assertTrue(any(r["party"] == self.customer.pk for r in self.home()["customers"]["rows"]))
        # A bill for goods sold to them does.
        self.bill(today, "100", "T-Q3")
        self.assertFalse(any(r["party"] == self.customer.pk for r in self.home()["customers"]["rows"]))

    def test_order_stock_sends_an_email_to_the_supplier(self):
        from django.core import mail

        from apps.core.models import AuditLog

        item = Item.objects.filter(company=self.company, is_active=True, is_stocked=True).first()
        item.reorder_level = D("99999999")
        item.save(update_fields=["reorder_level"])
        supplier = Party.objects.filter(company=self.company, party_type__in=[Party.PartyType.SUPPLIER, Party.PartyType.BOTH]).first()
        supplier.email = ""
        supplier.save(update_fields=["email"])
        url = "/api/home/order-stock/"
        res = self.client.post(url, {"item": item.pk, "supplier": supplier.pk, "qty": "25"}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("supplier", res.data)
        self.assertEqual(self.client.post(url, {"item": item.pk, "supplier": supplier.pk, "qty": "0"}, format="json").status_code, 400)
        supplier.email = "orders@supplier.example.com"
        supplier.save(update_fields=["email"])
        res = self.client.post(url, {"item": item.pk, "supplier": supplier.pk, "qty": "25", "note": "By Friday"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(len(mail.outbox), 1)
        sent = mail.outbox[0]
        self.assertEqual(sent.to, ["orders@supplier.example.com"])
        self.assertIn(item.name, sent.body)
        self.assertIn("25", sent.body)
        self.assertIn("By Friday", sent.body)
        self.assertTrue(AuditLog.objects.filter(company=self.company, model="masters.Item", object_id=str(item.pk), changes__kind="stock_order").exists())
        row = next(r for r in self.home()["stock"]["low"] if r["item"] == item.pk) if any(r["item"] == item.pk for r in self.home()["stock"]["low"]) else None
        if row is not None:
            self.assertEqual((row["ordered"]["qty"], row["ordered"]["to"]), ("25", supplier.name))
        # The same order again a moment later is a double click: refused, nothing more is sent.
        again = self.client.post(url, {"item": item.pk, "supplier": supplier.pk, "qty": "25"}, format="json")
        self.assertEqual(again.status_code, 409, again.data)
        self.assertEqual(len(mail.outbox), 1)
        # Ids that are not numbers are a plain "choose" error, not a crash.
        bad = self.client.post(url, {"item": "abc", "supplier": [1], "qty": "5"}, format="json")
        self.assertEqual(bad.status_code, 400)
        self.assertEqual(set(bad.data), {"item", "supplier"})
        # A blocked supplier may not be ordered from, here or on a purchase order.
        supplier.approval_status = Party.Approval.BLOCKED
        supplier.save(update_fields=["approval_status"])
        blocked = self.client.post(url, {"item": item.pk, "supplier": supplier.pk, "qty": "5"}, format="json")
        self.assertEqual(blocked.status_code, 400)
        self.assertIn("blocked", blocked.data["supplier"])
        supplier.approval_status = Party.Approval.APPROVED
        supplier.save(update_fields=["approval_status"])
        # Once the stock arrives, the item no longer shows as ordered.
        from apps.inventory.models import StockMovement

        where = StockMovement.objects.filter(company=self.company, item=item).values_list("location", flat=True).first()
        if row is not None and where:
            StockMovement.objects.create(company=self.company, item=item, location_id=where, date=timezone.localdate(), qty_in=1,
                                         reference="Opening stock", source_model="opening")
            row = next(r for r in self.home()["stock"]["low"] if r["item"] == item.pk)
            self.assertIsNone(row["ordered"])
        # Someone who may only draft purchase orders cannot send a firm order: that needs the right to approve them.
        from django.contrib.auth.models import Permission

        from apps.core.models import CompanyMembership

        drafter = get_user_model().objects.create_user("drafter-home", password="x-Very-long-1")
        drafter.user_permissions.add(Permission.objects.get(codename="add_purchaseorder", content_type__app_label="purchase"))
        CompanyMembership.objects.create(user=drafter, company=self.company, is_default=True)
        other = APIClient()
        other.force_authenticate(drafter)
        other.credentials(HTTP_X_COMPANY=str(self.company.pk))
        self.assertEqual(other.post(url, {"item": item.pk, "supplier": supplier.pk, "qty": "25"}, format="json").status_code, 403)
        self.assertEqual(len(mail.outbox), 1)

    def test_bill_without_an_e_invoice_after_an_hour_is_urgent(self):
        from apps.gst.models import EInvoice

        invoice = self.bill(timezone.localdate(), "1000", "T-E1")
        einv = EInvoice.objects.create(company=self.company, invoice=invoice)
        row = lambda: next((r for r in self.home()["attention"] if r["key"] == "einvoice_late"), None)
        self.assertEqual(row()["count"], 0)  # just made: the worker is on it
        EInvoice.objects.filter(pk=einv.pk).update(created_at=timezone.now() - timedelta(minutes=61))
        self.assertEqual((row()["count"], row()["tone"]), (1, "error"))
        self.assertNotIn("ewb_missing", {r["key"] for r in self.home()["attention"]})

    def test_warning_emails_go_once_per_step(self):
        from django.core import mail

        from apps.core.alerts import einvoice_alerts, stock_alerts
        from apps.core.home import watched_items
        from apps.gst.models import EInvoice

        c = self.company
        self.assertTrue(c.email)  # warnings go to the company's own address
        Item.objects.filter(company=c).update(reorder_level=0)
        item = Item.objects.filter(company=c, is_active=True, is_stocked=True).first()
        item.reorder_level = D("1")
        item.save(update_fields=["reorder_level"])
        _, balances = watched_items(c)
        balance = balances.get(item.pk, D(0))
        if balance <= 0:
            self.skipTest("the seed has no stock of the item")
        item.reorder_level = balance * 100 / 15  # 15% of the minimum left
        item.save(update_fields=["reorder_level"])
        self.assertEqual(stock_alerts(c), 1)
        self.assertIn("(15% of the minimum", mail.outbox[-1].body)  # the real share, not the step
        self.assertEqual(stock_alerts(c), 0)  # told already
        item.reorder_level = balance * 100 / 8  # now 8% left: still the same step (30%), so no second email
        item.save(update_fields=["reorder_level"])
        self.assertEqual(stock_alerts(c), 0)

        from apps.inventory.models import StockMovement

        where = StockMovement.objects.filter(company=c, item=item).values_list("location", flat=True).first()
        tiny = dict(company=c, item=item, location_id=where, qty_in=D("0.001"))
        # Stock coming in that is not a delivery (a cancelled issue put back), even dated in the future: no new email.
        StockMovement.objects.create(**tiny, date=timezone.localdate() + timedelta(days=10), reference="Cancelled issue", source_model="inventory.StockIssue")
        self.assertEqual(stock_alerts(c), 0)
        # A delivery entered after the warning, even one dated earlier, starts the steps again: one email, not one every round.
        StockMovement.objects.create(**tiny, date=timezone.localdate() - timedelta(days=3), reference="Opening stock", source_model="opening")
        self.assertEqual(stock_alerts(c), 1)
        self.assertEqual(stock_alerts(c), 0)

        invoice = self.bill(timezone.localdate(), "1000", "T-E2")
        einv = EInvoice.objects.create(company=c, invoice=invoice, error="Portal timed out")
        self.assertEqual(einvoice_alerts(c), 0)  # not an hour yet
        EInvoice.objects.filter(pk=einv.pk).update(created_at=timezone.now() - timedelta(hours=2))
        self.assertEqual(einvoice_alerts(c), 1)
        self.assertIn("T-E2", mail.outbox[-1].body)
        self.assertIn("Portal timed out", mail.outbox[-1].body)
        self.assertEqual(einvoice_alerts(c), 0)

    def test_a_load_with_a_receipt_is_not_waiting_at_the_gate(self):
        from apps.core.models import FinancialYear, NumberSeries
        from apps.gate.models import GateEntry, JobWorkReceipt

        c, now = self.company, timezone.now()
        count = lambda: next(r for r in self.home()["attention"] if r["key"] == "gate_open")["count"]
        listed = lambda: {e["id"] for e in self.client.get("/api/gate/entries/?waiting=true&page_size=500").data["results"]}
        before = count()
        self.assertEqual(len(listed()), before)  # the row and the list it opens agree
        fy = FinancialYear.for_date(c, timezone.localdate())
        series = NumberSeries.objects.get(company=c, doc_type="GE")
        ge = GateEntry.objects.create(company=c, financial_year=fy, series=series, number="GE-H1", entry_at=now, party=self.customer)
        GateEntry.objects.create(company=c, financial_year=fy, series=series, number="GE-H2", entry_at=now, party=self.customer,
                                 entry_type=GateEntry.EntryType.RETURNABLE)  # not a load stores receive
        self.assertEqual(count(), before + 1)
        self.assertIn(ge.pk, listed())
        # Stores made the receipt (still a draft, waiting for approval on its own row): the load is no longer at the gate.
        JobWorkReceipt.objects.create(company=c, financial_year=fy, series=NumberSeries.objects.get(company=c, doc_type="JR"), number="JR-H1",
                                      date=timezone.localdate(), gate_entry=ge, party=self.customer)
        self.assertEqual(count(), before)
        self.assertNotIn(ge.pk, listed())
        row = next(r for r in self.home()["attention"] if r["key"] == "gate_open")
        self.assertEqual(row["to"], "/gate/entries?waiting=true")

    def test_e_way_bill_ending_today_opens_the_list_that_has_it(self):
        from apps.gst.models import EInvoice

        now = timezone.now()
        invoice = self.bill(timezone.localdate(), "1000", "T-W1")
        EInvoice.objects.create(company=self.company, invoice=invoice, status=EInvoice.Status.GENERATED, ewb_no="181000000001",
                                ewb_date=now - timedelta(days=3), ewb_valid_until=now)
        row = next(r for r in self.home()["attention"] if r["key"] == "ewb_expiring")
        own = self.client.get("/api/gst/eway-bills/?ends_today=1").data["count"]
        self.assertEqual(row["count"], own + 1)
        if not own:
            self.assertEqual(row["to"], "/gst/einvoices?ends_today=1")
        listed = self.client.get("/api/gst/einvoices/?ends_today=1").data["results"]
        self.assertEqual([r["document_number"] for r in listed], ["T-W1"])

    def test_query_budget(self):
        """One request for the whole screen must stay cheap: no query per row anywhere."""
        self.home()  # warm the permission cache and content types
        with CaptureQueriesContext(connection) as ctx:
            self.home()
        # 60 + 4: every request tells the database which organisation it is for (set_config, apps/core/routing.py)
        # and holds its organisation's move lock (take, read where it lives, release: apps/core/fence.py).
        self.assertLess(len(ctx), 64 + 1, f"{len(ctx)} queries")


class HomeArithmeticTests(TestCase):
    def test_customer_stock(self):
        rows = [
            {"party": 1, "name": "Alpha", "age": 381, "qty": D("400"), "value": D("1000"), "items": {10}, "units": {"NOS"}},
            {"party": 1, "name": "Alpha", "age": 20, "qty": D("100"), "value": D("250"), "items": {10, 11}, "units": {"NOS"}},
            {"party": 2, "name": "Beta", "age": 310, "qty": D("50"), "value": D("5000"), "items": {12}, "units": {"NOS"}},
        ]
        out = _customer_stock(rows, limit=365, warn=300)
        self.assertEqual(out["stock"], {"qty": "550", "value": "6250.00", "items": 3, "unit": "NOS"})
        self.assertEqual([(c["name"], c["challans"], c["qty"], c["value"], c["days"], c["over"], c["near"]) for c in out["by_customer"]],
                         [("Beta", 1, "50", "5000.00", 310, 0, 1), ("Alpha", 2, "500", "1250.00", 381, 1, 0)])
        self.assertEqual(out["by_customer"][1]["days_left"], -16)
        rows[2]["units"] = {"KGS"}
        self.assertIsNone(_customer_stock(rows)["stock"]["unit"])  # pieces and kilograms do not add up to one unit
        self.assertEqual(_customer_stock([])["stock"], {"qty": "0", "value": "0.00", "items": 0, "unit": None})

    def test_stock_steps(self):
        from apps.core.alerts import stock_step

        self.assertEqual([stock_step(D(b), D("100")) for b in ("50", "31", "30", "15", "3", "0", "-2")], [None, None, 30, 30, 30, 0, 0])
        self.assertIsNone(stock_step(D("5"), D("0")))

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



class ManagementFeedTests(TestCase):
    """GET /api/home/management/: the monthly sales trend, top customers and the age of what customers owe."""

    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")
        cls.customer = Party.objects.get(company=cls.company, code="C001")

    def client_for(self, user):
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        return client

    def test_admin_gets_every_part(self):
        res = self.client_for(self.admin).get("/api/home/management/")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(len(res.data["months"]), 12)
        self.assertEqual(res.data["months"][-1]["month"], timezone.localdate().replace(day=1).isoformat())
        self.assertEqual(set(res.data["ageing"]), {"not_due", "0_30", "31_60", "61_90", "91_plus"})
        self.assertIn("rows", res.data["top_customers"])
        for key in ("month", "year"):
            p = res.data["profit"][key]
            self.assertEqual(D(p["income"]) - D(p["expense"]), D(p["net"]))

    def test_ageing_puts_each_bill_in_its_bucket(self):
        today = timezone.localdate()
        for days_late, amount in ((-5, "100"), (10, "200"), (45, "300"), (75, "400"), (200, "500")):
            OpenItem.objects.create(company=self.company, side=OpenItem.Side.RECEIVABLE, party=self.customer, doc_type="SI",
                                    doc_number=f"T{days_late}", doc_date=today - timedelta(days=days_late + 30),
                                    due_date=today - timedelta(days=days_late), amount=D(amount))
        ageing = self.client_for(self.admin).get("/api/home/management/").data["ageing"]
        self.assertEqual(D(ageing["not_due"]), D("100"))
        self.assertEqual(D(ageing["0_30"]), D("200"))
        self.assertEqual(D(ageing["31_60"]), D("300"))
        self.assertEqual(D(ageing["61_90"]), D("400"))
        self.assertEqual(D(ageing["91_plus"]), D("500"))

    def test_parts_follow_permissions(self):
        from apps.core.models import CompanyMembership

        from django.contrib.auth.models import Permission

        user = get_user_model().objects.create_user("nobody", password="x")
        CompanyMembership.objects.create(user=user, company=self.company, is_default=True)
        res = self.client_for(user).get("/api/home/management/")
        self.assertEqual(res.status_code, 403, res.data)  # the dashboard is its own right
        user.user_permissions.add(Permission.objects.get(codename="view_management_dashboard"))
        user = get_user_model().objects.get(pk=user.pk)  # drop the cached permissions
        res = self.client_for(user).get("/api/home/management/")
        self.assertEqual(res.status_code, 200, res.data)  # the dashboard but no other rights: the call works, with no figures
        data = res.data
        self.assertNotIn("months", data)
        self.assertNotIn("top_customers", data)
        self.assertNotIn("ageing", data)
        self.assertNotIn("profit", data)


class ManagementDashboardRight(TestCase):
    """Every screen of the ERP is not enough: the management dashboard needs core.view_management_dashboard."""

    def test_all_screens_but_no_dashboard(self):
        from django.contrib.auth.models import Group, Permission

        from apps.core.models import Company, CompanyMembership

        call_command("seed_demo", stdout=StringIO())
        company = Company.objects.get(code="HT1")
        role = Group.objects.create(name="Everything but the dashboard")
        role.permissions.set(Permission.objects.exclude(codename="view_management_dashboard"))
        user = get_user_model().objects.create_user("worker", password="x")
        user.groups.add(role)
        CompanyMembership.objects.create(user=user, company=company, is_default=True)
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_COMPANY=str(company.pk))
        self.assertEqual(client.get("/api/home/management/").status_code, 403)
        self.assertEqual(client.get("/api/home/management/job-work/").status_code, 403)
        self.assertEqual(client.get("/api/sales/invoices/").status_code, 200)  # the screens themselves still open

    def test_accounts_manager_keeps_dashboard(self):
        call_command("seed_demo", stdout=StringIO())
        from django.contrib.auth.models import Group

        role = Group.objects.get(name="Accounts manager")
        self.assertTrue(role.permissions.filter(codename="view_management_dashboard").exists())

    def test_wildcard_roles_do_not_pick_up_the_dashboard(self):
        call_command("seed_demo", stdout=StringIO())
        from django.contrib.auth.models import Group

        holders = set(Group.objects.filter(permissions__codename="view_management_dashboard").values_list("name", flat=True))
        self.assertEqual(holders, {"Accounts manager"})  # "view core.*" (Administrator, Master data) does not include it


class DashboardPermissionCarryOver(TestCase):
    """Migration core 0034: who keeps the dashboard on the day the new permission ships."""

    def _perm(self, label):
        from django.contrib.auth.models import Permission

        app, codename = label.split(".")
        return Permission.objects.get(content_type__app_label=app, codename=codename)

    def _run(self):
        import importlib

        from django.apps import apps as django_apps

        migration = importlib.import_module("apps.core.migrations.0034_management_dashboard_permission")
        migration.grant(django_apps, None)

    def _setup(self):
        from django.contrib.auth.models import Group, Permission

        Permission.objects.filter(codename="view_management_dashboard").delete()  # as before the migration
        old = [self._perm(p) for p in ("sales.view_salesinvoice", "accounts.view_voucher", "production.view_workorder")]
        whole = Group.objects.create(name="Has all three")
        whole.permissions.set(old)
        sales, rest = Group.objects.create(name="Sales part"), Group.objects.create(name="Rest part")
        sales.permissions.set(old[:1])
        rest.permissions.set(old[1:])
        users = get_user_model().objects
        split = users.create_user("split", password="x")
        split.groups.set([sales, rest])
        partial = users.create_user("partial", password="x")
        partial.groups.set([sales])
        return whole, sales, rest, split, partial

    def test_carries_over_by_role_and_by_combined_roles(self):
        whole, sales, rest, split, partial = self._setup()
        self._run()
        perm = self._perm("core.view_management_dashboard")
        self.assertTrue(whole.permissions.filter(pk=perm.pk).exists())
        self.assertFalse(sales.permissions.filter(pk=perm.pk).exists())
        self.assertFalse(rest.permissions.filter(pk=perm.pk).exists())
        users = get_user_model().objects
        self.assertTrue(users.get(pk=split.pk).has_perm("core.view_management_dashboard"))  # all three only across roles
        self.assertFalse(users.get(pk=partial.pk).has_perm("core.view_management_dashboard"))

    def test_permission_made_by_hand_first_is_left_alone(self):
        from django.contrib.auth.models import Group, Permission
        from django.contrib.contenttypes.models import ContentType

        whole, _sales, _rest, split, _partial = self._setup()
        perm = Permission.objects.create(content_type=ContentType.objects.get(app_label="core", model="company"),
                                         codename="view_management_dashboard", name="Can see the management dashboard")
        full = Group.objects.create(name="Full access")
        full.permissions.set(Permission.objects.exclude(pk=perm.pk))
        self._run()
        self.assertFalse(full.permissions.filter(pk=perm.pk).exists())  # the deliberate exclusion stands
        self.assertFalse(whole.permissions.filter(pk=perm.pk).exists())
        self.assertFalse(get_user_model().objects.get(pk=split.pk).has_perm("core.view_management_dashboard"))
        self.assertEqual(Permission.objects.filter(codename="view_management_dashboard").count(), 1)
