"""Several units ticked in the header (X-Companies): which ones a request may read, and that writing stays in one."""

from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase
from rest_framework.test import APIRequestFactory, force_authenticate
from rest_framework.views import APIView

from apps.core.context import get_companies
from apps.core.models import Company, CompanyMembership


class _Probe(APIView):
    def get(self, request):
        from rest_framework.response import Response

        return Response([c.code for c in get_companies(request)])

    post = get


class UnitPickerTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.ht1 = Company.objects.get(code="HT1")
        cls.ht2 = Company.objects.get(code="HT2")
        cls.clerk = get_user_model().objects.get(username="billing")
        CompanyMembership.objects.filter(user=cls.clerk).exclude(company=cls.ht1).delete()
        CompanyMembership.objects.get_or_create(user=cls.clerk, company=cls.ht1)
        cls.admin = get_user_model().objects.get(username="admin")

    def call(self, user, method="get", companies=None, working=None):
        headers = {"HTTP_X_COMPANY": str((working or self.ht1).pk)}
        if companies is not None:
            headers["HTTP_X_COMPANIES"] = companies
        request = getattr(APIRequestFactory(), method)("/probe/", **headers)
        force_authenticate(request, user)
        return _Probe.as_view()(request)

    def test_without_the_header_it_is_the_working_unit(self):
        self.assertEqual(self.call(self.clerk).data, ["HT1"])

    def test_reading_several_units_the_user_belongs_to(self):
        CompanyMembership.objects.create(user=self.clerk, company=self.ht2)
        res = self.call(self.clerk, companies=f"{self.ht2.pk}")
        self.assertEqual(res.data, ["HT1", "HT2"])  # the working unit is always in

    def test_a_unit_the_user_does_not_belong_to_refuses_the_request(self):
        res = self.call(self.clerk, companies=f"{self.ht1.pk},{self.ht2.pk}")
        self.assertEqual(res.status_code, 403)

    def test_an_inactive_unit_refuses_even_for_a_superuser(self):
        Company.objects.filter(pk=self.ht2.pk).update(is_active=False)
        self.assertEqual(self.call(self.admin, companies=str(self.ht2.pk)).status_code, 403)

    def test_rubbish_is_refused(self):
        self.assertEqual(self.call(self.clerk, companies="1,abc").status_code, 400)

    def test_writing_always_stays_in_the_working_unit(self):
        CompanyMembership.objects.create(user=self.clerk, company=self.ht2)
        res = self.call(self.clerk, method="post", companies=f"{self.ht1.pk},{self.ht2.pk}")
        self.assertEqual(res.data, ["HT1"])
