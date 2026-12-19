"""Load CMC's item groups (NSGroup) and put every item in its group (NITEM.SG_CODE) - STK-03.

    python manage.py load_cmc_item_groups --dir D --company HT1 [--dry-run]

Exports (tab separated, header row) from High Tech's CMC database EM25:

    item_groups.tsv
        SELECT RTRIM(G_CODE), RTRIM(G_NAME), ISNULL(RSF_CODE,''), CAST(ISNULL(I_YN,0) AS int), ISNULL(PRE_FIX,''),
               ISNULL(F_NOD,0), CAST(ISNULL(PRE_CH,0) AS int), CAST(ISNULL(INSPREQ,0) AS int), ISNULL(RTRIM(P_G_CODE),''),
               ISNULL(P_S,'')
        FROM NSGroup ORDER BY G_CODE
        -- header: G_CODE G_NAME RSF_CODE I_YN PRE_FIX F_NOD PRE_CH INSPREQ P_G_CODE P_S

    item_group_links.tsv
        SELECT RTRIM(ITEM_CODE), COMP_CD, ISNULL(RTRIM(SG_CODE),''), ISNULL(RTRIM(G_CODE),''), CAST(ISNULL(INSPREQ,0) AS int)
        FROM NITEM WHERE COMP_CD IN ('EM','EL') ORDER BY ITEM_CODE, COMP_CD
        -- header: ITEM_CODE COMP_CD SG_CODE G_CODE INSPREQ

How CMC's columns become an ItemGroup (checked on its items, 17-Dec-2026):
- P_G_CODE = the main group (P_S is 'P' for a main group, 'S' for a sub-group under one; not purchase / sale).
- PRE_FIX + F_NOD = the code prefix and its digits. PRE_CH = put the first letter of the item's name after the
  prefix: F&FD001..F&FD004 are the F & F items whose names start with D; without it CON0001, CON0002...
- INSPREQ -> needs_inspection, I_YN -> is_stocked: what a NEW item of the group starts with. Items already in the
  app keep their own flags (most CMC items predate the groups, set up in Apr 2026, and differ from them).
- The group's purchase ledger (AC_CODE) is not taken: most are 'CANCEL'.

NSGroup is shared by CMC's companies, so all its groups go to --company. High Tech's items in the app came from both
NITEM company codes EM and EL (no code is in both); an item code in both takes EM's group. An item goes in its
SG_CODE (the sub-group), or its G_CODE when SG_CODE is empty. Items are matched on code; running it again changes
nothing.
"""
import os
from collections import Counter

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.core.tsv import read_tsv
from apps.masters.models import Item, ItemGroup

from .load_cmc_hsn_rates import find_company


def flag(value):
    return str(value).strip() in ("1", "True", "true")


class Command(BaseCommand):
    help = "Load CMC item groups (NSGroup) and each item's group (NITEM.SG_CODE)."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with item_groups.tsv and item_group_links.tsv")
        parser.add_argument("--company", required=True, help="Company code, e.g. HT1")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        company = find_company(opts["company"])
        groups = read_tsv(os.path.join(opts["dir"], "item_groups.tsv"),
                          "G_CODE", "G_NAME", "I_YN", "PRE_FIX", "F_NOD", "PRE_CH", "INSPREQ", "P_G_CODE")
        links = read_tsv(os.path.join(opts["dir"], "item_group_links.tsv"), "ITEM_CODE", "COMP_CD", "SG_CODE", "G_CODE")
        stats = Counter()
        with transaction.atomic():
            by_code = self._groups(company, groups, stats)
            self._items(company, links, by_code, stats)
            if opts["dry_run"]:
                transaction.set_rollback(True)
        for key in ("groups in the file", "groups added", "groups changed", "groups already as CMC",
                    "items in the file", "items put in their group", "items already in their group",
                    "app items not in CMC", "CMC items not in the app", "CMC items with no group"):
            self.stdout.write(f"{key}: {stats[key]}")
        for key in sorted(k for k in stats if k.startswith("unknown group")):
            self.stdout.write(f"{key}: {stats[key]}")
        for key in sorted(k for k in stats if k.startswith("items in ")):
            self.stdout.write(f"{key}: {stats[key]}")
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")

    def _groups(self, company, rows, stats):
        existing = {g.code: g for g in ItemGroup.objects.filter(company=company)}
        wanted = {}
        for r in rows:
            digits = int(float(r["F_NOD"] or 0))
            wanted[r["G_CODE"]] = {
                "name": r["G_NAME"][:80] or r["G_CODE"],
                "code_prefix": r["PRE_FIX"].strip().upper()[:10],
                "prefix_digits": digits if digits > 0 else 4,
                "prefix_name_letter": flag(r["PRE_CH"]),
                "needs_inspection": flag(r["INSPREQ"]),
                "is_stocked": flag(r["I_YN"]),
            }
        stats["groups in the file"] = len(wanted)
        added, changed = set(), set()
        for code, values in wanted.items():
            group = existing.get(code)
            if group is None:
                existing[code] = ItemGroup.objects.create(company=company, code=code, **values)
                added.add(code)
                continue
            diff = {k: v for k, v in values.items() if getattr(group, k) != v}
            if diff:
                for k, v in diff.items():
                    setattr(group, k, v)
                group.save(update_fields=[*diff, "updated_at"])
                changed.add(code)
        # Main groups once every group exists (a sub-group may come before its main group in the file).
        for r in rows:
            group = existing[r["G_CODE"]]
            parent = existing.get(r["P_G_CODE"]) if r["P_G_CODE"] else None
            if r["P_G_CODE"] and parent is None:
                stats[f"unknown group {r['P_G_CODE']} (main group of {r['G_CODE']})"] += 1
            if parent is not None and parent.pk == group.pk:
                parent = None
            if group.parent_id != getattr(parent, "pk", None):
                group.parent = parent
                group.save(update_fields=["parent", "updated_at"])
                changed.add(group.code)
        stats["groups added"] = len(added)
        stats["groups changed"] = len(changed - added)
        stats["groups already as CMC"] = len(wanted) - len(added) - len(changed - added)
        return existing

    def _items(self, company, rows, groups, stats):
        cmc = {}
        for r in rows:
            code = r["ITEM_CODE"]
            if code in cmc and cmc[code]["COMP_CD"] == "EM":
                continue  # EM's row wins over EL's
            cmc[code] = r
        stats["items in the file"] = len(cmc)
        items = {i.code: i for i in Item.objects.filter(company=company).only("id", "code", "group_id")}
        stats["CMC items not in the app"] = len(set(cmc) - set(items))
        stats["app items not in CMC"] = len(set(items) - set(cmc))
        move = {}
        for code, item in items.items():
            r = cmc.get(code)
            if r is None:
                continue
            gcode = r["SG_CODE"] or r["G_CODE"]
            if not gcode:
                stats["CMC items with no group"] += 1
                continue
            group = groups.get(gcode)
            if group is None:
                stats[f"unknown group {gcode} (items)"] += 1
                continue
            stats[f"items in {gcode}"] += 1
            if item.group_id == group.pk:
                stats["items already in their group"] += 1
            else:
                move.setdefault(group.pk, []).append(item.pk)
                stats["items put in their group"] += 1
        for group_id, ids in move.items():
            Item.objects.filter(pk__in=ids).update(group_id=group_id)
