"""Credit days and lines closed one by one on purchase orders already loaded from CMC (ACC-08).

Idempotent: it only sets fields on orders that are in the app with remarks "CMC PO <POID>", so it can be run again.
Lines are matched in CMC's line order (PODATA.ID) to the order's line numbers, and only when the item code agrees.

Reads tab-separated files (first row = header) from --dir, exported from High Tech's CMC database (EM25):

  pos.tsv       POID  CR_DAYS
      SELECT POID, ISNULL(CR_DAYS,0) FROM POMAS WHERE COMP_CD='EM'
  po_lines.tsv  POID  LINE_NO  ITEM_CODE  E_YN
      SELECT d.POID, ROW_NUMBER() OVER (PARTITION BY d.POID ORDER BY d.ID), d.ITEM_CODE, ISNULL(d.E_YN,0)
      FROM PODATA d JOIN POMAS m ON m.POID=d.POID WHERE m.COMP_CD='EM'

An authorised order whose lines are now all closed is closed too, as closing its last line on the screen would.
"""

from collections import Counter

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.accounts.management.commands._cmc import company_from, num, read, report, text
from apps.purchase.models import PurchaseOrder, PurchaseOrderLine
from apps.purchase.services import _close_or_reopen

PREFIX = "CMC PO "
CLOSED_REASON = "Closed in CMC"


class Command(BaseCommand):
    help = "Set CMC credit days and closed lines on loaded purchase orders (idempotent)."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with pos.tsv and po_lines.tsv")
        parser.add_argument("--company", default="", help="Company code (default: the only company)")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        company = company_from(opts)
        folder = opts["dir"]
        stats, notes = Counter(), []
        orders = {o.remarks[len(PREFIX):].strip(): o for o in
                  PurchaseOrder.objects.filter(company=company, remarks__startswith=PREFIX).prefetch_related("lines__item")}
        with transaction.atomic():
            for poid, cr_days, *_ in read(folder, "pos.tsv"):
                order = orders.get(text(poid))
                if order is None:
                    stats["CMC orders not in the app"] += 1
                    continue
                days = num(cr_days) or None
                if order.credit_days != days:
                    PurchaseOrder.objects.filter(pk=order.pk).update(credit_days=days)
                    stats["orders: credit days set"] += 1
                if days:
                    stats["orders with credit days"] += 1
            for row in read(folder, "po_lines.tsv"):
                row += [""] * (4 - len(row))
                order = orders.get(text(row[0]))
                if order is None or not num(row[3]):
                    continue
                lines = {l.line_no: l for l in order.lines.all()}
                line = lines.get(num(row[1]))
                if line is None or line.item.code != text(row[2]):
                    notes.append(f"  CMC PO {text(row[0])} line {num(row[1])} ({text(row[2])}): no matching line in {order.number}")
                    stats["closed CMC lines not matched"] += 1
                    continue
                if not line.is_closed:
                    PurchaseOrderLine.objects.filter(pk=line.pk).update(is_closed=True, close_reason=CLOSED_REASON)
                    line.is_closed = True
                    stats["lines closed"] += 1
                stats["closed CMC lines matched"] += 1
            for order in orders.values():
                if order.status == PurchaseOrder.Status.AUTHORISED and order.lines.exists() \
                        and not order.lines.filter(is_closed=False).exists():
                    _close_or_reopen(order)
                    stats["orders closed (every line closed)"] += 1
            if opts["dry_run"]:
                transaction.set_rollback(True)
        report(self, stats, opts["dry_run"], notes)
