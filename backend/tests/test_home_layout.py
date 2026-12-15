"""Favourites on the home screen (GET/PUT /api/home/layout/): the company default, each user's own, and who may set which."""

from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase
from rest_framework.test import APIClient

from apps.core.models import Company, CompanyMembership

URL = "/api/home/layout/"
BILLING = [{"label": "Billing", "items": ["S5052", "EWB"]}]


class HomeLayoutTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")
        cls.clerk = get_user_model().objects.get(username="billing")

    def client_for(self, user):
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        return client

    def test_starts_empty(self):
        data = self.client_for(self.clerk).get(URL).data
        self.assertEqual(data["company"], [])
        self.assertIsNone(data["mine"])
        self.assertFalse(data["can_edit_company"])
        self.assertTrue(self.client_for(self.admin).get(URL).data["can_edit_company"])

    def test_admin_sets_the_default_for_everyone(self):
        res = self.client_for(self.admin).put(URL, {"scope": "company", "layout": BILLING}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.company.refresh_from_db()
        self.assertEqual(self.company.home_layout, BILLING)
        # The clerk sees it as the company's, and has no layout of their own.
        data = self.client_for(self.clerk).get(URL).data
        self.assertEqual(data["company"], BILLING)
        self.assertIsNone(data["mine"])

    def test_clerk_may_not_set_the_default(self):
        res = self.client_for(self.clerk).put(URL, {"scope": "company", "layout": BILLING}, format="json")
        self.assertEqual(res.status_code, 403)
        self.company.refresh_from_db()
        self.assertEqual(self.company.home_layout, [])

    def test_own_layout_replaces_the_default_for_that_user_only(self):
        self.client_for(self.admin).put(URL, {"scope": "company", "layout": BILLING}, format="json")
        mine = [{"label": "My work", "items": ["S5001", "S5052"]}]
        res = self.client_for(self.clerk).put(URL, {"scope": "mine", "layout": mine}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["mine"], mine)
        self.assertEqual(res.data["company"], BILLING)
        # The administrator's own view is untouched.
        self.assertIsNone(self.client_for(self.admin).get(URL).data["mine"])
        # Reset goes back to the company's.
        res = self.client_for(self.clerk).put(URL, {"scope": "mine", "layout": None}, format="json")
        self.assertIsNone(res.data["mine"])
        self.assertIsNone(CompanyMembership.objects.get(user=self.clerk, company=self.company).home_layout)

    def test_layout_is_cleaned_and_checked(self):
        client = self.client_for(self.admin)
        messy = [{"label": "  Gate   and stores ", "items": ["S3002", "S3002", "S3052"]}]
        res = client.put(URL, {"scope": "mine", "layout": messy}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["mine"], [{"label": "Gate and stores", "items": ["S3002", "S3052"]}])
        for bad in (
            "not a list",
            [{"label": "", "items": []}],
            [{"label": "A", "items": ["no spaces allowed"]}],
            [{"label": "A", "items": []}, {"label": "a", "items": []}],
            [{"label": f"S{i}", "items": []} for i in range(13)],
            [{"label": "A", "items": [f"C{i}" for i in range(31)]}],
        ):
            res = client.put(URL, {"scope": "mine", "layout": bad}, format="json")
            self.assertEqual(res.status_code, 400, bad)
        self.assertEqual(client.put(URL, {"scope": "theirs", "layout": []}, format="json").status_code, 400)

    def test_company_settings_do_not_overwrite_favourites(self):
        client = self.client_for(self.admin)
        client.put(URL, {"scope": "company", "layout": BILLING}, format="json")
        res = client.patch(f"/api/companies/{self.company.pk}/", {"phone": "0124-000000", "home_layout": []}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.company.refresh_from_db()
        self.assertEqual(self.company.home_layout, BILLING)
