"""The sale bill in three steps: post the bill, add transport, then make the IRN (with the e-way bill)."""
from datetime import date
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.core.models import Company, NumberSeries
from apps.gst.models import EInvoice
from apps.gst.services import process_due
from apps.masters.models import Item, Location, Party

TODAY = date(2026, 6, 15)


@override_settings(EINVOICE_PROVIDER="mock", EINVOICE_HOLD_MINUTES=30)
class BillStepsTests(TestCase):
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
        body = {"series": NumberSeries.objects.get(company=c, doc_type="SI", code="GST").pk, "date": TODAY.isoformat(),
                "party": Party.objects.get(company=c, code="C002").pk, "location": Location.objects.get(company=c, code="FGS").pk,
                "lines": [{"item": Item.objects.get(company=c, code="HT-BRK-101").pk, "qty": "10", "rate": "145"}]}
        self.inv = self.client.post("/api/sales/invoices/", body, format="json").data
        self.url = f"/api/sales/invoices/{self.inv['id']}"

    def test_irn_waits_for_transport_then_comes_with_the_eway_bill(self):
        self.assertEqual(self.client.post(f"{self.url}/post/").status_code, 200)
        einv = EInvoice.objects.get(invoice_id=self.inv["id"])
        self.assertEqual(einv.status, "PENDING")
        self.assertEqual(process_due(), 0)  # held for step 2

        res = self.client.post(f"{self.url}/transport/", {"distance_km": 120, "vehicle_no": "hr 55 ab-1234", "transporter_name": "Speed Lines"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["vehicle_no"], "HR55AB1234")
        self.assertEqual(res.data["distance_km"], 120)

        res = self.client.post(f"/api/gst/einvoices/{einv.pk}/retry/")  # step 3: "Generate IRN"
        self.assertEqual(res.status_code, 200, res.data)
        einv.refresh_from_db()
        self.assertEqual(einv.status, "GENERATED", einv.error)
        self.assertEqual(einv.request_payload["EwbDtls"]["VehNo"], "HR55AB1234")
        self.assertTrue(einv.ewb_no)

        # Once the IRN is made, transport is changed through the e-way bill, not here.
        res = self.client.post(f"{self.url}/transport/", {"vehicle_no": "HR55CD9999"}, format="json")
        self.assertEqual(res.status_code, 400)

    def test_transport_only_after_posting_and_checked(self):
        self.assertEqual(self.client.post(f"{self.url}/transport/", {"distance_km": 10}, format="json").status_code, 400)
        self.client.post(f"{self.url}/post/")
        self.assertEqual(self.client.post(f"{self.url}/transport/", {"distance_km": 5000}, format="json").status_code, 400)
        # Incomplete transport is refused: the IRN tab only opens once it is complete.
        res = self.client.post(f"{self.url}/transport/", {"distance_km": 0, "vehicle_no": ""}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("vehicle_no", res.data)
        self.assertIn("distance_km", res.data)

    @override_settings(EINVOICE_HOLD_MINUTES=0)
    def test_no_hold_means_the_worker_makes_it_at_once(self):
        self.client.post(f"{self.url}/post/")
        self.assertEqual(process_due(), 1)

    def _post(self):
        self.assertEqual(self.client.post(f"{self.url}/post/").status_code, 200)
        return EInvoice.objects.get(invoice_id=self.inv["id"])

    def test_rail_needs_the_railway_receipt_and_road_needs_a_real_vehicle(self):
        self._post()
        res = self.client.post(f"{self.url}/transport/", {"transport_mode": "2", "distance_km": 300}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("lr_no", res.data)
        self.assertIn("lr_date", res.data)
        res = self.client.post(f"{self.url}/transport/", {"transport_mode": "1", "vehicle_no": "ABC", "distance_km": 300}, format="json")
        self.assertIn("vehicle_no", res.data)
        res = self.client.post(f"{self.url}/transport/", {"transport_mode": "2", "vehicle_type": "O", "lr_no": "RR123",
                                                          "lr_date": TODAY.isoformat(), "distance_km": 300}, format="json")
        self.assertIn("vehicle_type", res.data)  # over dimensional cargo is a road thing
        res = self.client.post(f"{self.url}/transport/", {"transport_mode": "1", "vehicle_no": "HR55AB1234",
                                                          "driver_mobile": "12345"}, format="json")
        self.assertIn("driver_mobile", res.data)

    def test_dispatch_from_another_store_vehicle_type_and_auto_distance_reach_the_irn(self):
        loc = Location.objects.get(company=self.company, code="FGS")
        loc.address1, loc.city, loc.pincode, loc.state = "Plot 9, Sector 24", "Faridabad", "121005", self.company.state
        loc.save()
        einv = self._post()
        res = self.client.post(f"{self.url}/transport/", {"vehicle_no": "HR55AB1234", "vehicle_type": "O", "distance_auto": True,
                                                          "distance_km": 0, "driver_mobile": "+91 98765 43210"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["driver_mobile"], "9876543210")
        self.assertEqual(res.data["eway_route"]["transaction_type"], 3)
        self.assertEqual(res.data["eway_route"]["from"]["pincode"], "121005")
        self.client.post(f"/api/gst/einvoices/{einv.pk}/retry/")
        einv.refresh_from_db()
        self.assertEqual(einv.status, "GENERATED", einv.error)
        self.assertEqual(einv.request_payload["DispDtls"]["Pin"], 121005)
        self.assertEqual(einv.request_payload["EwbDtls"]["VehType"], "O")
        self.assertEqual(einv.request_payload["EwbDtls"]["Distance"], 0)
