"""STK-04: one item list shared by the organisation's units, each item ticked for the units that use it.

Fixtures are real High Tech rows: CMC NITEM (EM25, 17-Dec-2026, exported with the SELECT in load_cmc_item_units)
and the names those items have in the app's HT1.
"""

import os
import tempfile
from datetime import date
from decimal import Decimal
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase
from rest_framework.test import APIClient

from apps.core.models import Company, CompanyMembership, GroupSettings
from apps.inventory.models import StockMovement
from apps.masters import shared_items
from apps.masters.models import Hsn, HsnRate, Item, ItemGroup, Location, Uom

# NITEM: ITEM_CODE COMP_CD BRANCH1_AYN BRANCH2_AYN - both units (EL and EM), Unit-I only, no tick at all, and one CMC
# item that is not in the app.
ITEM_UNITS = """ITEM_CODE	COMP_CD	BRANCH1_AYN	BRANCH2_AYN
5205600373	EL	1	1
601-1-09385	EM	1	1
051201920aA	EM	1	0
13-V819008-00-10-0	EL	1	0
047801000FA	EM	0	0
107569	EL	0	0
00001	EL	1	1
"""
NAMES = {"5205600373": "ANODIZING HANGER FOR HANDLE BAR", "601-1-09385": "VRSU _ 5GCP , TOP ENCLSRE , ADC12, 877C, PCO",
         "051201920aA": "Towing Eye Znni Coating 0512", "13-V819008-00-10-0": "COATING-HOUSING ASSY COMPONENT: 90-V819008 DESC:",
         "047801000FA": "HOUSING MACHINED", "107569": "PISTON-166 (AFTER IMPREGNATION+ CED COATING)"}


def counts(output):
    return dict(line.rsplit(": ", 1) for line in output.splitlines() if ": " in line and line.rsplit(": ", 1)[1].isdigit())


