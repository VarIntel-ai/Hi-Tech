"""State pickers accept every state, not only the company's own (regression: State looked company-scoped because
companies point at it, so a Haryana unit could not save a customer or an e-way bill for Uttar Pradesh)."""

from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.core.base import _has_company
from apps.core.models import Company, State
from apps.core.validators import gstin_check_char
from apps.masters.models import Party


@override_settings(EINVOICE_PROVIDER="mock")
class StateChoiceTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")  # Haryana
        cls.admin = get_user_model().objects.get(username="admin")
        cls.up = State.objects.get(code="09")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))

    def test_state_is_not_company_scoped(self):
        self.assertFalse(_has_company(State))
        self.assertTrue(_has_company(Party))

    def test_customer_in_another_state(self):
        pan = "AAACQ1234Q"
        body = f"09{pan}1Z"
        res = self.client.post("/api/masters/parties/", {
            "code": "C950", "name": "Out of state customer", "party_type": "C", "registration": "REG",
            "gstin": body + gstin_check_char(body), "pan": pan, "address1": "Plot 1", "city": "Noida",
            "state": self.up.pk, "pincode": "201301"}, format="json")
        self.assertEqual(res.status_code, 201, res.data)

    def test_eway_bill_to_another_state(self):
        party = Party.objects.get(company=self.company, code="C002")  # Uttar Pradesh
        pre = self.client.get(f"/api/gst/eway-bills/prefill/?party={party.pk}").data
        self.assertEqual(pre["to_state"], self.up.pk)
        body = {**pre, "doc_no": "DC-9", "vehicle_no": "HR55AB1234", "sub_supply_type": 4,
                "total_value": "1000.00", "total_inv_value": "1000.00",
                "lines": [{"product_name": "Brackets", "hsn_code": "7326", "qty": "10", "unit": "NOS", "taxable_value": "1000.00"}]}
        res = self.client.post("/api/gst/eway-bills/", body, format="json")
        self.assertEqual(res.status_code, 201, res.data)
