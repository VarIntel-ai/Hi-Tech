"""Tick each item for the units CMC uses it in (NITEM BRANCH1_AYN = Unit-I, BRANCH2_AYN = Unit-II) - STK-04.

    python manage.py load_cmc_item_units --dir D [--unit1 HT1] [--unit2 HT2] [--share] [--dry-run]

Export (tab separated, header row) from High Tech's CMC database EM25:

    item_units.tsv
        SELECT RTRIM(ITEM_CODE), COMP_CD, CAST(ISNULL(BRANCH1_AYN,0) AS int), CAST(ISNULL(BRANCH2_AYN,0) AS int)
        FROM NITEM WHERE COMP_CD IN ('EM','EL') ORDER BY ITEM_CODE
        -- header: ITEM_CODE COMP_CD BRANCH1_AYN BRANCH2_AYN

Needs the organisation's shared item list (Group settings), or --share to switch it on first (refused, with the
list, if a code means different items in different units).

What it does, for each CMC item that is in the app (in either unit), matched on code:
- ticked for a unit in CMC and not in the app -> ticked: that unit gets its copy of the item (unit, HSN and group
  matched by code there, copied over when missing).
- CMC ticks only the other unit -> unticked here, but only when this unit has no entries for the item; otherwise it
  stays and is counted.
- no tick at all in CMC -> left as it is. CMC's ticks are not a full record: on 17-Dec-2026, 795 of HT1's items had
  neither tick, and items with no tick carry most of High Tech's bill lines this year (38,089 BILLDATA lines since
  1-Apr-2025), so "no tick" can't mean "not used".
CMC items not in the app are not created here (item loads are elsewhere). Running it again changes nothing.
"""
import os
from collections import Counter

from django.core.exceptions import ValidationError
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from apps.core.tsv import read_tsv
from apps.masters import shared_items
from apps.masters.models import Item

from .load_cmc_hsn_rates import find_company


def flag(value):
    return str(value).strip() in ("1", "True", "true")


class DryRun(Exception):
    pass


class Command(BaseCommand):
    help = "Tick items for High Tech's units from CMC NITEM BRANCH1_AYN / BRANCH2_AYN (shared item list)."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with item_units.tsv")
        parser.add_argument("--unit1", default="HT1", help="App unit for CMC's Unit-I (BRANCH1_AYN)")
        parser.add_argument("--unit2", default="HT2", help="App unit for CMC's Unit-II (BRANCH2_AYN)")
        parser.add_argument("--share", action="store_true", help="Switch the organisation to one shared item list first")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        rows = read_tsv(os.path.join(opts["dir"], "item_units.tsv"), "ITEM_CODE", "BRANCH1_AYN", "BRANCH2_AYN")
        units = [find_company(opts["unit1"]), find_company(opts["unit2"])]
        stats = Counter()
        try:
            with transaction.atomic():
                if not shared_items.is_shared():
                    if not opts["share"]:
                        raise CommandError("The item list is not shared yet: switch it on in Group settings, or add --share.")
                    try:
                        shared_items.switch(True)
                    except shared_items.SharedListConflicts as exc:
                        for c in exc.found[:50]:
                            self.stdout.write(f"  {c['code']}: {', '.join(c['units'])} differ in {', '.join(c['fields'])}")
                        raise CommandError(exc.messages[0])
                    stats["item list switched to shared"] = 1
                self._load(rows, units, stats)
                if opts["dry_run"]:
                    raise DryRun()
        except DryRun:
            self.stdout.write("Dry run: nothing written.")
        for key, value in stats.items():
            self.stdout.write(f"{key}: {value}")

    def _load(self, rows, units, stats):
        cmc = {}
        for r in rows:
            cmc.setdefault(r["ITEM_CODE"], (flag(r["BRANCH1_AYN"]), flag(r["BRANCH2_AYN"])))
        stats["CMC items in the file"] = len(cmc)
        rows_by_code = {}
        for item in Item.objects.filter(company__in=units).select_related("company", "uom", "hsn", "group__parent"):
            rows_by_code.setdefault(item.code, {})[item.company_id] = item
        stats["CMC items not in the app"] = sum(1 for code in cmc if code not in rows_by_code)
        stats["app items not in CMC"] = sum(1 for code in rows_by_code if code not in cmc)
        for code in sorted(set(cmc) & set(rows_by_code)):
            ticks, have = cmc[code], rows_by_code[code]
            if not any(ticks):
                stats["no tick in CMC: left as they are"] += 1
                continue
            source = next(iter(have.values()))
            names = {units[0].pk: "Unit-I", units[1].pk: "Unit-II"}
            for unit, wanted in zip(units, ticks):
                if wanted and unit.pk not in have:
                    have[unit.pk] = shared_items.copy_to_unit(source, unit)
                    stats[f"ticked for {names[unit.pk]} ({unit.code}): copied"] += 1
                elif wanted:
                    stats[f"already ticked for {names[unit.pk]} ({unit.code})"] += 1
            # Then the units CMC does not tick (one tick is always left, from above).
            for unit, wanted in zip(units, ticks):
                row = have.get(unit.pk)
                if wanted or row is None:
                    continue
                try:
                    shared_items.remove_from_unit(row)
                    stats[f"unticked for {names[unit.pk]} ({unit.code})"] += 1
                except ValidationError:
                    stats[f"not ticked for {names[unit.pk]} in CMC, kept: {unit.code} has entries"] += 1
