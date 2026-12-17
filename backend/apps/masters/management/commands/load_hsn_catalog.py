"""Load the official GST HSN / SAC list into masters.HsnCatalog (STK-06).

    python manage.py load_hsn_catalog [--file hsn_catalog.tsv] [--if-empty] [--dry-run]

Without --file it loads the list kept with the app (apps/masters/data/hsn_catalog.tsv.gz: 17,527 rows, of which
17,525 are 4, 6 or 8-digit codes), exported from CMC's MASTER_HSN (the same in every CMC database) with:

    hsn_catalog.tsv  (tab separated, header row)
        SELECT HSN_CODE, REPLACE(REPLACE(REPLACE(RTRIM(LTRIM(HSN_DESC)), CHAR(9), ' '), CHAR(13), ' '), CHAR(10), ' ')
        FROM MASTER_HSN ORDER BY HSN_CODE

Codes that are not 4, 6 or 8 digits are skipped (CMC has two 5-digit ones, 12099 and 29252). The file is the whole
list: codes not in it are removed, changed descriptions updated, so running it again changes nothing. It is a lookup
list only: the codes a company uses stay in masters.Hsn with their GST rates. --if-empty does nothing when the list
is already loaded (used by docker-entrypoint.sh after migrations).
"""
import os
import re

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.core.tsv import read_tsv
from apps.masters.models import HsnCatalog

BUNDLED = os.path.join(os.path.dirname(__file__), "..", "..", "data", "hsn_catalog.tsv.gz")


class Command(BaseCommand):
    help = "Load the official HSN / SAC list (CMC MASTER_HSN)."

    def add_arguments(self, parser):
        parser.add_argument("--file", default=BUNDLED, help="Tab-separated HSN_CODE, HSN_DESC (default: the bundled list)")
        parser.add_argument("--if-empty", action="store_true", help="Do nothing when the list is already loaded")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        if opts["if_empty"] and HsnCatalog.objects.exists():
            self.stdout.write("HSN list already loaded: nothing to do.")
            return
        rows = read_tsv(os.path.normpath(opts["file"]), "HSN_CODE", "HSN_DESC")
        want, skipped = {}, []
        for row in rows:
            code = row["HSN_CODE"]
            if not re.fullmatch(r"\d{4}|\d{6}|\d{8}", code):
                skipped.append(code)
                continue
            want[code] = " ".join(row["HSN_DESC"].split())
        with transaction.atomic():
            have = dict(HsnCatalog.objects.values_list("code", "description"))
            add = [HsnCatalog(code=c, description=d) for c, d in sorted(want.items()) if c not in have]
            changed = [c for c, d in want.items() if c in have and have[c] != d]
            stale = [c for c in have if c not in want]
            HsnCatalog.objects.bulk_create(add, batch_size=2000)
            for code in changed:
                HsnCatalog.objects.filter(code=code).update(description=want[code])
            HsnCatalog.objects.filter(code__in=stale).delete()
            if opts["dry_run"]:
                transaction.set_rollback(True)
        self.stdout.write(f"rows read: {len(rows)}")
        self.stdout.write(f"codes: {len(want)} (SAC, 99...: {sum(c.startswith('99') for c in want)})")
        self.stdout.write(f"added: {len(add)}")
        self.stdout.write(f"descriptions changed: {len(changed)}")
        self.stdout.write(f"removed (not in the file): {len(stale)}")
        self.stdout.write(f"skipped, not 4, 6 or 8 digits: {len(skipped)}{' (' + ', '.join(skipped[:10]) + ')' if skipped else ''}")
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")
