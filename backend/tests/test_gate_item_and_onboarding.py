"""Two approved flows:

1. "Add new item" from the gate entry: saved in the item master only when the user's role may add items, and only of
   the item types the user is limited to.
2. Onboarding a customer with several companies: Varintel's plan limits (companies, plants, users), adding a company
   with starter data copied from another, plant series for a plant's own GSTIN, and "login missing" for a GSTIN
   without its own e-invoice login.
"""
from io import StringIO
from unittest import mock

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.management import call_command
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.core.models import Company, CompanyMembership, FinancialYear, NumberSeries, PlatformLimits, State
from apps.core.validators import gstin_check_char
from apps.gst.logins import MAIN, MISSING, NOT_NEEDED, OWN, irp_login, irp_login_status
from apps.masters.models import Hsn, Item, Location, Plant, Uom

User = get_user_model()
GOOD = "Plating-Line-42"
ADDRESS = {"address1": "Plot 4, Industrial Area", "city": "Gurugram", "pincode": "122001"}  # state added per test


def gstin(state_code, pan, entity="1"):
    first = f"{state_code}{pan}{entity}Z"
    return first + gstin_check_char(first)


class Base(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        c = cls.company = Company.objects.get(code="HT1")
        cls.admin = User.objects.get(username="admin")
        cls.office = User.objects.create_user("office", password=GOOD)
        cls.office.groups.add(Group.objects.get(name="Administrator"))
        CompanyMembership.objects.create(user=cls.office, company=c, is_default=True)
        cls.guard = User.objects.create_user("guard", password=GOOD)
        cls.guard.groups.add(Group.objects.get(name="Gate & stores"))
        CompanyMembership.objects.create(user=cls.guard, company=c, is_default=True)
        cls.masters = User.objects.create_user("masters", password=GOOD)
        cls.masters.groups.add(Group.objects.get(name="Gate & stores"), Group.objects.get(name="Master data"))
        cls.masters_member = CompanyMembership.objects.create(user=cls.masters, company=c, is_default=True)
        cls.nos = Uom.objects.get(company=c, code="NOS")
        cls.hsn = Hsn.objects.get(company=c, code="8708")

    def _as(self, user, company=None):
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_COMPANY=str((company or self.company).pk))
        return client


class GateNewItemTests(Base):
    def _item(self, user, **extra):
        body = {"code": "NEW-001", "name": "Copper strip 2mm", "item_type": "RM", "uom": self.nos.pk, "hsn": self.hsn.pk, **extra}
        return self._as(user).post("/api/masters/items/", body, format="json")

    def test_a_guard_without_the_right_cannot_save_an_item(self):
        options = self._as(self.guard).get("/api/masters/items/new-options/").data
        self.assertFalse(options["can_add"])
        self.assertEqual(self._item(self.guard).status_code, 403)
        self.assertFalse(Item.objects.filter(company=self.company, code="NEW-001").exists())

    def test_a_user_with_the_right_saves_it_and_can_put_it_on_a_gate_entry(self):
        options = self._as(self.masters).get("/api/masters/items/new-options/").data
        self.assertTrue(options["can_add"])
        self.assertEqual(len(options["item_types"]), len(Item.ItemType.choices))
        res = self._item(self.masters)
        self.assertEqual(res.status_code, 201, res.data)
        # It shows up in the gate's item search straight away
        found = self._as(self.masters).get("/api/masters/items/", {"search": "NEW-001"}).data["results"]
        self.assertEqual([r["id"] for r in found], [res.data["id"]])

    def test_item_types_follow_the_users_limits(self):
        self.masters_member.item_types = ["RM", "CON"]
        self.masters_member.save()
        options = self._as(self.masters).get("/api/masters/items/new-options/").data
        self.assertEqual([t["value"] for t in options["item_types"]], ["RM", "CON"])
        res = self._item(self.masters, item_type="FG")
        self.assertEqual(res.status_code, 400)
        self.assertIn("item_type", res.data)
        self.assertEqual(self._item(self.masters, item_type="CON").status_code, 201)
        # Leaving the type out (the model's default is finished goods) is no way around the limit
        body = {"code": "NEW-002", "name": "No type given", "uom": self.nos.pk, "hsn": self.hsn.pk}
        res = self._as(self.masters).post("/api/masters/items/", body, format="json")
        self.assertEqual(res.status_code, 400, res.data)
        self.assertIn("item_type", res.data)
        self.assertFalse(Item.objects.filter(company=self.company, code="NEW-002").exists())

    def test_unit_and_hsn_must_come_from_this_company(self):
        other = Company.objects.get(code="HT2")
        res = self._item(self.masters, hsn=Hsn.objects.filter(company=other).first().pk)
        self.assertEqual(res.status_code, 400)


