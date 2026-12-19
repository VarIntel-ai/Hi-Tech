"""SYS-10: sign in only from the office network (org setting, per-user exemption, superusers never locked out)."""

from io import StringIO

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.core.cache import cache
from django.core.management import call_command
from django.test import RequestFactory, SimpleTestCase, TestCase, override_settings
from apps.core.models import SessionToken as Token  # one sign-in per device (web / app)
from rest_framework.exceptions import ValidationError
from rest_framework.test import APIClient

from apps.core import network
from apps.core.audit import client_ip
from apps.core.models import AuditLog, Company, CompanyMembership, LoginNetwork, UserSecurity

OFFICE = "203.0.113.10"
HOME = "198.51.100.7"
PASSWORD = "Office-Net-2026!"


class ListTests(SimpleTestCase):
    def test_parse_and_match(self):
        entries = network.parse(["203.0.113.10", {"address": "10.1.0.0/16", "label": "Bawal"}, "10.1.5.9/16", " ",
                                 "2001:db8::/32", "203.0.113.10/32"])
        self.assertEqual([e["address"] for e in entries], ["203.0.113.10", "10.1.0.0/16", "2001:db8::/32"])
        self.assertEqual(entries[1]["label"], "Bawal")
        self.assertTrue(network.in_list("10.1.200.3", entries))  # CIDR range
        self.assertTrue(network.in_list("203.0.113.10", entries))
        self.assertTrue(network.in_list("::ffff:203.0.113.10", entries))  # IPv4 seen through IPv6
        self.assertTrue(network.in_list("2001:db8::1", entries))
        self.assertFalse(network.in_list("10.2.0.1", entries))
        self.assertFalse(network.in_list(None, entries))
        self.assertFalse(network.in_list("not-an-ip", entries))

    def test_parse_refuses_bad_entries(self):
        with self.assertRaises(ValidationError) as ctx:
            network.parse(["203.0.113.10", "office pc", "10.0.0.0/33"])
        self.assertEqual(len(ctx.exception.detail["allowed"]), 2)

    def test_client_ip_header(self):
        rf = RequestFactory()
        req = rf.get("/", HTTP_X_FORWARDED_FOR=f"{OFFICE}, 10.0.0.1", REMOTE_ADDR="172.18.0.1")
        self.assertEqual(client_ip(req), OFFICE)
        self.assertEqual(client_ip(rf.get("/", REMOTE_ADDR="172.18.0.1")), "172.18.0.1")
        self.assertIsNone(client_ip(rf.get("/", HTTP_X_FORWARDED_FOR="<script>", REMOTE_ADDR="")))
        # Behind Cloudflare's tunnel, nginx only sees the tunnel: the address comes from Cloudflare's own header.
        with override_settings(CLIENT_IP_HEADER="CF-Connecting-IP"):
            req = rf.get("/", HTTP_CF_CONNECTING_IP=HOME, HTTP_X_FORWARDED_FOR="172.18.0.1", REMOTE_ADDR="172.18.0.2")
            self.assertEqual(client_ip(req), HOME)


class LoginNetworkTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        User = get_user_model()

        def make(username, **kw):
            user = User.objects.create_user(username, password=PASSWORD, **kw)
            CompanyMembership.objects.create(user=user, company=cls.company, is_default=True)
            UserSecurity.objects.create(user=user)
            return user

        cls.admin = make("net-admin")
        cls.admin.user_permissions.add(*Permission.objects.filter(
            content_type__app_label__in=["core", "auth"], codename__in=["change_company", "view_user", "change_user"]))
        cls.clerk = make("net-clerk")
        cls.boss = make("net-boss")
        UserSecurity.objects.filter(user=cls.boss).update(login_from_anywhere=True)
        cls.root = make("net-root", is_superuser=True, is_staff=True)

    def setUp(self):
        cache.clear()  # the sign-in throttle counts across tests

    def _client(self, user=None, ip=OFFICE):
        client = APIClient(REMOTE_ADDR="172.18.0.1", HTTP_X_FORWARDED_FOR=ip)
        if user is not None:
            client.credentials(HTTP_AUTHORIZATION=f"Token {Token.objects.get_or_create(user=user)[0].key}",
                               HTTP_X_COMPANY=str(self.company.pk))
        return client

    def _login(self, user, ip):
        return self._client(ip=ip).post("/api/auth/login/", {"username": user.username, "password": PASSWORD}, format="json")

    def _turn_on(self, *addresses):
        LoginNetwork.objects.update_or_create(pk=1, defaults={"enabled": True, "allowed": network.parse(list(addresses))})

    def test_off_by_default(self):
        self.assertFalse(LoginNetwork.get().enabled)
        self.assertEqual(self._login(self.clerk, HOME).status_code, 200)
        self.assertEqual(self._client(self.clerk, HOME).get("/api/auth/me/").status_code, 200)

    def test_allowed_and_refused_login(self):
        self._turn_on(OFFICE)
        self.assertEqual(self._login(self.clerk, OFFICE).status_code, 200)
        res = self._login(self.clerk, HOME)
        self.assertEqual(res.status_code, 403)
        self.assertEqual(res.json()["code"], "network_refused")
        self.assertIn(HOME, res.json()["detail"])
        log = AuditLog.objects.filter(user=self.clerk, action="LOGIN").first()
        self.assertEqual(log.changes, {"result": "refused_network"})
        self.assertEqual(log.ip_address, HOME)
        # A wrong password from outside says only that (no hint whether the rule would let them in).
        bad = self._client(ip=HOME).post("/api/auth/login/", {"username": self.clerk.username, "password": "nope"}, format="json")
        self.assertEqual(bad.status_code, 400)

    def test_cidr_range(self):
        self._turn_on("10.1.0.0/16")
        self.assertEqual(self._login(self.clerk, "10.1.44.2").status_code, 200)
        self.assertEqual(self._login(self.clerk, "10.2.0.1").status_code, 403)

    def test_existing_session_from_outside_is_stopped(self):
        self._turn_on(OFFICE)
        self.assertEqual(self._client(self.clerk, OFFICE).get("/api/auth/me/").status_code, 200)
        res = self._client(self.clerk, HOME).get("/api/auth/me/")
        self.assertEqual(res.status_code, 401)
        self.assertEqual(res.json()["code"], "network_refused")
        self.assertTrue(AuditLog.objects.filter(user=self.clerk, ip_address=HOME, changes__result="refused_network").exists())
        # Signing in again from the office works with the same login.
        self.assertEqual(self._client(self.clerk, OFFICE).get("/api/auth/me/").status_code, 200)
        # Pages that need no sign-in (the sign-in page's logo) stay open.
        self.assertEqual(self._client(ip=HOME).get("/api/branding/").status_code, 200)

    def test_exempt_user_and_superuser(self):
        self._turn_on(OFFICE)
        self.assertEqual(self._login(self.boss, HOME).status_code, 200)
        self.assertEqual(self._client(self.boss, HOME).get("/api/auth/me/").status_code, 200)
        self.assertEqual(self._login(self.root, HOME).status_code, 200)
        self.assertEqual(self._client(self.root, HOME).get("/api/auth/me/").status_code, 200)

    def test_proxy_header(self):
        """The address is the first X-Forwarded-For value nginx sets, not the proxy's own connecting address."""
        self._turn_on(OFFICE)
        res = APIClient(REMOTE_ADDR=OFFICE, HTTP_X_FORWARDED_FOR=HOME).post(
            "/api/auth/login/", {"username": self.clerk.username, "password": PASSWORD}, format="json")
        self.assertEqual(res.status_code, 403)
        with override_settings(CLIENT_IP_HEADER="CF-Connecting-IP"):
            res = APIClient(REMOTE_ADDR="172.18.0.1", HTTP_X_FORWARDED_FOR="172.18.0.1", HTTP_CF_CONNECTING_IP=OFFICE).post(
                "/api/auth/login/", {"username": self.clerk.username, "password": PASSWORD}, format="json")
            self.assertEqual(res.status_code, 200)

    def test_setting_api_and_lockout_guard(self):
        admin_home = self._client(self.admin, HOME)
        got = admin_home.get("/api/login-network/").json()
        self.assertEqual((got["enabled"], got["your_ip"], got["your_ip_allowed"], got["you_are_exempt"]), (False, HOME, False, False))
        # On with a list that leaves out the admin's own address: refused, nothing saved.
        res = admin_home.put("/api/login-network/", {"enabled": True, "allowed": [{"address": OFFICE, "label": "Bawal"}]}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn(HOME, str(res.json()["allowed"]))
        self.assertFalse(LoginNetwork.get().enabled)
        # On with no address at all: refused.
        self.assertEqual(admin_home.put("/api/login-network/", {"enabled": True, "allowed": []}, format="json").status_code, 400)
        # From the office, with the office listed: saved and audited.
        admin = self._client(self.admin, OFFICE)
        res = admin.put("/api/login-network/", {"enabled": True, "allowed": [{"address": OFFICE, "label": "Bawal"}, "10.1.0.0/16"]}, format="json")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertTrue(res.json()["your_ip_allowed"])
        self.assertEqual(LoginNetwork.get().allowed, [{"address": OFFICE, "label": "Bawal"}, {"address": "10.1.0.0/16", "label": ""}])
        self.assertTrue(AuditLog.objects.filter(model="core.LoginNetwork", action="UPDATE").exists())
        # Taking the admin's own address out again: refused.
        self.assertEqual(admin.put("/api/login-network/", {"allowed": ["10.1.0.0/16"]}, format="json").status_code, 400)
        # Bad entries are named.
        self.assertEqual(admin.put("/api/login-network/", {"allowed": [OFFICE, "my office"]}, format="json").status_code, 400)
        # A superuser may switch it on from anywhere: they are never locked out.
        root = self._client(self.root, HOME)
        self.assertEqual(root.put("/api/login-network/", {"enabled": True, "allowed": ["10.9.0.0/16"]}, format="json").status_code, 200)
        # ...and that list leaves out the office, so the admin there is now signed out; the superuser switches it off.
        self.assertEqual(admin.get("/api/login-network/").status_code, 401)
        self.assertEqual(root.put("/api/login-network/", {"enabled": False}, format="json").status_code, 200)
        self.assertEqual(admin.get("/api/login-network/").status_code, 200)
        self.assertFalse(LoginNetwork.get().enabled)

    def test_setting_needs_company_settings_right(self):
        clerk = self._client(self.clerk, OFFICE)
        self.assertEqual(clerk.put("/api/login-network/", {"enabled": False}, format="json").status_code, 403)
        # Reading it too: the list names the offices' addresses.
        self._turn_on(OFFICE)
        res = clerk.get("/api/login-network/")
        self.assertEqual(res.status_code, 403)
        self.assertNotIn(OFFICE.rsplit(".", 1)[0], res.content.decode())

    def test_user_tick(self):
        admin = self._client(self.admin, OFFICE)
        res = admin.patch(f"/api/users/{self.clerk.pk}/", {"login_from_anywhere": True}, format="json")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertTrue(res.json()["login_from_anywhere"])
        self.assertTrue(UserSecurity.objects.get(user=self.clerk).login_from_anywhere)
        self._turn_on(OFFICE)
        self.assertEqual(self._login(self.clerk, HOME).status_code, 200)
        # Nobody ticks it for themself.
        res = admin.patch(f"/api/users/{self.admin.pk}/", {"login_from_anywhere": True}, format="json")
        self.assertEqual(res.status_code, 400)
