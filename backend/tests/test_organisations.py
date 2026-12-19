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


def postgres_only(test):
    """Move locks are Postgres advisory locks; on SQLite (development) they are skipped by design."""
    from unittest import skipUnless

    from django.db import connection

    return skipUnless(connection.vendor == "postgresql", "move locks need PostgreSQL")(test)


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

    def test_start_up_seed_works_when_another_organisation_has_the_same_unit_code(self):
        """Live runs seed_demo at every start: a second client with a unit HT1 must not stop it (MultipleObjectsReturned)."""
        with use_org(self.other):
            twin = Company.objects.get(pk=self.oc1.pk)
            twin.pk, twin.code = None, "HT1"
            twin.save()
        call_command("seed_demo", stdout=StringIO())  # raised MultipleObjectsReturned before the seed was organisation-bound
        with use_org(self.first):
            self.assertEqual(Company.objects.filter(code="HT1").count(), 1)
        with use_org(self.other):
            self.assertEqual(Company.objects.filter(code="HT1").count(), 1)
            self.assertFalse(Company.objects.filter(code="HT2").exists())  # the seed added nothing to the other client

    def test_start_up_seed_refuses_another_organisation(self):
        """The seed's roles and logins are the first organisation's: naming another one must not touch them."""
        from unittest import mock

        from django.core.management.base import CommandError

        role = Group.objects.get(name="Billing clerk")
        before = set(role.permissions.values_list("pk", flat=True))
        role.permissions.clear()
        with mock.patch.dict("os.environ", {"ERP_ORG": "other"}), self.assertRaises(CommandError):
            call_command("seed_demo", stdout=StringIO())
        self.assertFalse(role.permissions.exists())  # nothing reset in the first organisation
        with use_org(self.other):
            self.assertFalse(Company.objects.filter(code__in=["HT1", "HT2"]).exists())
        role.permissions.set(before)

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

    # ------------------------------------------------------------------ second review (Codex, Opus)

    def test_a_queryset_kept_from_one_organisation_works_for_the_next(self):
        # A view's `queryset = Company.objects.all()` is made once, in whichever organisation's request loaded it.
        with use_org(self.other):
            kept = Company.objects.all()
            field_like = Company.objects.filter(code__startswith="")
        with use_org(self.first):
            self.assertIn("HT1", kept.values_list("code", flat=True))
            self.assertNotIn("OC1", kept.values_list("code", flat=True))
            self.assertTrue(field_like.filter(pk=self.ht1.pk).exists())
            self.assertEqual(kept.filter(pk=self.oc1.pk).update(name="X"), 0)
            self.assertEqual(kept.filter(pk=self.oc1.pk).count(), 0)
        with use_org(self.other):
            self.assertEqual(list(kept.values_list("code", flat=True)), ["OC1"])
            # an exclude() across a relation (a trimmed sub-query) still runs
            self.assertEqual(SalesInvoice.objects.exclude(lines__qty__gt=0).count(), 0)

    def test_a_failure_while_entering_an_organisation_leaves_nothing_set(self):
        from unittest import mock

        from apps.core import tenancy

        with mock.patch("apps.core.routing.set_connection_org", side_effect=[RuntimeError("db down"), None]):
            with self.assertRaises(RuntimeError), use_org(self.other):
                pass
        self.assertIsNone(tenancy.explicit_org_id())
        self.assertIsNone(tenancy.current_alias())

    def test_a_superuser_is_a_platform_admin_only_when_named(self):
        from unittest import mock

        from apps.core.usernames import belongs_to

        self.assertTrue(self.admin.is_superuser)
        self.assertTrue(belongs_to(self.admin, self.first.pk))  # its own organisation, as always
        self.assertFalse(belongs_to(self.admin, self.other.pk))
        self.assertEqual(self.login("other.localhost", "admin", "x").status_code, 400)
        with mock.patch.dict("os.environ", {"PLATFORM_ADMINS": "admin"}):
            self.assertTrue(belongs_to(self.admin, self.other.pk))

    def test_django_admin_is_not_served_at_another_organisations_address(self):
        from unittest import mock

        with mock.patch.dict("os.environ", {"PLATFORM_HOSTS": ""}):
            # (/admin/ itself: it only sends to the sign-in page, which needs the built static files)
            self.assertEqual(self.client.get("/admin/", HTTP_HOST="other.localhost").status_code, 404)
            self.assertEqual(self.client.get("/admin/", HTTP_HOST="hitech.localhost").status_code, 302)
        with mock.patch.dict("os.environ", {"PLATFORM_HOSTS": "admin.localhost"}):
            self.assertEqual(self.client.get("/admin/", HTTP_HOST="hitech.localhost").status_code, 404)
            self.assertEqual(self.client.get("/admin/", HTTP_HOST="admin.localhost").status_code, 302)

    @postgres_only
    def test_while_an_organisation_is_being_moved_its_requests_wait_outside(self):
        from django.db import connections

        from apps.core import fence

        mover = connections.create_connection("default")  # the move runs in another process: its own session
        try:
            with mover.cursor() as c:
                c.execute("SELECT pg_advisory_lock(%s, %s)", [fence.SPACE, self.other.pk])
            r = self.client.get("/api/branding/", HTTP_HOST="other.localhost")
            self.assertEqual(r.status_code, 503)
            self.assertEqual(self.client.get("/api/branding/", HTTP_HOST="hitech.localhost").status_code, 200)
        finally:
            mover.close()  # ends the session: the lock goes with it
        self.assertEqual(self.client.get("/api/branding/", HTTP_HOST="other.localhost").status_code, 200)

    @postgres_only
    def test_a_request_sees_where_the_organisation_lives_now_not_a_cached_list(self):
        from apps.core import fence, tenant

        tenant._orgs()  # this process's list, read now
        Organisation.objects.filter(pk=self.other.pk).update(is_active=False)
        cached = next(o for o in tenant._orgs() if o.pk == self.other.pk)
        self.assertTrue(cached.is_active)  # still the old list
        with fence.working_for(cached) as current:
            self.assertFalse(current.is_active)
        self.assertEqual(self.client.get("/api/branding/", HTTP_HOST="other.localhost").status_code, 403)

    # ------------------------------------------------------------------ second review, round 2 (Codex)

    def test_django_admin_needs_a_named_platform_admin_even_at_the_first_address(self):
        from unittest import mock

        from django.test import RequestFactory

        from django.contrib import admin

        request = RequestFactory().get("/admin/")
        request.user = self.admin
        self.assertTrue(self.admin.is_superuser and self.admin.is_staff)
        self.assertFalse(admin.site.has_permission(request))
        with mock.patch.dict("os.environ", {"PLATFORM_ADMINS": "admin"}):
            self.assertTrue(admin.site.has_permission(request))

    def test_only_a_named_platform_admin_changes_the_plan(self):
        from unittest import mock

        token = Token.objects.get_or_create(user=self.admin)[0].key
        auth = {"HTTP_HOST": "hitech.localhost", "HTTP_AUTHORIZATION": f"Token {token}", "HTTP_X_COMPANY": str(self.ht1.pk)}
        r = self.client.put("/api/companies/limits/", {"max_users": 50}, content_type="application/json", **auth)
        self.assertEqual(r.status_code, 403, r.content)
        with mock.patch.dict("os.environ", {"PLATFORM_ADMINS": "admin"}):
            r = self.client.put("/api/companies/limits/", {"max_users": 50}, content_type="application/json", **auth)
            self.assertEqual(r.status_code, 200, r.content)

    @postgres_only
    def test_changes_at_the_platform_address_wait_while_an_organisation_moves(self):
        from unittest import mock

        from django.db import connections

        from apps.core import fence

        mover = connections.create_connection("default")
        try:
            with mover.cursor() as c:
                c.execute("SELECT pg_advisory_lock(%s, %s)", [fence.SPACE, self.other.pk])
            with mock.patch.dict("os.environ", {"PLATFORM_HOSTS": "admin.localhost"}):
                self.assertEqual(self.client.post("/admin/login/", {}, HTTP_HOST="admin.localhost").status_code, 503)
        finally:
            mover.close()

    # ------------------------------------------------------------------ second review, round 3 (Codex)

    def test_a_clients_superuser_can_not_take_over_a_varintel_login(self):
        from unittest import mock

        with use_org(self.first):  # Varintel's own login, kept in High Tech's organisation like the seeded admin
            varintel = get_user_model().objects.create_superuser("varintel", "", "Varintel-Pass!42")
            UserSecurity.of(varintel)
        token = Token.objects.get_or_create(user=self.admin)[0].key
        auth = {"HTTP_HOST": "hitech.localhost", "HTTP_AUTHORIZATION": f"Token {token}", "HTTP_X_COMPANY": str(self.ht1.pk)}
        with mock.patch.dict("os.environ", {"PLATFORM_ADMINS": "varintel"}):
            r = self.client.post(f"/api/users/{varintel.pk}/reset-password/", {"password": "Taken-Over-Pass!99"},
                                 content_type="application/json", **auth)
            self.assertEqual(r.status_code, 403, r.content)
            r = self.client.patch(f"/api/users/{varintel.pk}/", {"is_active": False}, content_type="application/json", **auth)
            self.assertEqual(r.status_code, 403, r.content)
        varintel.refresh_from_db()
        self.assertTrue(varintel.is_active and varintel.check_password("Varintel-Pass!42"))
        # switched off, it is still Varintel's: a client's administrator can't change it and switch it back on
        get_user_model().objects.filter(pk=varintel.pk).update(is_active=False)
        with mock.patch.dict("os.environ", {"PLATFORM_ADMINS": "varintel"}):
            r = self.client.patch(f"/api/users/{varintel.pk}/", {"is_active": True}, content_type="application/json", **auth)
            self.assertEqual(r.status_code, 403, r.content)
            r = self.client.post(f"/api/users/{varintel.pk}/reset-password/", {"password": "Taken-Over-Pass!99"},
                                 content_type="application/json", **auth)
            self.assertEqual(r.status_code, 403, r.content)

    @postgres_only
    def test_a_django_admin_change_at_the_first_address_waits_while_another_organisation_moves(self):
        from unittest import mock

        from django.db import connections

        from apps.core import fence

        mover = connections.create_connection("default")
        try:
            with mover.cursor() as c:
                c.execute("SELECT pg_advisory_lock(%s, %s)", [fence.SPACE, self.other.pk])
            with mock.patch.dict("os.environ", {"PLATFORM_HOSTS": ""}):
                self.assertEqual(self.client.post("/admin/login/", {}, HTTP_HOST="hitech.localhost").status_code, 503)
                self.assertEqual(self.client.get("/admin/", HTTP_HOST="hitech.localhost").status_code, 302)
        finally:
            mover.close()

    def test_a_failed_setup_leaves_no_organisation_and_can_be_run_again(self):
        from django.core.management.base import CommandError

        with self.assertRaises(CommandError):
            call_command("create_organisation", slug="third", name="Third Co", admin="boss", admin_password=PASSWORD,
                         unit_code="TC1", unit_name="THIRD", unit_state="99", unit_city="X", unit_pincode="122001",
                         unit_address="Plot 3", stdout=StringIO())
        self.assertFalse(Organisation.objects.filter(slug="third").exists())
        from unittest import mock

        from apps.core.models import FinancialYear

        with mock.patch.object(FinancialYear.objects, "create", side_effect=RuntimeError("disk full")), \
                self.assertRaises(CommandError):  # fails half-way, after the unit is made
            call_command("create_organisation", slug="third", name="Third Co", admin="boss", admin_password=PASSWORD,
                         unit_code="TC1", unit_name="THIRD", unit_state="06", unit_city="X", unit_pincode="122001",
                         unit_address="Plot 3", stdout=StringIO())
        self.assertFalse(Organisation.objects.filter(slug="third").exists())
        call_command("create_organisation", slug="third", name="Third Co", admin="boss", admin_password=PASSWORD,
                     unit_code="TC1", unit_name="THIRD", unit_state="06", unit_city="X", unit_pincode="122001",
                     unit_address="Plot 3", stdout=StringIO())
        self.assertTrue(Organisation.objects.get(slug="third").is_active)

    def test_transactions_follow_an_organisations_own_database(self):
        # Django's bare @transaction.atomic names "default": it must still open on the organisation's own database,
        # or a locked save fails and a failed one keeps half its changes.
        from django.db import connections, transaction

        connections.settings["org_probe"] = connections.settings["default"]
        try:
            with use_org(self.other, alias="org_probe"):
                self.assertIs(transaction.get_connection(), connections["org_probe"])
                self.assertIs(transaction.get_connection("default"), connections["org_probe"])
            self.assertIs(transaction.get_connection("default"), connections["default"])
        finally:
            del connections.settings["org_probe"]
