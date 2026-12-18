"""load_cmc_item_stores: each item's own store and rack from CMC NITEM L_CODE / RACK_CODE, so receipt lines start there.
Fixture rows are real High Tech NITEM rows (EM25, 18-Dec-2026): 210 of the 213 April 2026 receipt lines were STR.
"""
import os
import tempfile
from io import StringIO

from django.core.management import call_command
from django.test import TestCase

from apps.core.models import Company
from apps.masters.models import Hsn, Item, Location, Rack, Uom

NITEM = """ITEM_CODE	L_CODE	RACK_CODE
RWS0016	STR	STR
RWS0694	ADM	
RWS0026	STR	ZZ9
RWS9999	STR	STR
RWS0451		
RWS0027	XYZ	
"""


class ItemStoreLoaderTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.ht1 = Company.objects.get(code="HT1")

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        with open(os.path.join(self.dir, "item_stores.tsv"), "w") as fh:
            fh.write(NITEM)
        self.str = Location.objects.get_or_create(company=self.ht1, code="STR", defaults={"name": "Store"})[0]
        self.adm = Location.objects.get_or_create(company=self.ht1, code="ADM", defaults={"name": "Admin"})[0]
        self.rack = Rack.objects.get_or_create(company=self.ht1, location=self.str, code="STR")[0]
        uom = Uom.objects.get_or_create(company=self.ht1, code="NOS", defaults={"name": "Numbers"})[0]
        hsn = Hsn.objects.get_or_create(company=self.ht1, code="998898", defaults={"description": "JOB WORK"})[0]
        for code in ("RWS0016", "RWS0694", "RWS0026", "RWS0451", "RWS0027"):
            Item.objects.create(company=self.ht1, code=code, name=code, uom=uom, hsn=hsn)

    def run_loader(self, **kw):
        out = StringIO()
        call_command("load_cmc_item_stores", dir=self.dir, unit="HT1", stdout=out, **kw)
        return out.getvalue()

    def item(self, code):
        return Item.objects.get(company=self.ht1, code=code)

    def test_sets_store_and_rack(self):
        out = self.run_loader()
        self.assertEqual((self.item("RWS0016").store_location, self.item("RWS0016").store_rack), (self.str, self.rack))
        self.assertEqual((self.item("RWS0694").store_location, self.item("RWS0694").store_rack), (self.adm, None))
        self.assertEqual(self.item("RWS0026").store_location, self.str)  # store set, unknown rack counted
        self.assertIn("rack ZZ9 not in store STR: 1", out)
        self.assertIsNone(self.item("RWS0451").store_location)
        self.assertIn("no store in CMC: 1", out)
        self.assertIsNone(self.item("RWS0027").store_location)
        self.assertIn("store XYZ not in the unit: 1", out)
        self.assertIn("not in the app: 1", out)

    def test_dry_run_and_rerun_change_nothing(self):
        self.run_loader(dry_run=True)
        self.assertIsNone(self.item("RWS0016").store_location)
        self.run_loader()
        out = self.run_loader()
        self.assertIn("store already set (kept): 3", out)

    def test_keeps_a_store_set_in_the_app_unless_overwrite(self):
        item = self.item("RWS0016"); item.store_location = self.adm; item.save()
        self.run_loader()
        self.assertEqual(self.item("RWS0016").store_location, self.adm)
        self.run_loader(overwrite=True)
        self.assertEqual(self.item("RWS0016").store_location, self.str)
