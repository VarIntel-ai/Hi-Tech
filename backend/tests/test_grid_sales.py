"""Column filters and heading sort on the sales lists: invoices, notes and customer orders (apps/core/grid.py)."""
from datetime import date
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.core.models import Company, NumberSeries
from apps.masters.models import Item, Location, Party


@override_settings(EINVOICE_PROVIDER="mock", EINVOICE_HOLD_MINUTES=0)
class SalesGridTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        c = self.company
        self.local = Party.objects.get(company=c, code="C001")
        self.interstate = Party.objects.get(company=c, code="C002")
        bolt = Item.objects.get(company=c, code="HT-BLT-M8")
        for party, qty in ((self.local, "10"), (self.interstate, "1000")):
            res = self.client.post("/api/sales/invoices/", {
                "series": NumberSeries.objects.get(company=c, doc_type="SI", code="GST").pk, "date": date(2026, 6, 15).isoformat(),
                "party": party.pk, "location": Location.objects.get(company=c, code="FGS").pk,
                "lines": [{"item": bolt.pk, "qty": qty, "rate": "4.20"}]}, format="json")
            self.assertEqual(res.status_code, 201, res.data)

    def _get(self, url, **params):
        res = self.client.get(url, params)
        self.assertEqual(res.status_code, 200, res.data)
        return res.data

    def test_invoice_filters_and_sort(self):
        url = "/api/sales/invoices/"
        names = lambda **p: [r["party_name"] for r in self._get(url, **p)["results"]]  # noqa: E731
        self.assertEqual(names(f_party=self.local.name[:6]), [self.local.name])
        self.assertEqual(names(f_total=">1000"), [self.interstate.name])
        self.assertEqual(names(f_tax="<100"), [self.local.name])                 # a sum of the tax columns
        self.assertEqual(names(sort="-total"), [self.interstate.name, self.local.name])
        self.assertEqual(names(sort="total"), [self.local.name, self.interstate.name])
        self.assertEqual(self._get(url, f_status="P")["count"], 0)
        self.assertEqual(self._get(url, f_date_from="15-06-2026")["count"], 2)
        # every heading sorts without an error, on the notes and the orders too
        for key in ("number", "date", "party", "gstin", "taxable", "tax", "total", "status", "irn"):
            self._get(url, sort=f"-{key}")
        for key in ("number", "date", "type", "party", "total", "irn"):
            self._get("/api/sales/notes/", sort=key, **{f"f_{key}": "1"} if key in ("number", "party") else {})
        for key in ("number", "date", "party", "po", "lines", "status"):
            self._get("/api/sales/orders/", sort=key)
        self._get(url, f_ewb="EWB")  # through the e-way bills: a sub-query
