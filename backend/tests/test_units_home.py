"""The home feed adds up every unit ticked in the header (X-Companies), and only the working unit without it."""

from decimal import Decimal as D
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.management import call_command
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core.models import Company, CompanyMembership, FinancialYear, NumberSeries
from apps.masters.models import Location, Party


class UnitsHomeTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.ht1 = Company.objects.get(code="HT1")
        cls.ht2 = Company.objects.get(code="HT2")
        cls.admin = get_user_model().objects.get(username="admin")

    def setUp(self):
        cache.clear()
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def bill(self, company, total, number):
        """A posted bill made directly (no lines), dated today."""
        from apps.sales.models import DocStatus, SalesInvoice

        return SalesInvoice.objects.create(
            company=company, financial_year=FinancialYear.objects.filter(company=company).first(),
            series=NumberSeries.objects.get(company=company, doc_type="SI", code="GST"), number=number, date=timezone.localdate(),
            party=Party.objects.filter(company=company).first(), location=Location.objects.filter(company=company).first(),
            status=DocStatus.POSTED, grand_total=D(total))

    def get(self, path, *units, client=None):
        headers = {"HTTP_X_COMPANY": str(self.ht1.pk)}
        if units:
            headers["HTTP_X_COMPANIES"] = ",".join(str(u.pk) for u in units)
        return (client or self.client).get(path, **headers)

    def home(self, *units):
        res = self.get("/api/home/", *units)
        self.assertEqual(res.status_code, 200, res.data)
        return res.data

    def test_sales_add_up_the_ticked_units(self):
        one_before = D(self.home()["sales"]["today"]["value"])
        both_before = D(self.home(self.ht1, self.ht2)["sales"]["today"]["value"])
        self.bill(self.ht1, "1000.00", "U-1")
        self.bill(self.ht2, "250.00", "U-2")

        one = self.home()
        self.assertEqual(D(one["sales"]["today"]["value"]), one_before + D("1000.00"))  # only the working unit
        self.assertNotIn("units", one)

        both = self.home(self.ht1, self.ht2)
        self.assertEqual(D(both["sales"]["today"]["value"]), both_before + D("1250.00"))
        self.assertEqual(both["units"], ["HT1", "HT2"])
        self.assertEqual(set(both) - {"units"}, set(one))  # the same shape, plus the list of units

    def test_billing_desk_rows_say_their_unit(self):
        self.bill(self.ht1, "100.00", "U-B1")
        self.bill(self.ht2, "200.00", "U-B2")
        recent = self.home(self.ht1, self.ht2)["billing"]["recent"]
        units = {r["number"]: (r["_unit"], r["_unit_code"]) for r in recent}
        self.assertEqual(units["U-B1"], (self.ht1.pk, "HT1"))
        self.assertEqual(units["U-B2"], (self.ht2.pk, "HT2"))
        for row in self.home()["billing"]["recent"]:  # one unit: no labels
            self.assertNotIn("_unit", row)

    def test_only_the_working_unit_ticked_reads_only_it(self):
        self.bill(self.ht2, "250.00", "U-3")
        self.assertEqual(self.home(self.ht1)["sales"], self.home()["sales"])

    def test_search_names_the_unit_of_each_hit(self):
        self.bill(self.ht1, "10.00", "ZQ-HT1")
        self.bill(self.ht2, "10.00", "ZQ-HT2")
        one = self.get("/api/home/search/?q=ZQ-HT").data
        self.assertEqual([h["label"] for h in one], ["ZQ-HT1"])
        both = self.get("/api/home/search/?q=ZQ-HT", self.ht1, self.ht2).data
        self.assertEqual(sorted(h["label"] for h in both), ["ZQ-HT1", "ZQ-HT2"])
        for h in both:
            self.assertTrue(h["sub"].startswith(f"{h['label'][3:]} · "), h)

    def test_management_adds_up_the_ticked_units(self):
        one = self.get("/api/home/management/").data
        both_before = D(self.get("/api/home/management/", self.ht1, self.ht2).data["top_customers"]["total"])
        self.bill(self.ht2, "777.00", "U-4")
        self.assertEqual(self.get("/api/home/management/").data["top_customers"], one["top_customers"])  # HT2 not read
        both = self.get("/api/home/management/", self.ht1, self.ht2).data
        self.assertEqual(D(both["top_customers"]["total"]), both_before + D("777.00"))
        self.assertEqual(both["units"], ["HT1", "HT2"])
        self.assertEqual(both["fy"], one["fy"])  # the working unit's financial year

    def test_a_unit_the_user_may_not_use_is_refused(self):
        user = get_user_model().objects.create_user("ht1only", password="x", is_superuser=False)
        CompanyMembership.objects.create(user=user, company=self.ht1, is_default=True)
        client = APIClient()
        client.force_authenticate(user)
        self.assertEqual(self.get("/api/home/", client=client).status_code, 200)
        self.assertEqual(self.get("/api/home/", self.ht1, self.ht2, client=client).status_code, 403)
        self.assertEqual(self.get("/api/home/search/?q=ZQ", self.ht1, self.ht2, client=client).status_code, 403)
