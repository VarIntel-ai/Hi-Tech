"""Varintel's platform console API (/api/platform/), behind the separate admin portal."""

from io import StringIO
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase, override_settings

from apps.console.models import PlatformAction
from apps.core.models import Company, Organisation, PlatformLimits
from apps.core.tenancy import use_org
from apps.core.tenant import forget_cache
from apps.gst.models import PortalLogin

PW = "Console-Pass!42"
ENV = {"PLATFORM_HOSTS": "platform.localhost", "PLATFORM_ADMINS": "varintel"}
P = {"HTTP_HOST": "platform.localhost"}


@override_settings(PLATFORM_ACTIONS_INLINE=True)
@mock.patch.dict("os.environ", ENV)
class ConsoleTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.first = Organisation.objects.order_by("pk").first()
        with use_org(cls.first):
            from apps.core.models import UserSecurity

            cls.varintel = get_user_model().objects.create_superuser("varintel", "", PW)
            UserSecurity.of(cls.varintel)
        cls.admin = get_user_model().objects.get(username="admin")
        cls.admin.set_password(PW)
        cls.admin.save()

    def setUp(self):
        from django.core.cache import cache

        cache.clear()  # sign-in attempts are counted per minute
        forget_cache()

    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        forget_cache()

    def sign_in(self, username="varintel"):
        r = self.client.post("/api/platform/auth/login/", {"username": username, "password": PW},
                             content_type="application/json", **P)
        return r

    def api(self, method, path, data=None, token=None):
        if token is None:
            from rest_framework.authtoken.models import Token

            token = Token.objects.get_or_create(user=self.varintel)[0].key
        kwargs = {"HTTP_AUTHORIZATION": f"Token {token}", **P}
        if data is not None:
            kwargs.update(data=data, content_type="application/json")
        return getattr(self.client, method)(f"/api/platform/{path}", **kwargs)

    def new_org(self, slug="other", **extra):
        data = {"slug": slug, "name": "Other Co", "admin": "boss", "admin_password": "Boss-Pass!4242",
                "unit_code": "OC1", "unit_name": "OTHER CO PVT LTD", "unit_state": "06", "unit_city": "Gurgaon",
                "unit_pincode": "122001", "unit_address": "Plot 1", **extra}
        return self.api("post", "organisations/", data)

    # ------------------------------------------------------------------ who may use it

    def test_only_named_platform_admins_sign_in(self):
        self.assertEqual(self.sign_in().status_code, 200)
        self.assertEqual(self.sign_in("admin").status_code, 400)  # a superuser, but High Tech's own top login
        self.assertTrue(PlatformAction.objects.filter(kind="sign_in", created_by=self.varintel).exists())

    def test_never_answered_at_a_clients_address(self):
        token = self.sign_in().json()["token"]
        r = self.client.get("/api/platform/organisations/", HTTP_HOST="hitech.localhost",
                            HTTP_AUTHORIZATION=f"Token {token}")
        self.assertIn(r.status_code, (401, 403, 404))
        r = self.client.post("/api/platform/auth/login/", {"username": "varintel", "password": PW},
                             content_type="application/json", HTTP_HOST="hitech.localhost")
        self.assertEqual(r.status_code, 404)

    def test_a_clients_token_does_not_open_the_console(self):
        from rest_framework.authtoken.models import Token

        token = Token.objects.get_or_create(user=self.admin)[0].key
        self.assertIn(self.api("get", "organisations/", token=token).status_code, (401, 403))

    # ------------------------------------------------------------------ organisations

    def test_list_shows_each_organisation_with_what_is_in_it(self):
        rows = self.api("get", "organisations/").json()
        first = rows[0]
        self.assertEqual(first["slug"], self.first.slug)
        self.assertTrue(first["is_first"])
        self.assertEqual(first["storage"], "shared")
        self.assertGreaterEqual(first["stats"]["units"], 1)
        self.assertIn("plan", first["stats"])

    def test_make_an_organisation(self):
        r = self.new_org()
        self.assertEqual(r.status_code, 202, r.content)
        action = r.json()
        self.assertEqual(action["status"], "done", action["log"])
        self.assertNotIn("Boss-Pass", str(action))
        org = Organisation.objects.get(slug="other")
        self.assertTrue(org.is_active)
        with use_org(org):
            self.assertEqual(list(Company.objects.values_list("code", flat=True)), ["OC1"])
        self.assertEqual(PlatformAction.objects.get(pk=action["id"]).secrets_encrypted, "")
        # the same address again is refused before anything runs
        self.assertEqual(self.new_org().status_code, 400)

    def test_bad_details_are_refused_before_anything_is_made(self):
        r = self.new_org(slug="Bad Slug")
        self.assertEqual(r.status_code, 400)
        r = self.new_org(slug="third", unit_state="99")
        self.assertEqual(r.status_code, 400)
        r = self.new_org(slug="third", admin_password="short")
        self.assertEqual(r.status_code, 400)
        self.assertFalse(Organisation.objects.filter(slug="third").exists())

    def test_rename_add_an_address_and_switch_off(self):
        self.new_org()
        org = Organisation.objects.get(slug="other")
        r = self.api("patch", f"organisations/{org.pk}/", {"name": "Other Company", "domains": ["erp.other.com"],
                                                            "is_active": False})
        self.assertEqual(r.status_code, 200, r.content)
        org.refresh_from_db()
        self.assertEqual((org.name, org.domains, org.is_active), ("Other Company", ["erp.other.com"], False))
        self.assertEqual(self.client.get("/api/branding/", HTTP_HOST="other.localhost").status_code, 403)
        r = self.api("patch", f"organisations/{org.pk}/", {"domains": ["not a host"]})
        self.assertEqual(r.status_code, 400)
        edit = PlatformAction.objects.filter(kind="edit", target=org).first()
        self.assertEqual(edit.args["name"], {"from": "Other Co", "to": "Other Company"})

    def test_plan_is_kept_for_that_organisation_only(self):
        self.new_org()
        org = Organisation.objects.get(slug="other")
        r = self.api("put", f"organisations/{org.pk}/plan/", {"max_users": 7, "valid_until": "2027-03-31",
                                                               "grace_until": "2027-04-15", "note": "Starter"})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["max_users"], 7)
        with use_org(org):
            self.assertEqual(PlatformLimits.objects.get().max_users, 7)
        with use_org(self.first):
            self.assertNotEqual(getattr(PlatformLimits.objects.first(), "max_users", 0), 7)
        r = self.api("put", f"organisations/{org.pk}/plan/", {"grace_until": "2027-01-01"})
        self.assertEqual(r.status_code, 400)

    def test_portal_logins_are_kept_encrypted_and_never_shown(self):
        self.new_org()
        org = Organisation.objects.get(slug="other")
        r = self.api("post", f"organisations/{org.pk}/portal-logins/",
                     {"gstin": "06AAACO1234A1Z5", "username": "other_api", "password": "Portal-Secret-1"})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json(), [{"gstin": "06AAACO1234A1Z5", "username": "other_api",
                                     "updated_at": r.json()[0]["updated_at"]}])
        self.assertNotIn("Portal-Secret-1", r.content.decode())
        with use_org(org):
            self.assertEqual(PortalLogin.objects.get().get_password(), "Portal-Secret-1")
        with use_org(self.first):
            self.assertFalse(PortalLogin.objects.exists())
        r = self.api("delete", f"organisations/{org.pk}/portal-logins/?gstin=06AAACO1234A1Z5")
        self.assertEqual(r.json(), [])

    def test_moves_are_checked_before_they_start(self):
        r = self.api("post", f"organisations/{self.first.pk}/move/", {"to": "shared"})
        self.assertEqual(r.status_code, 400)
        r = self.api("post", f"organisations/{self.first.pk}/move/", {"to": "own"})
        self.assertEqual(r.status_code, 400)  # database details missing
        r = self.api("post", f"organisations/{self.first.pk}/remove-old/")
        self.assertEqual(r.status_code, 400)

    def test_activity_and_admins(self):
        self.new_org()
        acts = self.api("get", "actions/?kind=create").json()
        self.assertEqual(acts[0]["kind"], "create")
        self.assertEqual(acts[0]["by"], "varintel")
        admins = self.api("get", "admins/").json()
        self.assertEqual(admins["named"], ["varintel"])
        flags = {a["username"]: a["platform_admin"] for a in admins["superusers"]}
        self.assertTrue(flags["varintel"])
        self.assertFalse(flags["admin"])
        self.assertGreater(len(self.api("get", "states/").json()), 30)

    def test_console_changes_do_not_tie_the_organisation_to_a_platform_admin(self):
        """A row inside the client naming a platform admin would stop the client from ever moving (the admin stays
        behind): console changes leave 'done by' empty there, and the console's activity list says who."""
        self.new_org()
        org = Organisation.objects.get(slug="other")
        self.api("put", f"organisations/{org.pk}/plan/", {"max_users": 3})
        self.api("post", f"organisations/{org.pk}/portal-logins/",
                 {"gstin": "06AAACO1234A1Z5", "username": "u", "password": "p-secret-1"})
        with use_org(org):
            for model in (PlatformLimits, PortalLogin):
                row = model.objects.get()
                self.assertEqual((row.created_by_id, row.updated_by_id), (None, None), model.__name__)
        self.assertEqual(set(PlatformAction.objects.filter(target=org, kind__in=["plan", "portal_login"])
                             .values_list("created_by__username", flat=True)), {"varintel"})

    def test_signing_in_records_when(self):
        self.assertIsNone(get_user_model().objects.get(pk=self.varintel.pk).last_login)
        self.sign_in()
        self.assertIsNotNone(get_user_model().objects.get(pk=self.varintel.pk).last_login)
