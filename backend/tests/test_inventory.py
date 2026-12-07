from datetime import date
from decimal import Decimal as D
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase
from rest_framework.test import APIClient

from apps.core.models import Company
from apps.inventory.models import StockMovement
from apps.masters.models import Item, Location


class StockSummaryTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))

    def test_summary_totals_and_balance(self):
        """Regression: summing qty_in under the same name broke the balance (FieldError, HTTP 500)."""
        c = self.company
        item = Item.objects.filter(company=c).first()
        loc = Location.objects.get(company=c, code="FGS")
        StockMovement.objects.filter(company=c, item=item, location=loc).delete()
        StockMovement.objects.create(company=c, item=item, location=loc, date=date(2026, 1, 1), qty_in=D("100"))
        StockMovement.objects.create(company=c, item=item, location=loc, date=date(2026, 1, 2), qty_out=D("30"))

        res = self.client.get("/api/inventory/stock-summary/", {"item": item.pk, "as_on": "2026-01-31"})
        self.assertEqual(res.status_code, 200, res.content)
        row = next(r for r in res.data if r["location"] == loc.pk)
        self.assertEqual(D(row["qty_in"]), D("100"))
        self.assertEqual(D(row["qty_out"]), D("30"))
        self.assertEqual(D(row["balance"]), D("70"))
