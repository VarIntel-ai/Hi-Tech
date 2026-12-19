"""Column filters and heading sort on the e-invoice and e-way bill lists (apps/core/grid.py)."""
from datetime import date
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.core.models import Company, NumberSeries
from apps.masters.models import Item, Location, Party


@override_settings(EINVOICE_PROVIDER="mock", EINVOICE_HOLD_MINUTES=0)
class GstGridTests(TestCase):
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
        bolt = Item.objects.get(company=c, code="HT-BLT-M8")
        self.parties = [Party.objects.get(company=c, code="C001"), Party.objects.get(company=c, code="C002")]
        for party, qty in zip(self.parties, ("10", "1000")):
            res = self.client.post("/api/sales/invoices/", {
                "series": NumberSeries.objects.get(company=c, doc_type="SI", code="GST").pk, "date": date(2026, 6, 15).isoformat(),
                "party": party.pk, "location": Location.objects.get(company=c, code="FGS").pk,
                "lines": [{"item": bolt.pk, "qty": qty, "rate": "4.20"}]}, format="json")
            self.assertEqual(res.status_code, 201, res.data)
            posted = self.client.post(f"/api/sales/invoices/{res.data['id']}/post/")
            self.assertEqual(posted.status_code, 200, posted.data)

    def _get(self, url, **params):
        res = self.client.get(url, params)
        self.assertEqual(res.status_code, 200, res.data)
        return res.data

    def test_einvoice_filters_and_sort(self):
        url = "/api/gst/einvoices/"
        amounts = lambda **p: [r["amount"] for r in self._get(url, **p)["results"]]  # noqa: E731
        self.assertEqual(len(amounts()), 2)
        big = max(amounts(), key=float)
        self.assertEqual(amounts(f_amount=">1000"), [big])                       # the bill's grand total
        self.assertEqual(amounts(sort="-amount")[0], big)
        self.assertEqual(amounts(sort="amount")[-1], big)
        bill = self._get(url, sort="-amount")["results"][0]
        self.assertEqual(self._get(url, f_party=bill["party_name"][:5])["results"][0]["id"], bill["id"])
        self.assertEqual(self._get(url, f_document=f"={bill['document_number']}")["count"], 1)
        self.assertEqual(self._get(url, f_date_from="2026-06-15")["count"], 2)
        for key in ("document", "date", "party", "amount", "irn", "ewb", "status"):
            self._get(url, sort=f"-{key}")

    def test_eway_bill_list_sorts_and_filters(self):
        url = "/api/gst/eway-bills/"
        for key in ("ewb", "document", "doc_date", "route", "vehicle", "value", "valid", "status"):
            self._get(url, sort=key)
        self.assertEqual(self._get(url, f_status="CANCELLED", f_value=">0", f_valid_from="2026-06-15")["count"], 0)