class SharedItemsTest(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.ht1 = Company.objects.get(code="HT1")
        cls.ht2 = Company.objects.get(code="HT2")
        cls.admin = get_user_model().objects.get(username="admin")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.unit(self.ht1)
        self.dir = tempfile.mkdtemp()
        # HT1's masters for the real items: unit NOS and HSN 998898 (job work), as in the app's HT1.
        self.nos = Uom.objects.get_or_create(company=self.ht1, code="NOS", defaults={"name": "Numbers"})[0]
        self.hsn = Hsn.objects.get_or_create(company=self.ht1, code="998898", defaults={"description": "JOB WORK"})[0]
        HsnRate.objects.get_or_create(hsn=self.hsn, effective_from=date(2017, 7, 1), defaults={"gst_rate": Decimal("18")})

    def unit(self, company):
        self.client.credentials(HTTP_X_COMPANY=str(company.pk))

    def share(self, on=True):
        return self.client.patch("/api/group-settings/", {"shared_item_list": on}, format="json")

    def make(self, code, company=None, **extra):
        company = company or self.ht1
        uom = Uom.objects.get_or_create(company=company, code="NOS", defaults={"name": "Numbers"})[0]
        hsn = Hsn.objects.get_or_create(company=company, code="998898", defaults={"description": "JOB WORK"})[0]
        return Item.objects.create(company=company, code=code, name=extra.pop("name", NAMES.get(code, code)), uom=uom, hsn=hsn, **extra)

    def item_body(self, code, **extra):
        return {"code": code, "name": NAMES.get(code, code), "item_type": "FG", "uom": self.nos.pk, "hsn": self.hsn.pk, **extra}

    # --- the setting ---------------------------------------------------------------------------------------------

    def test_default_is_separate_lists(self):
        data = self.client.get("/api/group-settings/").json()
        self.assertFalse(data["shared_item_list"])
        self.assertEqual([u["code"] for u in data["units"]][:2], ["HT1", "HT2"])
        # Separate lists: the same code may be two different items in two units, and nothing is copied.
        self.make("5205600373")
        self.make("5205600373", self.ht2, name="SOMETHING ELSE")
        r = self.client.post("/api/masters/items/", self.item_body("601-1-09385", units=[self.ht1.pk, self.ht2.pk]), format="json")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(r.json()["units"], [self.ht1.pk])
        self.assertFalse(Item.objects.filter(company=self.ht2, code="601-1-09385").exists())

    def test_switch_refused_with_list_while_a_code_means_two_items(self):
        self.make("5205600373")
        self.make("5205600373", self.ht2, name="SOMETHING ELSE")
        self.make("601-1-09385")
        self.make("601-1-09385", self.ht2)  # same item in both units: fine
        r = self.share()
        self.assertEqual(r.status_code, 400)
        self.assertEqual(r.json()["conflicts"], [{"code": "5205600373", "units": ["HT1", "HT2"], "fields": ["name"],
                                                   "names": ["ANODIZING HANGER FOR HANDLE BAR", "SOMETHING ELSE"]}])
        self.assertFalse(GroupSettings.get().shared_item_list)
        Item.objects.filter(company=self.ht2, code="5205600373").update(name=NAMES["5205600373"])
        self.assertEqual(self.share().status_code, 200)
        self.assertTrue(GroupSettings.get().shared_item_list)
        # The two rows are now one shared item ticked for both units, each keeping its own row (and history).
        row = self.client.get("/api/masters/items/", {"search": "601-1-09385"}).json()["results"][0]
        self.assertEqual(row["units"], [self.ht1.pk, self.ht2.pk])

    def test_items_without_a_code_are_never_linked(self):
        """An item with no code (one CMC item came in so) is linked to nothing: saving it leaves the other units'
        code-less items alone, and it can't be ticked for another unit until it has a code."""
        self.assertEqual(self.share().status_code, 200)
        mine = self.make("", name="CMC ITEM WITH NO CODE")
        theirs = self.make("", self.ht2, name="OTHER UNIT'S ITEM WITH NO CODE")
        self.assertEqual(shared_items.conflicts(), [])
        r = self.client.patch(f"/api/masters/items/{mine.pk}/", {"name": "RENAMED IN HT1"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["units"], [self.ht1.pk])
        theirs.refresh_from_db()
        self.assertEqual(theirs.name, "OTHER UNIT'S ITEM WITH NO CODE")
        r = self.client.patch(f"/api/masters/items/{mine.pk}/", {"units": [self.ht1.pk, self.ht2.pk]}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("code", str(r.json()))
        self.assertEqual(Item.objects.filter(company=self.ht2, code="").count(), 1)

    def test_only_settings_admins_switch(self):
        clerk = get_user_model().objects.create_user("clerk-stk04", password="x")
        CompanyMembership.objects.create(user=clerk, company=self.ht1, is_default=True)
        self.client.force_authenticate(clerk)
        self.assertEqual(self.client.get("/api/group-settings/").status_code, 200)
        self.assertEqual(self.share().status_code, 403)

    # --- ticks on the item ---------------------------------------------------------------------------------------

    def test_tick_second_unit_copies_item_with_that_units_masters(self):
        self.share()
        group = ItemGroup.objects.create(company=self.ht1, code="JW01", name="JOB WORK ITEM")
        loc = Location.objects.filter(company=self.ht1).first()
        body = self.item_body("5205600373", group=group.pk, reorder_level="50", store_location=loc.pk if loc else None,
                              units=[self.ht1.pk, self.ht2.pk], sale_rate="12.5")
        r = self.client.post("/api/masters/items/", body, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(r.json()["units"], [self.ht1.pk, self.ht2.pk])
        copy = Item.objects.get(company=self.ht2, code="5205600373")
        self.assertEqual((copy.name, copy.sale_rate, copy.uom.company_id, copy.hsn.company_id, copy.group.company_id),
                         (NAMES["5205600373"], Decimal("12.5"), self.ht2.pk, self.ht2.pk, self.ht2.pk))
        self.assertEqual(copy.hsn.rates.get().gst_rate, Decimal("18"))  # HSN copied with its rates
        self.assertEqual((copy.reorder_level, copy.store_location_id), (0, None))  # the unit's own settings start empty

        # Changing it in HT2 changes HT1's row too, but not HT1's own settings.
        self.unit(self.ht2)
        r = self.client.patch(f"/api/masters/items/{copy.pk}/", {"name": "ANODIZING HANGER", "reorder_level": "5"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        mine = Item.objects.get(company=self.ht1, code="5205600373")
        self.assertEqual((mine.name, mine.reorder_level), ("ANODIZING HANGER", Decimal("50")))
        # A new code changes it in every unit.
        r = self.client.patch(f"/api/masters/items/{copy.pk}/", {"code": "5205600373-A"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(Item.objects.get(pk=mine.pk).code, "5205600373-A")

    def test_lookups_in_a_unit_show_only_items_ticked_for_it(self):
        self.share()
        self.client.post("/api/masters/items/", self.item_body("601-1-09385", units=[self.ht1.pk, self.ht2.pk]), format="json")
        self.client.post("/api/masters/items/", self.item_body("051201920aA"), format="json")  # Unit-I only
        self.unit(self.ht2)
        codes = {r["code"] for r in self.client.get("/api/masters/items/", {"page_size": 500}).json()["results"]}
        self.assertIn("601-1-09385", codes)
        self.assertNotIn("051201920aA", codes)
        # The item list's filter: items of this unit ticked (or not) for another unit.
        self.unit(self.ht1)
        both = {r["code"] for r in self.client.get("/api/masters/items/", {"in_unit": self.ht2.pk, "page_size": 500}).json()["results"]}
        only = {r["code"] for r in self.client.get("/api/masters/items/", {"not_in_unit": self.ht2.pk, "page_size": 500}).json()["results"]}
        self.assertIn("601-1-09385", both)
        self.assertNotIn("051201920aA", both)
        self.assertIn("051201920aA", only)
        # The same through the list's Units column filter.
        grid = {r["code"] for r in self.client.get("/api/masters/items/", {"f_units": f"!{self.ht2.pk}", "page_size": 500}).json()["results"]}
        self.assertEqual(grid, only)

    def test_untick_only_while_the_unit_has_no_entries(self):
        self.share()
        r = self.client.post("/api/masters/items/", self.item_body("601-1-09385", units=[self.ht1.pk, self.ht2.pk]), format="json")
        item = r.json()["id"]
        copy = Item.objects.get(company=self.ht2, code="601-1-09385")
        loc = Location.objects.filter(company=self.ht2).first() or Location.objects.create(company=self.ht2, code="ST", name="Store")
        move = StockMovement.objects.create(company=self.ht2, item=copy, location=loc, date=date(2026, 12, 1), qty_in=10)
        r = self.client.patch(f"/api/masters/items/{item}/", {"units": [self.ht1.pk]}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("HT2 already has entries", r.json()["detail"])
        self.assertTrue(Item.objects.filter(pk=copy.pk).exists())
        # Its unit can't change either while HT2 holds stock of it.
        other = Uom.objects.get_or_create(company=self.ht1, code="KGS", defaults={"name": "Kilograms", "gst_uqc": "KGS"})[0]
        r = self.client.patch(f"/api/masters/items/{item}/", {"uom": other.pk}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertEqual(Item.objects.get(pk=item).uom_id, self.nos.pk)
        move.delete()
        r = self.client.patch(f"/api/masters/items/{item}/", {"units": [self.ht1.pk]}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["units"], [self.ht1.pk])
        self.assertFalse(Item.objects.filter(pk=copy.pk).exists())

    def test_new_code_of_another_units_item_is_refused(self):
        self.share()
        self.make("051201920aA")
        self.unit(self.ht2)
        Uom.objects.get_or_create(company=self.ht2, code="NOS", defaults={"name": "Numbers"})
        hsn2 = Hsn.objects.get_or_create(company=self.ht2, code="998898", defaults={"description": "JOB WORK"})[0]
        body = {**self.item_body("051201920aA"), "uom": Uom.objects.get(company=self.ht2, code="NOS").pk, "hsn": hsn2.pk}
        r = self.client.post("/api/masters/items/", body, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("already in the shared item list (HT1)", r.json()["code"][0])

    def test_group_numbers_run_across_units(self):
        self.share()
        con1 = ItemGroup.objects.create(company=self.ht1, code="CON", name="CONSUMABLES", code_prefix="CON", prefix_digits=4)
        con2 = ItemGroup.objects.create(company=self.ht2, code="CON", name="CONSUMABLES", code_prefix="CON", prefix_digits=4)
        self.make("CON0001")
        self.make("CON0002", self.ht2)
        self.assertEqual(con1.next_code(), "CON0003")
        self.assertEqual(con2.next_code(), "CON0003")

    def test_switch_off_keeps_every_units_rows(self):
        self.share()
        self.client.post("/api/masters/items/", self.item_body("601-1-09385", units=[self.ht1.pk, self.ht2.pk]), format="json")
        self.assertEqual(self.share(False).status_code, 200)
        self.assertEqual(Item.objects.filter(code="601-1-09385").count(), 2)
        mine = Item.objects.get(company=self.ht1, code="601-1-09385")
        self.client.patch(f"/api/masters/items/{mine.pk}/", {"name": "HT1 ONLY NAME"}, format="json")
        self.assertEqual(Item.objects.get(company=self.ht2, code="601-1-09385").name, NAMES["601-1-09385"])

    # --- the CMC loader ------------------------------------------------------------------------------------------

    def run_loader(self, **kwargs):
        with open(os.path.join(self.dir, "item_units.tsv"), "w") as fh:
            fh.write(ITEM_UNITS)
        out = StringIO()
        call_command("load_cmc_item_units", dir=self.dir, stdout=out, **kwargs)
        return counts(out.getvalue())

    def test_loader_ticks_units_from_cmc(self):
        for code in NAMES:
            self.make(code)
        with self.assertRaises(CommandError):
            self.run_loader()  # the list isn't shared yet
        dry = self.run_loader(share=True, dry_run=True)
        self.assertEqual(dry["ticked for Unit-II (HT2): copied"], "2")
        self.assertFalse(GroupSettings.get().shared_item_list)
        self.assertFalse(Item.objects.filter(company=self.ht2, code__in=NAMES).exists())

        first = self.run_loader(share=True)
        self.assertEqual(first["item list switched to shared"], "1")
        self.assertEqual(first["CMC items in the file"], "7")
        self.assertEqual(first["CMC items not in the app"], "1")  # 00001
        self.assertEqual(first["ticked for Unit-II (HT2): copied"], "2")  # 5205600373, 601-1-09385
        self.assertEqual(first["already ticked for Unit-I (HT1)"], "4")
        self.assertEqual(first["no tick in CMC: left as they are"], "2")  # 047801000FA, 107569 stay in HT1
        self.assertEqual(set(Item.objects.filter(company=self.ht2, code__in=NAMES).values_list("code", flat=True)),
                         {"5205600373", "601-1-09385"})
        self.assertEqual(Item.objects.filter(company=self.ht1, code__in=NAMES).count(), 6)

        again = self.run_loader()
        self.assertNotIn("ticked for Unit-II (HT2): copied", again)
        self.assertEqual(again["already ticked for Unit-II (HT2)"], "2")

    def test_loader_unticks_unit_cmc_does_not_use_unless_it_has_entries(self):
        # Made-up rows: CMC has no item ticked for Unit-II only, but the loader must handle one.
        a, b = self.make("5205600373"), self.make("601-1-09385")
        loc = Location.objects.filter(company=self.ht1).first() or Location.objects.create(company=self.ht1, code="ST", name="Store")
        StockMovement.objects.create(company=self.ht1, item=b, location=loc, date=date(2026, 12, 1), qty_in=1)
        global ITEM_UNITS
        saved = ITEM_UNITS
        ITEM_UNITS = "ITEM_CODE\tCOMP_CD\tBRANCH1_AYN\tBRANCH2_AYN\n5205600373\tEL\t0\t1\n601-1-09385\tEM\t0\t1\n"
        try:
            out = self.run_loader(share=True)
        finally:
            ITEM_UNITS = saved
        self.assertEqual(out["ticked for Unit-II (HT2): copied"], "2")
        self.assertEqual(out["unticked for Unit-I (HT1)"], "1")
        self.assertEqual(out["not ticked for Unit-I in CMC, kept: HT1 has entries"], "1")
        self.assertFalse(Item.objects.filter(pk=a.pk).exists())
        self.assertTrue(Item.objects.filter(pk=b.pk).exists())
        self.assertEqual(shared_items.units_of(["5205600373"]), {"5205600373": [self.ht2.pk]})
