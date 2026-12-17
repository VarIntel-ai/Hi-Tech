"""Step 5 (independent of the others): CMC's rate list RGRATE (1,211 rows: ITEM_CODE, RATE) into Item.sale_rate.

RGRATE has one rate per item, with no customer and no date (CMC fills it with the item's last customer order rate).
The app's item-level rate is Item.sale_rate (masters); the per-customer list masters.PartyItem needs a customer, so
RGRATE goes to Item.sale_rate. 47 rows hold CMC's 0.0001 placeholder and 2 are empty: those are left out.

Items are matched on code; a CMC code with a stray trailing ',' or '.' is matched on the code without it when the
app has no exact match. Codes the app does not have are counted and listed.

Reads from --dir (tab-separated, header row):

  rgrate.tsv  ITEM_CODE RATE
      SELECT ITEM_CODE, ISNULL(RATE,0) FROM RGRATE

Idempotent; run with --dry-run first.
"""

from collections import Counter
from decimal import Decimal

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.masters.models import Item

from ._cmc import company_from, dec, read, report, text

PLACEHOLDER = Decimal("0.001")


class Command(BaseCommand):
    help = "Load CMC's item rate list (RGRATE) into Item.sale_rate (idempotent)."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with rgrate.tsv")
        parser.add_argument("--company", default="", help="Company code (default: the only company)")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        company = company_from(opts)
        stats, notes, missing = Counter(), [], []
        items = {i.code: i for i in Item.objects.filter(company=company).only("pk", "code", "sale_rate")}
        changed = {}
        with transaction.atomic():
            for code, rate, *_ in read(opts["dir"], "rgrate.tsv"):
                stats["CMC rate list rows"] += 1
                rate = dec(rate)
                if rate < PLACEHOLDER:
                    stats["left out: no rate / 0.0001 placeholder"] += 1
                    continue
                code = text(code)
                item = items.get(code) or items.get(code.rstrip(",. "))
                if item is None:
                    stats["left out: item not in the app"] += 1
                    missing.append(code)
                    continue
                rate = rate.quantize(Decimal("0.0001"))
                if item.sale_rate != rate:
                    item.sale_rate = rate
                    changed[item.pk] = item
                else:
                    stats["unchanged"] += 1
            Item.objects.bulk_update(list(changed.values()), ["sale_rate"], batch_size=1000)
            stats["item rates set"] = len(changed)
            if opts["dry_run"]:
                transaction.set_rollback(True)
        if missing:
            notes.append("  not in the app: " + ", ".join(missing[:40]) + (" ..." if len(missing) > 40 else ""))
        report(self, stats, opts["dry_run"], notes)