@override_settings(EINVOICE_PROVIDER="mock")
@mock.patch.dict("os.environ", {"PLATFORM_ADMINS": "admin"})  # the seeded superuser stands for Varintel here
class PlanLimitTests(Base):
    def _company(self, user=None, **extra):
        pan = extra.pop("pan", "ABCDE1234F")
        body = {"code": "NEWCO", "name": "New Co", "legal_name": "New Co Pvt Ltd", "pan": pan, "gstin": gstin("06", pan) if pan else "",
                "state": State.objects.get(code="06").pk, "address1": "Plot 9, Sector 37", "city": "Gurugram", "pincode": "122001",
                "copy_from": self.company.pk, **extra}
        return self._as(user or self.office).post("/api/companies/", body, format="json")

    def test_admin_adds_a_company_with_starter_data(self):
        res = self._company()
        self.assertEqual(res.status_code, 201, res.data)
        new = Company.objects.get(code="NEWCO")
        self.assertTrue(CompanyMembership.objects.filter(user=self.office, company=new).exists())
        made = res.data["starter_data"]
        self.assertTrue(made["year"])
        self.assertGreater(made["series"], 0)
        self.assertTrue(FinancialYear.objects.filter(company=new, name=made["year"]).exists())
        # Series start again at 1; units, HSN (with rates) and stores are there; nothing of the old company's trade is
        self.assertFalse(NumberSeries.objects.filter(company=new).exclude(next_number=1).exists())
        self.assertTrue(Uom.objects.filter(company=new, code="NOS").exists())
        hsn = Hsn.objects.get(company=new, code="8708")
        self.assertEqual(hsn.rates.count(), self.hsn.rates.count())
        self.assertTrue(Location.objects.filter(company=new, code="FGS", plant=None).exists())
        self.assertFalse(Item.objects.filter(company=new).exists())

    def test_a_new_company_needs_its_own_pan(self):
        res = self._company(pan="")
        self.assertEqual(res.status_code, 400)
        self.assertIn("pan", res.data)
        res = self._company(pan=self.company.pan, gstin=gstin("06", self.company.pan, "5"))
        self.assertEqual(res.status_code, 400)
        self.assertIn("plant", str(res.data["pan"]))

    def test_cannot_copy_from_a_company_the_user_has_no_access_to(self):
        other = Company.objects.get(code="HT2")
        CompanyMembership.objects.filter(user=self.office, company=other).delete()
        res = self._company(copy_from=other.pk)
        self.assertEqual(res.status_code, 400)
        self.assertFalse(Company.objects.filter(code="NEWCO").exists())

    def test_company_limit_blocks_the_next_one_and_lowering_it_removes_nothing(self):
        active = Company.objects.filter(is_active=True).count()
        PlatformLimits.objects.create(max_companies=active)
        res = self._company()
        self.assertEqual(res.status_code, 400)
        self.assertIn("Varintel", str(res.data))
        # Lowering below what exists keeps every company working
        PlatformLimits.objects.update(max_companies=1)
        self.assertEqual(Company.objects.filter(is_active=True).count(), active)
        self.assertEqual(self._as(self.office).get(f"/api/companies/{self.company.pk}/").status_code, 200)
        # Switching one off makes room
        PlatformLimits.objects.update(max_companies=active)
        Company.objects.filter(code="HT2").update(is_active=False)
        self.assertEqual(self._company().status_code, 201)

    def test_only_varintel_changes_the_limits(self):
        self.assertEqual(self._as(self.office).put("/api/companies/limits/", {"max_plants": 9}, format="json").status_code, 403)
        res = self._as(self.admin).put("/api/companies/limits/", {"max_plants": 9, "note": "Gold"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["plants"]["limit"], 9)
        usage = self._as(self.office).get("/api/companies/limits/").data
        self.assertEqual((usage["plants"]["limit"], usage["note"]), (9, "Gold"))
        self.assertEqual(self._as(self.admin).put("/api/companies/limits/", {"max_users": -1}, format="json").status_code, 400)

    def test_plant_limit(self):
        plant = {"name": "Extra plant", **ADDRESS, "state": self.company.state_id}
        self.assertEqual(self._as(self.admin).post("/api/masters/plants/", {"code": "P8", **plant}, format="json").status_code, 201)
        active = Plant.objects.filter(is_active=True, company__is_active=True).count()
        PlatformLimits.objects.create(max_plants=active)
        res = self._as(self.admin).post("/api/masters/plants/", {"code": "P9", **plant}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("Varintel", str(res.data))
        # Switching one off makes room; switching it back on would go over again
        p8 = Plant.objects.get(company=self.company, code="P8")
        self.assertEqual(self._as(self.admin).patch(f"/api/masters/plants/{p8.pk}/", {"is_active": False}, format="json").status_code, 200)
        self.assertEqual(self._as(self.admin).post("/api/masters/plants/", {"code": "P9", **plant}, format="json").status_code, 201)
        self.assertEqual(self._as(self.admin).patch(f"/api/masters/plants/{p8.pk}/", {"is_active": True}, format="json").status_code, 400)

    def test_user_limit_counts_active_logins_but_not_varintel(self):
        active = User.objects.filter(is_active=True, is_superuser=False).count()
        PlatformLimits.objects.create(max_users=active)
        body = {"username": "extra", "password": GOOD, "roles": [Group.objects.get(name="Purchase").pk]}
        res = self._as(self.office).post("/api/users/", body, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("Varintel", str(res.data))
        self.guard.is_active = False
        self.guard.save()
        res = self._as(self.office).post("/api/users/", body, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        # And switching the guard back on would now go over
        res = self._as(self.office).patch(f"/api/users/{self.guard.pk}/", {"is_active": True}, format="json")
        self.assertEqual(res.status_code, 400)


@override_settings(EINVOICE_PROVIDER="mock")
class PlantSeriesTests(Base):
    def test_a_plant_with_its_own_gstin_gets_its_own_series(self):
        mh = State.objects.get(code="27")
        res = self._as(self.admin).post("/api/masters/plants/", {"code": "PN", "name": "Pune", "gstin": gstin("27", self.company.pan),
                                                                **ADDRESS, "state": mh.pk, "city": "Pune", "pincode": "410501"}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        out = self._as(self.admin).post(f"/api/masters/plants/{res.data['id']}/make-series/").data
        self.assertEqual(sorted(out["made"]), ["PNBJ", "PNCN", "PNDN", "PNGST"])
        self.assertEqual(out["skipped"], [])
        self.assertEqual(NumberSeries.objects.get(company=self.company, code="PNGST").prefix, "PN/26-27/")
        # BJ numbers have 5 digits, so PN/BJ/26-27/ would make 17 characters: the shorter prefix is used
        self.assertEqual(NumberSeries.objects.get(company=self.company, code="PNBJ").prefix, "PNBJ/26-27/")
        made = NumberSeries.objects.filter(company=self.company, gstin=gstin("27", self.company.pan))
        self.assertEqual(sorted(made.values_list("code", flat=True)), sorted(out["made"]))
        self.assertFalse(made.exclude(next_number=1).exists())
        # Running again makes nothing new
        self.assertEqual(self._as(self.admin).post(f"/api/masters/plants/{res.data['id']}/make-series/").data["made"], [])

    def _own_gstin_plant(self, code):
        mh = State.objects.get(code="27")
        res = self._as(self.admin).post("/api/masters/plants/", {"code": code, "name": "Pune", "gstin": gstin("27", self.company.pan),
                                                                **ADDRESS, "state": mh.pk, "city": "Pune", "pincode": "410501"}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        return res.data["id"]

    def test_the_administrator_role_can_make_plant_series(self):
        # The Administrator may add series but not plants: making a plant's series needs only the first
        plant = self._own_gstin_plant("PN")
        self.assertFalse(self.office.has_perm("masters.add_plant"))
        res = self._as(self.office).post(f"/api/masters/plants/{plant}/make-series/")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertTrue(res.data["made"])
        # Someone who may not add series still can't
        self.assertEqual(self._as(self.guard).post(f"/api/masters/plants/{plant}/make-series/").status_code, 403)

    def test_a_plant_code_not_allowed_in_invoice_numbers_makes_no_series(self):
        plant = self._own_gstin_plant("P_1")
        out = self._as(self.admin).post(f"/api/masters/plants/{plant}/make-series/").data
        self.assertEqual(out["made"], [])
        self.assertTrue(out["skipped"])
        self.assertFalse(NumberSeries.objects.filter(company=self.company, code__startswith="P_1").exists())

    def test_a_plant_under_the_company_gstin_uses_the_company_series(self):
        res = self._as(self.admin).post("/api/masters/plants/", {"code": "P2", "name": "Unit 2", **ADDRESS, "state": self.company.state_id}, format="json")
        self.assertEqual(self._as(self.admin).post(f"/api/masters/plants/{res.data['id']}/make-series/").status_code, 400)


class EinvoiceLoginTests(TestCase):
    MAIN_GSTIN = "06AAAAA0000A1Z5"
    PLANT_GSTIN = "27AAAAA0000A1Z1"

    @override_settings(EINVOICE_PROVIDER="sandbox", SANDBOX_IRP_USERNAME="u", SANDBOX_IRP_PASSWORD="p", SANDBOX_IRP_GSTIN="",
                       SANDBOX_IRP_CREDENTIALS={})
    def test_without_a_main_gstin_every_gstin_uses_the_main_login_as_before(self):
        self.assertEqual(irp_login(self.PLANT_GSTIN), ("u", "p"))
        self.assertEqual(irp_login_status(self.PLANT_GSTIN), MAIN)

    @override_settings(EINVOICE_PROVIDER="sandbox", SANDBOX_IRP_USERNAME="u", SANDBOX_IRP_PASSWORD="p", SANDBOX_IRP_GSTIN=MAIN_GSTIN,
                       SANDBOX_IRP_CREDENTIALS={"29AAAAA0000A1Z7": {"username": "k", "password": "q"}})
    def test_with_a_main_gstin_others_need_their_own_login(self):
        self.assertEqual(irp_login(self.MAIN_GSTIN), ("u", "p"))
        self.assertIsNone(irp_login(self.PLANT_GSTIN))
        self.assertEqual(irp_login_status(self.PLANT_GSTIN), MISSING)
        self.assertEqual(irp_login("29AAAAA0000A1Z7"), ("k", "q"))
        self.assertEqual(irp_login_status("29AAAAA0000A1Z7"), OWN)

    @override_settings(EINVOICE_PROVIDER="sandbox", SANDBOX_IRP_USERNAME="main", SANDBOX_IRP_PASSWORD="shared", SANDBOX_IRP_GSTIN="",
                       SANDBOX_IRP_CREDENTIALS={"27AAAAA0000A1Z1": {"username": "plant"}, "29AAAAA0000A1Z7": {"password": "own"}})
    def test_a_partial_own_entry_still_borrows_the_rest_of_the_main_login_as_before(self):
        self.assertEqual(irp_login(self.PLANT_GSTIN), ("plant", "shared"))
        self.assertEqual(irp_login("29AAAAA0000A1Z7"), ("main", "own"))
        with override_settings(SANDBOX_IRP_GSTIN=self.MAIN_GSTIN):
            # Once the main login is tied to its GSTIN, another GSTIN needs both parts of its own
            self.assertIsNone(irp_login(self.PLANT_GSTIN))
            self.assertEqual(irp_login_status(self.PLANT_GSTIN), MISSING)

    @override_settings(EINVOICE_PROVIDER="mock")
    def test_mock_provider_needs_no_login(self):
        self.assertEqual(irp_login_status(self.PLANT_GSTIN), NOT_NEEDED)
