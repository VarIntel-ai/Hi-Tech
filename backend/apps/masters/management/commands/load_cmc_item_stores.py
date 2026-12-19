"""Each item's own store and rack from CMC's item master (NITEM L_CODE / RACK_CODE).

    python manage.py load_cmc_item_stores --dir D [--unit HT1] [--overwrite] [--dry-run]

Export (tab separated, header row) from High Tech's CMC database EM25:

    item_stores.tsv
        SELECT RTRIM(ITEM_CODE), RTRIM(ISNULL(L_CODE,'')), RTRIM(ISNULL(RACK_CODE,'')) FROM NITEM WHERE COMP_CD='EM'
        -- header: ITEM_CODE L_CODE RACK_CODE

Receipts start each line in the item's own store and rack. Without them every purchase receipt line started in the
first store of the list (ADM) and had to be changed by hand: 210 of the 213 April 2026 lines are STR in CMC.

Only items that are in the app and have no store yet are filled (--overwrite replaces a store already set). A store
or rack code the unit doesn't have is counted, not created. Running it again changes nothing.
"""
import os
from collections import Counter

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.core.tsv import read_tsv
from apps.masters.models import Item, Location, Rack

from .load_cmc_hsn_rates import find_company


class DryRun(Exception):
    pass


class Command(BaseCommand):
    help = "Set each item's own store and rack from CMC NITEM L_CODE / RACK_CODE."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with item_stores.tsv")
        parser.add_argument("--unit", default="HT1", help="App unit (company code or id)")
        parser.add_argument("--overwrite", action="store_true", help="Replace a store already set on the item")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        rows = read_tsv(os.path.join(opts["dir"], "item_stores.tsv"), "ITEM_CODE", "L_CODE", "RACK_CODE")
        unit = find_company(opts["unit"])
        stats = Counter()
        try:
            with transaction.atomic():
                self._load(rows, unit, opts["overwrite"], stats)
                if opts["dry_run"]:
                    raise DryRun()
        except DryRun:
            self.stdout.write("Dry run: nothing written.")
        for key, value in sorted(stats.items()):
            self.stdout.write(f"{key}: {value}")

    def _load(self, rows, unit, overwrite, stats):
        stores = {loc.code.upper(): loc for loc in Location.objects.filter(company=unit)}
        racks = {(r.location_id, r.code.upper()): r for r in Rack.objects.filter(company=unit)}
        items = {i.code.upper(): i for i in Item.objects.filter(company=unit)}
        for row in rows:
            item = items.get(row["ITEM_CODE"].upper())
            code = row["L_CODE"].upper()
            if item is None:
                stats["not in the app"] += 1
                continue
            if not code:
                stats["no store in CMC"] += 1
                continue
            if item.store_location_id and not overwrite:
                stats["store already set (kept)"] += 1
                continue
            store = stores.get(code)
            if store is None:
                stats[f"store {code} not in the unit"] += 1
                continue
            rack = racks.get((store.pk, row["RACK_CODE"].upper())) if row["RACK_CODE"] else None
            if row["RACK_CODE"] and rack is None:
                stats[f"rack {row['RACK_CODE']} not in store {code}"] += 1
            item.store_location, item.store_rack = store, rack
            item.save(update_fields=["store_location", "store_rack"])
            stats[f"store set to {code}"] += 1
