"""Users, roles and passwords managed in the app."""

from io import StringIO

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.cache import cache
from django.core.management import call_command
from django.test import TestCase
from apps.core.models import SessionToken as Token
from rest_framework.test import APIClient

from apps.core.models import AuditLog, Company, CompanyMembership

User = get_user_model()
GOOD = "Plating-Line-42"


class UserAdminTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.other = Company.objects.get(code="HT2")
        cls.root = User.objects.get(username="admin")
        # An office administrator: the Administrator role in HT1 only
        cls.office = User.objects.create_user("office", password=GOOD)
        cls.office.groups.add(Group.objects.get(name="Administrator"))
        CompanyMembership.objects.create(user=cls.office, company=cls.company, is_default=True)
        cls.clerk_role = Group.objects.get(name="Billing clerk")

    def setUp(self):
        cache.clear()  # login throttles
        self.client = self._as(self.office)

    def _as(self, user):
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        return client

    def _ok(self, res, code=200):
        self.assertEqual(res.status_code, code, getattr(res, "data", res.content))
        return res.data

    def _new(self, **extra):
        body = {"username": "Ravi.K", "first_name": "Ravi", "last_name": "Kumar", "email": "Ravi@Example.com",
                "designation": "Billing", "phone": "9800000002", "roles": [self.clerk_role.pk], "password": GOOD, **extra}
        return self.client.post("/api/users/", body, format="json")

    def _login(self, username, password):
        return APIClient().post("/api/auth/login/", {"username": username, "password": password}, format="json")

    def test_create_first_login_and_change_password(self):
        self.assertEqual(self._new(password="12345678").status_code, 400)  # too common / numeric
        self.assertIn("roles", self._new(roles=[]).data)
        u = self._ok(self._new(), 201)
        self.assertEqual((u["username"], u["email"], u["role_names"], u["company_ids"]), ("ravi.k", "ravi@example.com", ["Billing clerk"], [self.company.pk]))
        self.assertTrue(u["must_change_password"])
        self.assertEqual(u["designation"], "Billing")
        self.assertIn("taken", str(self._new().data))
        self.assertTrue(AuditLog.objects.filter(model="auth.User", object_id=str(u["id"]), action="CREATE").exists())

        # First sign-in: everything except changing the password is blocked
        session = self._ok(self._login("ravi.k", GOOD))
        self.assertTrue(session["user"]["must_change_password"])
        c = APIClient()
        c.credentials(HTTP_AUTHORIZATION=f"Token {session['token']}", HTTP_X_COMPANY=str(self.company.pk))
        self.assertEqual(c.get("/api/sales/invoices/").status_code, 403)
        self.assertEqual(c.get("/api/auth/me/").status_code, 200)
        self.assertIn("old_password", c.post("/api/auth/change-password/", {"old_password": "x", "new_password": "Zinc-Tank-77"}).data)
        self.assertIn("new_password", c.post("/api/auth/change-password/", {"old_password": GOOD, "new_password": GOOD}).data)
        fresh = self._ok(c.post("/api/auth/change-password/", {"old_password": GOOD, "new_password": "Zinc-Tank-77"}))
        self.assertFalse(fresh["user"]["must_change_password"])
        self.assertNotEqual(fresh["token"], session["token"])
        self.assertEqual(c.get("/api/sales/invoices/").status_code, 401)  # old token is gone
        c.credentials(HTTP_AUTHORIZATION=f"Token {fresh['token']}", HTTP_X_COMPANY=str(self.company.pk))
        self.assertEqual(c.get("/api/sales/invoices/").status_code, 200)

    def test_switch_off_reset_and_limits(self):
        u = self._ok(self._new(), 201)
        url = f"/api/users/{u['id']}/"
        # Switching off ends the session and blocks sign-in
        Token.objects.create(user_id=u["id"])
        self._ok(self.client.patch(url, {"is_active": False}, format="json"))
        self.assertFalse(Token.objects.filter(user_id=u["id"]).exists())
        self.assertEqual(self._login("ravi.k", GOOD).status_code, 400)
        self._ok(self.client.patch(url, {"is_active": True, "roles": [self.clerk_role.pk, Group.objects.get(name="Despatch").pk]}, format="json"))

        # Reset: a temporary password, must change again
        self.assertEqual(self.client.post(f"{url}reset-password/", {"password": "abc"}, format="json").status_code, 400)
        res = self._ok(self.client.post(f"{url}reset-password/", {"password": "Temp-Rinse-55"}, format="json"))
        self.assertTrue(res["must_change_password"])
        self.assertEqual(self._login("ravi.k", "Temp-Rinse-55").status_code, 200)

        # Own account: no switching off, no role changes, no reset from here
        me = f"/api/users/{self.office.pk}/"
        self.assertEqual(self.client.patch(me, {"is_active": False}, format="json").status_code, 400)
        self.assertEqual(self.client.patch(me, {"roles": []}, format="json").status_code, 400)
        self.assertEqual(self.client.post(f"{me}reset-password/", {"password": "Temp-Rinse-55"}, format="json").status_code, 400)
        self._ok(self.client.patch(me, {"first_name": "Office"}, format="json"))
        # The super administrator is out of reach for an office administrator
        root = f"/api/users/{self.root.pk}/"
        self.assertEqual(self.client.patch(root, {"is_active": False}, format="json").status_code, 403)
        self.assertEqual(self.client.post(f"{root}reset-password/", {"password": "Temp-Rinse-55"}, format="json").status_code, 403)
        # Only companies the administrator works in
        self.assertIn("companies", self._new(username="x2", companies=[self.other.pk]).data)
        # No delete
        self.assertEqual(self.client.delete(url).status_code, 405)

    def test_roles_and_permissions(self):
        self._ok(self._new(), 201)
        roles = {r["name"]: r for r in self._ok(self.client.get("/api/users/roles/"))}
        self.assertEqual(roles["Billing clerk"]["users"], User.objects.filter(groups__name="Billing clerk", memberships__company=self.company).count())
        self.assertTrue(roles["Billing clerk"]["note"])
        listed = {u["username"] for u in self._ok(self.client.get("/api/users/"))}
        self.assertIn("ravi.k", listed)
        clerk = User.objects.get(username="ravi.k")
        c = self._as(clerk)
        self.assertEqual(c.get("/api/users/").status_code, 403)
        self.assertEqual(c.post("/api/users/", {"username": "z"}, format="json").status_code, 403)
        # Users of another company don't show up
        stranger = User.objects.create_user("stranger", password=GOOD)
        CompanyMembership.objects.create(user=stranger, company=self.other)
        self.assertNotIn("stranger", {u["username"] for u in self._ok(self.client.get("/api/users/"))})
        self.assertEqual(self.client.get(f"/api/users/{stranger.pk}/").status_code, 404)
