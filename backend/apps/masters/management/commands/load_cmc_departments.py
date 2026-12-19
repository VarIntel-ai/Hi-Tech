"""Load CMC's departments (DEPART) and each item's owning department (NITEM.D_CODE) (STK-05).

CMC has 8 departments (AC01 ACCOUNTS, PR01 PURCHASE DEPARTMENT, QA01 QUALITY ASSURANCE, SA01 DISPATCH & MARKETING,
ST01 STORE DEPARTMENT, U1..U3 UNIT 1..3); of High Tech's items (COMP_CD 'EM') 238 belong to ST01 and 1 to AC01.
Requisitions (REQMAS) and returnable issues (MIMAS) name a department too, so run this before
load_cmc_issue_requisitions and convert_cmc_returnable_issues. A department code an item names that DEPART lacks is
made with the code as its name. An item that already has a department keeps it. A second run changes nothing.

Files in --dir (tab separated, first row = header), exported from EM25:

  departments.tsv       D_CODE D_NAME
      SELECT RTRIM(D_CODE), RTRIM(D_NAME) FROM DEPART ORDER BY D_CODE

  item_departments.tsv  ITEM_CODE D_CODE
      SELECT RTRIM(ITEM_CODE), RTRIM(D_CODE) FROM NITEM WHERE COMP_CD='EM' AND D_CODE IS NOT NULL ORDER BY ITEM_CODE

Run with --dry-run first.
"""

from collections import Counter

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.gate.cmc_import import ItemFinder, company_from, read, text
from apps.masters.models import Department, Item


class Command(BaseCommand):
    help = "Load CMC departments (DEPART) and items' departments (NITEM.D_CODE)."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with departments.tsv and item_departments.tsv")
        parser.add_argument("--company", default="", help="Company code, e.g. HT1")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        company = company_from(opts)
        stats = Counter()
        with transaction.atomic():
            depts = {d.code: d for d in Department.objects.filter(company=company)}
            for f in read(opts["dir"], "departments.tsv"):
                code, name = text(f[0]).upper()[:10], text(f[1] if len(f) > 1 else "")[:60]
                if not code:
                    continue
                if code in depts:
                    stats["departments already in the app"] += 1
                    continue
                depts[code] = Department.objects.create(company=company, code=code, name=name or code)
                stats["departments added"] += 1
            items = ItemFinder(company)
            for f in read(opts["dir"], "item_departments.tsv", required=False):
                item, code = items.get(f[0]), text(f[1] if len(f) > 1 else "").upper()[:10]
                if not code:
                    continue
                if item is None:
                    stats["items not in the app"] += 1
                    continue
                if code not in depts:
                    depts[code] = Department.objects.create(company=company, code=code, name=code)
                    stats[f"departments added from items only ({code})"] += 1
                if item.department_id:
                    stats["items already with a department"] += 1
                    continue
                Item.objects.filter(pk=item.pk).update(department=depts[code])
                item.department_id = depts[code].pk
                stats[f"items given department {code}"] += 1
            if opts["dry_run"]:
                transaction.set_rollback(True)
        for key in sorted(stats):
            self.stdout.write(f"{key}: {stats[key]}")
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")
