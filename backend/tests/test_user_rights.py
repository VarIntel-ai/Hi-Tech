"""Old-program user rights: role tag, Manager Right, Order Value Limit and account group / item type / series limits."""

from io import StringIO

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.management import call_command
from django.test import TestCase
from rest_framework.test import APIClient

from apps.accounts.models import AccountGroup
from apps.core.models import AuditLog, Company, CompanyMembership, NumberSeries, UserSecurity
from apps.masters.models import Item, Party

User = get_user_model()
GOOD = "Plating-Line-42"


class UserRightsTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        c = cls.company = Company.objects.get(code="HT1")
        cls.admin = User.objects.get(username="admin")
        cls.office = User.objects.create_user("office", password=GOOD)
        cls.office.groups.add(Group.objects.get(name="Administrator"))
        CompanyMembership.objects.create(user=cls.office, company=c, is_default=True)
        # A purchase clerk: may raise orders but (by role) not authorise them
        cls.clerk = User.objects.create_user("buyer", password=GOOD)
        cls.clerk.groups.add(Group.objects.get(name="Purchase"))
        CompanyMembership.objects.create(user=cls.clerk, company=c, is_default=True)
        UserSecurity.objects.create(user=cls.clerk)
        cls.creditors = AccountGroup.objects.get(company=c, name="Sundry Creditors")
        cls.supplier = Party.objects.get(company=c, code="SC0002")
        cls.caustic = Item.objects.get(company=c, code="RM-CSF")
        cls.po_series = NumberSeries.objects.get(company=c, doc_type="PO")

    def _as(self, user):
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        return client

    def _ok(self, res, code=200):
        self.assertEqual(res.status_code, code, getattr(res, "data", res.content))
        return res.data

    def _set(self, **body):
        return self._ok(self._as(self.office).patch(f"/api/users/{self.clerk.pk}/", body, format="json"))

    def _order(self):
        body = {"series": self.po_series.pk, "date": "2026-10-01", "po_type": "P", "party": self.supplier.pk, "valid_upto": "2027-03-31",
                "lines": [{"item": self.caustic.pk, "qty": "100", "rate": "50"}]}
        return self._ok(self._as(self.admin).post("/api/purchase/orders/", body, format="json"), 201)

    def test_rights_are_saved_shown_and_audited(self):
        u = self._set(role_tag="Supervisor", manager_right=True, order_value_limit="25000",
                      limits={"account_groups": [self.creditors.pk], "item_types": ["RM", "CON"], "series_codes": ["po"]})
        self.assertEqual((u["role_tag"], u["manager_right"], u["order_value_limit"]), ("Supervisor", True, "25000.00"))
        self.assertEqual(u["limits"], {"account_groups": [self.creditors.pk], "item_types": ["CON", "RM"], "series_codes": ["PO"]})
        log = AuditLog.objects.filter(model="auth.User", object_id=str(self.clerk.pk), action="UPDATE").latest("id")
        self.assertIn("manager_right", log.changes)
        self.assertIn("account_groups", log.changes)
        # Bad values are refused
        self.assertEqual(self._as(self.office).patch(f"/api/users/{self.clerk.pk}/", {"role_tag": "Boss"}, format="json").status_code, 400)
        self.assertEqual(self._as(self.office).patch(f"/api/users/{self.clerk.pk}/", {"limits": {"item_types": ["XX"]}}, format="json").status_code, 400)
        other = AccountGroup.objects.exclude(company=self.company).first()
        if other:
            self.assertEqual(self._as(self.office).patch(f"/api/users/{self.clerk.pk}/", {"limits": {"account_groups": [other.pk]}},
                                                         format="json").status_code, 400)
        # Nobody gives themselves rights
        res = self._as(self.office).patch(f"/api/users/{self.office.pk}/", {"manager_right": True}, format="json")
        self.assertEqual(res.status_code, 400)
        # Choices for the screen
        opts = self._ok(self._as(self.office).get("/api/users/limit-options/"))
        self.assertIn("Sales-Executive", opts["role_tags"])
        self.assertTrue(any(g["id"] == self.creditors.pk and g["has_parties"] for g in opts["account_groups"]))
        self.assertTrue(any(s["code"] == "PO" for s in opts["series"]))

    def test_manager_right_gives_approvals_and_order_value_limit_caps_them(self):
        order = self._order()  # 100 x 50 + GST
        self.assertEqual(self._as(self.clerk).post(f"/api/purchase/orders/{order['id']}/authorise/").status_code, 403)
        me = self._ok(self._as(self.clerk).get("/api/auth/me/"))
        self.assertNotIn("purchase.authorise_purchaseorder", me["user"]["permissions"])

        self._set(manager_right=True, order_value_limit="1000")
        me = self._ok(self._as(User.objects.get(pk=self.clerk.pk)).get("/api/auth/me/"))
        self.assertIn("purchase.authorise_purchaseorder", me["user"]["permissions"])
        self.assertIn("production.approve_workorder", me["user"]["permissions"])
        res = self._as(User.objects.get(pk=self.clerk.pk)).post(f"/api/purchase/orders/{order['id']}/authorise/")
        self.assertEqual(res.status_code, 400)
        self.assertIn("approval limit", str(res.data))

        self._set(order_value_limit="0")  # no limit
        done = self._ok(self._as(User.objects.get(pk=self.clerk.pk)).post(f"/api/purchase/orders/{order['id']}/authorise/"))
        self.assertEqual(done["status"], "A")

    def test_limits_filter_pickers_and_refuse_other_choices(self):
        clerk = self._as(self.clerk)
        all_items = self._ok(clerk.get("/api/masters/items/?page_size=200"))["count"]
        all_parties = self._ok(clerk.get("/api/masters/parties/?page_size=200"))["count"]
        self._set(limits={"account_groups": [self.creditors.pk], "item_types": ["RM"], "series_codes": ["NOPE"]})

        clerk = self._as(User.objects.get(pk=self.clerk.pk))
        items = self._ok(clerk.get("/api/masters/items/?page_size=200"))
        self.assertTrue(0 < items["count"] < all_items)
        self.assertEqual({i["item_type"] for i in items["results"]}, {"RM"})
        parties = self._ok(clerk.get("/api/masters/parties/?page_size=200"))
        self.assertTrue(0 < parties["count"] < all_parties)
        self.assertTrue(all(p["party_type"] in ("S", "B") for p in parties["results"]))
        self.assertEqual(self._ok(clerk.get("/api/number-series/?doc_type=PO")), [])
        # The administrator, who keeps the series master, still sees every series
        self.assertTrue(self._ok(self._as(self.admin).get("/api/number-series/?doc_type=PO")))

        # A series outside the limit can't be used on a new order
        body = {"series": self.po_series.pk, "date": "2026-10-01", "po_type": "P", "party": self.supplier.pk, "valid_upto": "2027-03-31",
                "lines": [{"item": self.caustic.pk, "qty": "1", "rate": "50"}]}
        res = clerk.post("/api/purchase/orders/", body, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("series", res.data)
        # With the series allowed it goes through
        self._set(limits={"account_groups": [self.creditors.pk], "item_types": ["RM"], "series_codes": [self.po_series.code]})
        self._ok(self._as(User.objects.get(pk=self.clerk.pk)).post("/api/purchase/orders/", body, format="json"), 201)
        # A customer is outside the account-group limit
        customer = Party.objects.filter(company=self.company, party_type="C", ledger__group__name="Sundry Debtors").first()
        res = self._as(User.objects.get(pk=self.clerk.pk)).post("/api/purchase/orders/", {**body, "party": customer.pk}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("party", res.data)

        # Clearing the limits shows everything again
        self._set(limits={"account_groups": [], "item_types": [], "series_codes": []})
        self.assertEqual(self._ok(self._as(User.objects.get(pk=self.clerk.pk)).get("/api/masters/items/?page_size=200"))["count"], all_items)
