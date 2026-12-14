"""Fixes from the bill page audit: preview and save agree, "Auto" invoice type, charges on job work bills."""
from datetime import date
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.core.models import Company, NumberSeries
from apps.masters.models import Item, Location, Party

TODAY = date(2026, 6, 15)


@override_settings(EINVOICE_PROVIDER="mock", EINVOICE_HOLD_MINUTES=0)
class BillPageAuditFixTests(TestCase):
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
        self.series = NumberSeries.objects.get(company=c, doc_type="SI", code="GST")
        self.fgs = Location.objects.get(company=c, code="FGS")
        self.interstate = Party.objects.get(company=c, code="C002")
        self.bracket = Item.objects.get(company=c, code="HT-BRK-101")
        self.bolt = Item.objects.get(company=c, code="HT-BLT-M8")

    def _create(self, party, lines, **extra):
        body = {"series": self.series.pk, "date": TODAY.isoformat(), "party": party.pk, "location": self.fgs.pk, "lines": lines, **extra}
        res = self.client.post("/api/sales/invoices/", body, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        return res.data

    def test_job_work_preview_matches_the_saved_bill(self):
        """Job work is taxed where the customer is registered, even when the parts go to an address in our state."""
        ship_to = self.interstate.addresses.get()
        line = {"item": self.bracket.pk, "qty": "4", "rate": "10"}
        preview = self.client.post("/api/sales/invoices/calculate/", {
            "date": TODAY.isoformat(), "party": self.interstate.pk, "ship_to": ship_to.pk, "job_work": True, "lines": [line],
        }, format="json")
        self.assertEqual(preview.status_code, 200, preview.data)
        saved = self._create(self.interstate, [line], ship_to=ship_to.pk, job_work=True)
        self.assertEqual(preview.data["supply_kind"], "INTER")
        self.assertEqual(preview.data["place_of_supply"], saved["place_of_supply"])
        self.assertGreater(float(saved["igst_amount"]), 0)
        # Without job work the same consignee makes it a local supply, as before.
        plain = self.client.post("/api/sales/invoices/calculate/", {
            "date": TODAY.isoformat(), "party": self.interstate.pk, "ship_to": ship_to.pk, "lines": [line],
        }, format="json")
        self.assertEqual(plain.data["supply_kind"], "INTRA")

    def test_auto_invoice_type_is_worked_out_again(self):
        data = self._create(self.interstate, [{"item": self.bracket.pk, "qty": "1", "rate": "10"}], invoice_type="B2C")
        self.assertEqual(data["invoice_type"], "B2C")
        res = self.client.patch(f"/api/sales/invoices/{data['id']}/", {"invoice_type": ""}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["invoice_type"], "B2B")

    def test_a_charge_line_on_a_job_work_bill_needs_no_challan(self):
        Item.objects.filter(pk=self.bolt.pk).update(is_stocked=False)
        data = self._create(self.interstate, [{"item": self.bolt.pk, "qty": "1", "rate": "500"}], job_work=True)
        self.assertEqual(data["job_work_short"], [])
        # A stocked part with no challan is still reported.
        data = self._create(self.interstate, [{"item": self.bracket.pk, "qty": "1", "rate": "10"}], job_work=True)
        self.assertEqual(len(data["job_work_short"]), 1)

    def test_hand_picked_place_of_supply_is_told_apart(self):
        from apps.core.models import State

        line = [{"item": self.bracket.pk, "qty": "1", "rate": "10"}]
        auto = self._create(self.interstate, line)
        self.assertEqual(auto["place_of_supply"], auto["place_of_supply_auto"])
        other = State.objects.exclude(pk=auto["place_of_supply"]).exclude(code="96").first()
        manual = self._create(self.interstate, line, place_of_supply=other.pk)
        self.assertEqual(manual["place_of_supply"], other.pk)
        self.assertNotEqual(manual["place_of_supply"], manual["place_of_supply_auto"])
