"""Reports and registers read every unit ticked in the header (X-Companies); books of account stay in one unit."""

from datetime import date
from decimal import Decimal
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase
from rest_framework.test import APIClient

from apps.accounts.models import LedgerAccount
from apps.core.models import AuditLog, Company, CompanyMembership
from apps.inventory.models import StockMovement
from apps.masters.models import Item, Location


class UnitsReportTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.ht1 = Company.objects.get(code="HT1")
        cls.ht2 = Company.objects.get(code="HT2")
        cls.admin = get_user_model().objects.get(username="admin")
        cls.clerk = get_user_model().objects.get(username="billing")
        CompanyMembership.objects.filter(user=cls.clerk).exclude(company=cls.ht1).delete()
        CompanyMembership.objects.get_or_create(user=cls.clerk, company=cls.ht1)
        cls.items = {}
        for unit in (cls.ht1, cls.ht2):
            item = Item.objects.filter(company=unit, is_stocked=True).order_by("id").first()
            location = Location.objects.filter(company=unit).order_by("id").first()
            StockMovement.objects.create(company=unit, item=item, location=location, date=date(2026, 1, 1),
                                         qty_in=Decimal("7"), reference="test", source_model="opening")
            cls.items[unit.code] = item

    def client_for(self, user, *units):
        client = APIClient()
        client.force_authenticate(user)
        headers = {"HTTP_X_COMPANY": str(self.ht1.pk)}
        if units:
            headers["HTTP_X_COMPANIES"] = ",".join(str(u.pk) for u in units)
        client.credentials(**headers)
        return client

    def test_stock_summary_adds_up_every_ticked_unit_and_labels_each_row(self):
        res = self.client_for(self.admin, self.ht1, self.ht2).get("/api/inventory/stock-summary/")
        self.assertEqual(res.status_code, 200)
        units = {r["_unit_code"] for r in res.data}
        self.assertEqual(units, {"HT1", "HT2"})
        for code, item in self.items.items():
            self.assertTrue(any(r["item"] == item.pk and r["_unit_code"] == code for r in res.data))

    def test_one_unit_reads_only_that_unit_without_labels(self):
        res = self.client_for(self.admin).get("/api/inventory/stock-summary/")
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.data)
        self.assertNotIn(self.items["HT2"].pk, {r["item"] for r in res.data})
        self.assertNotIn("_unit_code", res.data[0])

    def test_audit_log_lists_every_ticked_unit(self):
        for unit in (self.ht1, self.ht2):
            AuditLog.objects.create(company=unit, user=self.admin, action=AuditLog.Action.UPDATE, model="test", object_repr=unit.code)
        res = self.client_for(self.admin, self.ht1, self.ht2).get("/api/audit-logs/", {"model": "test"})
        self.assertEqual(res.status_code, 200)
        rows = res.data["results"] if isinstance(res.data, dict) else res.data
        self.assertEqual({r["_unit_code"] for r in rows}, {"HT1", "HT2"})

    def test_a_unit_the_user_does_not_belong_to_is_refused(self):
        res = self.client_for(self.clerk, self.ht1, self.ht2).get("/api/sales/sales-register/")
        self.assertEqual(res.status_code, 403)
        self.assertEqual(self.client_for(self.clerk).get("/api/sales/sales-register/").status_code, 200)

    def test_trial_balance_stays_in_the_working_unit(self):
        mine = LedgerAccount.objects.filter(company=self.ht1).order_by("id").first()
        theirs = LedgerAccount.objects.filter(company=self.ht2).order_by("id").first()
        LedgerAccount.objects.filter(pk__in=[mine.pk, theirs.pk]).update(opening_balance=Decimal("100"))
        res = self.client_for(self.admin, self.ht1, self.ht2).get("/api/accounts/reports/trial-balance/")
        self.assertEqual(res.status_code, 200)
        accounts = {r["account"] for r in res.data["rows"]}
        self.assertIn(mine.pk, accounts)
        self.assertNotIn(theirs.pk, accounts)
        self.assertFalse(LedgerAccount.objects.filter(pk__in=accounts).exclude(company=self.ht1).exists())

    def test_every_changed_report_answers_for_several_units(self):
        client = self.client_for(self.admin, self.ht1, self.ht2)
        item = self.items["HT2"].pk
        for url in (
            "/api/production/reports/register/", "/api/production/reports/plan-vs-actual/",
            "/api/production/reports/rejection-analysis/", "/api/production/inspections/", "/api/production/inspections/pending/",
            "/api/purchase/pending-mrn/", "/api/purchase/indents/pending-lines/", "/api/purchase/incoming-inspections/",
            "/api/purchase/incoming-inspections/pending/", "/api/despatch/expired/", "/api/despatch/planning/",
            "/api/despatch/schedule-performance/", "/api/inventory/daily-stock-register/", f"/api/inventory/stock-ledger/?item={item}",
            "/api/gate/pending-challans/", "/api/gate/job-work-register/", "/api/gate/job-work-stock-register/",
            "/api/sales/sales-register/", "/api/sales/dashboard/", "/api/accounts/vouchers/", "/api/accounts/outstanding/",
            "/api/accounts/outstanding/ageing/", "/api/accounts/adjustments/", "/api/gst/einvoices/",
            "/api/gst/einvoices/?ends_today=1", "/api/gst/eway-bills/?ends_today=1",
        ):
            with self.subTest(url=url):
                self.assertEqual(client.get(url).status_code, 200, url)
