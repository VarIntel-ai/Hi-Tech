"""Several client organisations in one app and one database: each sees, changes and signs in to its own only."""

from io import StringIO

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.management import call_command
from django.test import TestCase
from rest_framework.authtoken.models import Token

from apps.core.models import Company, Organisation, OrgRole, UserSecurity, org_roles
from apps.core.tenancy import CrossOrganisationError, platform, use_org
from apps.core.tenant import forget_cache
from apps.masters.models import Party
from apps.sales.models import SalesInvoice

PASSWORD = "Second-Org-Pass!42"


class OrganisationTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.first = Organisation.objects.order_by("pk").first()
        cls.ht1 = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")
        call_command("create_organisation", slug="other", name="Other Co", admin="boss", admin_password=PASSWORD,
                     unit_code="OC1", unit_name="OTHER CO PVT LTD", unit_state="06", unit_city="Gurgaon",
                     unit_pincode="122001", unit_address="Plot 1", stdout=StringIO())
        cls.other = Organisation.objects.get(slug="other")
        with use_org(cls.other):
            cls.oc1 = Company.objects.get(code="OC1")
        cls.boss = get_user_model().objects.get(username="other+boss")
        UserSecurity.objects.filter(user=cls.boss).update(must_change_password=False)

    def setUp(self):
        forget_cache()

    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        forget_cache()  # the organisations made here are rolled back: later tests must not see them cached

    # ------------------------------------------------------------------ rows

    def test_every_row_is_stamped_with_its_organisation(self):
        self.assertEqual(self.ht1.organisation_id, self.first.pk)
        self.assertEqual(self.oc1.organisation_id, self.other.pk)
        self.assertTrue(Party.objects.exists())
        self.assertFalse(Party.objects.exclude(organisation_id=self.first.pk).exists())

    def test_inside_an_organisation_only_its_rows_are_seen(self):
        with use_org(self.other):
            self.assertEqual(list(Company.objects.values_list("code", flat=True)), ["OC1"])
            self.assertFalse(SalesInvoice.objects.exists())
            self.assertFalse(Party.objects.exists())
        with use_org(self.first):
            self.assertNotIn("OC1", Company.objects.values_list("code", flat=True))
        with platform():
            self.assertTrue({"HT1", "OC1"} <= set(Company.objects.values_list("code", flat=True)))

    def test_a_row_can_not_be_saved_into_another_organisations_unit(self):
        with use_org(self.other), self.assertRaises(CrossOrganisationError):
            Party.objects.create(company=self.ht1, name="SNEAKY", party_type="C", state=self.ht1.state)

    def test_new_rows_say_who_made_them(self):
        with use_org(self.other, user=self.boss):
            party = Party.objects.create(company=self.oc1, name="FIRST CUSTOMER", party_type="C", state=self.oc1.state)
        self.assertEqual((party.organisation_id, party.created_by_id), (self.other.pk, self.boss.pk))

    def test_unit_codes_may_repeat_across_organisations(self):
        with use_org(self.other):
            Company.objects.create(code="HT1", name="SAME CODE", address1="x", city="y", state=self.oc1.state,
                                   pincode="122001")

    # ------------------------------------------------------------------ users and roles

    def test_names_stay_plain_in_the_first_organisation_and_are_prefixed_in_others(self):
        self.assertTrue(get_user_model().objects.filter(username="admin").exists())
        self.assertEqual(self.boss.display_username, "boss")
        self.assertEqual(UserSecurity.objects.get(user=self.boss).organisation_id, self.other.pk)

    def test_each_organisation_has_its_own_roles(self):
        with use_org(self.other):
            names = sorted(g.display_name for g in org_roles())
        with use_org(self.first):
            first = sorted(g.display_name for g in org_roles())
        self.assertEqual(names, first)
        self.assertTrue(self.boss.groups.filter(name="other+Administrator").exists())
        with use_org(self.other):
            made = Group.objects.create(name="other+Night shift")
        self.assertEqual(OrgRole.objects.get(group=made).organisation_id, self.other.pk)

    # ------------------------------------------------------------------ requests

    def login(self, host, username, password):
        return self.client.post("/api/auth/login/", {"username": username, "password": password},
                                content_type="application/json", HTTP_HOST=host)

    def test_a_user_signs_in_only_at_their_own_organisations_address(self):
        ok = self.login("other.localhost", "boss", PASSWORD)
        self.assertEqual(ok.status_code, 200, ok.content)
        self.assertEqual(ok.json()["user"]["username"], "boss")
        self.assertEqual([c["code"] for c in ok.json()["companies"]], ["OC1"])
        self.assertEqual(self.login("hitech.localhost", "boss", PASSWORD).status_code, 400)

    def test_a_token_from_one_organisation_is_refused_at_another(self):
        token = Token.objects.create(user=self.boss).key
        mine = self.client.get("/api/auth/me/", HTTP_HOST="other.localhost", HTTP_AUTHORIZATION=f"Token {token}")
        self.assertEqual(mine.status_code, 200, mine.content)
        theirs = self.client.get("/api/auth/me/", HTTP_HOST="hitech.localhost", HTTP_AUTHORIZATION=f"Token {token}")
        self.assertEqual(theirs.status_code, 401)

    def test_another_organisations_unit_and_documents_are_out_of_reach(self):
        self.boss.groups.set(Group.objects.filter(org_role__organisation=self.other))
        token = Token.objects.create(user=self.boss).key
        auth = {"HTTP_HOST": "other.localhost", "HTTP_AUTHORIZATION": f"Token {token}"}
        theirs = Party.objects.filter(company=self.ht1).order_by("pk").first()
        self.assertEqual(self.client.get("/api/masters/parties/", HTTP_X_COMPANY=str(self.ht1.pk), **auth).status_code, 403)
        listed = self.client.get("/api/masters/parties/", HTTP_X_COMPANY=str(self.oc1.pk), **auth)
        self.assertEqual(listed.status_code, 200, listed.content)
        self.assertEqual(listed.json()["count"], 0)
        self.assertEqual(self.client.get(f"/api/masters/parties/{theirs.pk}/", HTTP_X_COMPANY=str(self.oc1.pk),
                                         **auth).status_code, 404)
        self.assertEqual(self.client.get("/api/sales/invoices/", HTTP_X_COMPANY=str(self.oc1.pk), **auth).json()["count"], 0)

    def test_an_unknown_address_is_not_found(self):
        self.assertEqual(self.client.get("/api/auth/me/", HTTP_HOST="nobody.localhost").status_code, 404)

    def test_a_switched_off_organisation_is_closed(self):
        Organisation.objects.filter(pk=self.other.pk).update(is_active=False)
        forget_cache()
        self.assertEqual(self.login("other.localhost", "boss", PASSWORD).status_code, 403)

    # ------------------------------------------------------------------ review fixes

    def test_another_organisations_stored_name_does_not_sign_in_here(self):
        # The first organisation stores names as typed, so 'other+boss' would find Other Co's login.
        self.assertEqual(self.login("hitech.localhost", "other+boss", PASSWORD).status_code, 400)

    def test_portal_sessions_are_kept_per_organisation(self):
        from apps.gst.sandbox import taxpayer_token_key

        with use_org(self.first):
            mine = taxpayer_token_key("06AAAAA0000A1Z5")
        with use_org(self.other):
            theirs = taxpayer_token_key("06AAAAA0000A1Z5")
        self.assertNotEqual(mine, theirs)

    def test_a_platform_admins_security_row_is_found_at_any_organisation(self):
        home = UserSecurity.of(self.admin)
        with use_org(self.other):
            self.assertEqual(UserSecurity.of(self.admin).pk, home.pk)
            UserSecurity.objects.update_or_create(user=self.admin, defaults={"must_change_password": False})
        self.assertEqual(UserSecurity.objects.filter(user=self.admin).count(), 1)

    def test_with_several_organisations_an_unknown_address_opens_none(self):
        self.assertEqual(self.client.get("/api/branding/", HTTP_HOST="localhost").status_code, 404)
