"""Column filters and heading sort on the master lists (MasterScreen): items, financial years (a list sent whole),
ledgers."""
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase
from rest_framework.test import APIClient

from apps.core.models import Company
from apps.masters.models import Item


class MasterGridTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))

    def _get(self, url, **params):
        res = self.client.get(url, params)
        self.assertEqual(res.status_code, 200, res.data)
        return res.data["results"] if isinstance(res.data, dict) else res.data

    def test_items_filter_by_type_and_sort_by_rate(self):
        items = Item.objects.filter(company=self.company)
        fg = self._get("/api/masters/items/", f_type="FG", page_size=500)
        self.assertEqual({r["code"] for r in fg}, set(items.filter(item_type="FG").values_list("code", flat=True)))
        self.assertTrue(fg)
        rows = self._get("/api/masters/items/", sort="-sale_rate", page_size=500)
        rates = [float(r["sale_rate"]) for r in rows]
        self.assertEqual(rates, sorted(rates, reverse=True))
        code = items.first().code
        self.assertIn(code, [r["code"] for r in self._get("/api/masters/items/", f_code=f"={code}")])

    def test_years_filter_and_sort_on_a_list_sent_whole(self):
        years = self._get("/api/financial-years/", sort="-start")
        starts = [y["start_date"] for y in years]
        self.assertEqual(starts, sorted(starts, reverse=True))
        self.assertTrue(years)
        name = years[0]["name"]
        self.assertEqual([y["name"] for y in self._get("/api/financial-years/", f_name=f"={name}")], [name])
        self.assertEqual(self._get("/api/financial-years/", f_closed="yes"), [y for y in years if y["is_closed"]])

    def test_ledgers_filter_by_group(self):
        rows = self._get("/api/accounts/ledgers/", page_size=500)
        group = rows[0]["group_name"]
        hits = self._get("/api/accounts/ledgers/", f_group=f"={group}", sort="code", page_size=500)
        self.assertEqual({r["code"] for r in hits}, {r["code"] for r in rows if r["group_name"] == group})
        self.assertEqual([r["code"] for r in hits], sorted(r["code"] for r in hits))
