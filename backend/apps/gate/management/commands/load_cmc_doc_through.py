"""Load "Doc. Through" (CMC GPMAS.DOCU_T) onto NRGP challans already in the app.

    python manage.py load_cmc_doc_through --dir D [--company HT1] [--dry-run]

CMC has the column on every bill table too (BILLMAS, BILLMAS_DC, ...), but High Tech never filled it on a bill, so only
NRGPs carry values. Export from EM25 (tab separated, header row):

  doc_through.tsv  SR_CODE CC_NO T_DATE DOCU_T
      SELECT RTRIM(SR_CODE), RTRIM(CC_NO), CONVERT(char(10),T_DATE,23), RTRIM(DOCU_T) FROM GPMAS
      WHERE COMP_CD='EM' AND ISNULL(RTRIM(DOCU_T),'')<>'' ORDER BY GPID

A challan is found by series and number ("NG/26-27/1221", or the number padded to four digits). The value is written
whatever the challan's status, since it is only text; one already holding a different value is left alone and listed.
Running it again changes nothing.
"""
from collections import Counter

from django.core.management.base import BaseCommand
from django.db import transaction

from ...cmc_import import company_from, day, fy_label, read, text
from ...models import NrgpChallan


class Command(BaseCommand):
    help = "Load CMC's Doc. Through (GPMAS.DOCU_T) onto NRGP challans."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True)
        parser.add_argument("--company")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        company = company_from(opts)
        stats, notes = Counter(), []
        app = {c.number: c for c in NrgpChallan.objects.filter(company=company)}
        with transaction.atomic():
            for f in read(opts["dir"], "doc_through.tsv"):
                series, cc, on, value = text(f[0]), text(f[1]), day(f[2]), text(f[3])[:100]
                stats["CMC challans with a value"] += 1
                challan = next((app[n] for n in (f"{series}/{fy_label(on)}/{cc}", f"{series}/{fy_label(on)}/{cc.zfill(4)}")
                                if n in app), None)
                if challan is None:
                    stats["not in the app"] += 1
                    continue
                if challan.doc_through == value:
                    stats["already as CMC"] += 1
                    continue
                if challan.doc_through:
                    notes.append(f"{challan.number}: app has '{challan.doc_through}', CMC '{value}': left alone")
                    stats["different, left alone"] += 1
                    continue
                challan.doc_through = value
                challan.save(update_fields=["doc_through"])
                stats["set"] += 1
            if opts["dry_run"]:
                transaction.set_rollback(True)
        for key in sorted(stats):
            self.stdout.write(f"{key}: {stats[key]}")
        for note in notes:
            self.stdout.write(note)
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")
