"""Fill boxes, order amendments/validity and short-closed order lines on bills and orders already loaded from CMC.

Idempotent: it only sets fields on documents that are already in the app (bills loaded with remarks
"Loaded from CMC (BILLID n)", orders with remarks "CMC order <COID>"), so it can be run again.

Reads tab-separated files (first row = header) from --dir, exported from High Tech's CMC database (EM25):

  bill_lines.tsv   BILLID  LINE_NO  QNTY  T_CASE  AVG_QTY  P_SIZE1  P_SIZE2
      SELECT BILLID, ROW_NUMBER() OVER (PARTITION BY BILLID ORDER BY ISNULL(SNO,0), ID), QNTY, T_CASE, AVG_QTY,
             ISNULL(P_SIZE1,''), ISNULL(P_SIZE2,'') FROM BILLDATA      -- same line order as the bill load
  bills.tsv        BILLID  T_CASE  PACKING
  orders.tsv       COID  REV_NO  REV_DT  E_FROM  VD_UPTO  P_COID
  order_lines.tsv  COID  ITEM_CODE  NTH  E_YN  P_COID  P_ITEM_CODE  P_NTH
      NTH = ROW_NUMBER() OVER (PARTITION BY COID, ITEM_CODE ORDER BY ISNULL(SNO,0), ID); P_* = the line P_PORDERID
      points to, found the same way.

Run with --dry-run first: it prints what would change and writes nothing.
"""

import csv
import os
from collections import Counter
from datetime import date
from decimal import Decimal, InvalidOperation

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from apps.core.models import Company
from apps.sales.boxes import breakdown_text
from apps.sales.models import CustomerOrder, CustomerOrderLine, SalesInvoice, SalesInvoiceLine

ZERO = Decimal(0)


def dec(value):
    try:
        return Decimal((value or "").strip() or 0)
    except InvalidOperation:
        return ZERO


def day(value):
    value = (value or "").strip()
    return date.fromisoformat(value[:10]) if value and value.upper() != "NULL" else None


def text(value):
    value = (value or "").strip()
    return "" if value.upper() == "NULL" else value


def line_boxes(qty, t_case, avg, p1, p2):
    """(pack_qty, packets, box_breakdown) for an app line from CMC's T_CASE, AVG_QTY, P_SIZE1/2.

    CMC fills AVG_QTY with the quantity when no pieces-per-box was entered; then the box count was typed."""
    typed = " + ".join(p for p in (text(p1), text(p2)) if p).upper()
    pack_qty = avg if avg > 0 and (avg != qty or typed) else ZERO
    rule = breakdown_text(qty, pack_qty).upper()
    keep = typed if typed and typed.replace(" ", "") != rule.replace(" ", "") else ""
    return pack_qty, int(t_case) if t_case > 0 else 0, keep[:60]


def read(folder, name):
    path = os.path.join(folder, name)
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8", errors="replace", newline="") as fh:
        rows = list(csv.reader(fh, delimiter="\t"))
    return [r for r in rows[1:] if r and any(c.strip() for c in r)]


class Command(BaseCommand):
    help = "Fill boxes, order revisions/validity and short-closed order lines from CMC exports (idempotent)."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with bill_lines.tsv, bills.tsv, orders.tsv, order_lines.tsv")
        parser.add_argument("--company", default="", help="Company code (default: the only company)")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        folder = opts["dir"]
        if not os.path.isdir(folder):
            raise CommandError(f"No folder {folder}")
        companies = Company.objects.filter(code=opts["company"]) if opts["company"] else Company.objects.all()
        if companies.count() != 1:
            raise CommandError("Name the company with --company.")
        company = companies.get()
        stats = Counter()
        with transaction.atomic():
            self._bills(company, folder, stats)
            self._orders(company, folder, stats)
            if opts["dry_run"]:
                transaction.set_rollback(True)
        for key in sorted(stats):
            self.stdout.write(f"{key}: {stats[key]}")
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")

    # ------------------------------------------------------------ bills

    def _bills(self, company, folder, stats):
        bill_ids = {}
        for pk, remarks in SalesInvoice.objects.filter(company=company, remarks__startswith="Loaded from CMC (BILLID ").values_list("pk", "remarks"):
            bill_ids[remarks.split("BILLID ", 1)[1].split(")", 1)[0]] = pk
        lines = {(l.invoice_id, l.line_no): l for l in SalesInvoiceLine.objects.filter(invoice_id__in=bill_ids.values())}
        changed = []
        for billid, line_no, qty, t_case, avg, *sizes in read(folder, "bill_lines.tsv"):
            line = lines.get((bill_ids.get(billid.strip()), int(line_no)))
            if line is None:
                stats["bill lines not found"] += 1
                continue
            p1, p2 = (sizes + ["", ""])[:2]
            values = line_boxes(dec(qty), dec(t_case), dec(avg), p1, p2)
            if (line.pack_qty, line.packets, line.box_breakdown) != values:
                line.pack_qty, line.packets, line.box_breakdown = values
                changed.append(line)
        SalesInvoiceLine.objects.bulk_update(changed, ["pack_qty", "packets", "box_breakdown"], batch_size=1000)
        stats["bill lines updated"] += len(changed)

        sums = Counter()
        for line in lines.values():
            sums[line.invoice_id] += line.packets
        bills = SalesInvoice.objects.in_bulk(list(bill_ids.values()))
        changed = []
        for billid, t_case, packing, *_ in read(folder, "bills.tsv"):
            inv = bills.get(bill_ids.get(billid.strip()))
            if inv is None:
                stats["bills not found"] += 1
                continue
            packages = int(dec(t_case))
            values = (packages, packages != sums[inv.pk], text(packing)[:40])
            if (inv.packages, inv.packages_manual, inv.packing_note) != values:
                inv.packages, inv.packages_manual, inv.packing_note = values
                changed.append(inv)
        SalesInvoice.objects.bulk_update(changed, ["packages", "packages_manual", "packing_note"], batch_size=1000)
        stats["bills updated"] += len(changed)

    # ------------------------------------------------------------ orders

    def _orders(self, company, folder, stats):
        orders = {}
        for order in CustomerOrder.objects.filter(company=company, remarks__startswith="CMC order "):
            orders[order.remarks.split()[2]] = order
        for coid, rev_no, rev_dt, e_from, vd_upto, p_coid, *_ in read(folder, "orders.tsv"):
            order = orders.get(coid.strip())
            if order is None:
                stats["orders not found"] += 1
                continue
            parent = orders.get(text(p_coid)) if text(p_coid) not in ("", "0") else None
            values = (int(dec(rev_no)), day(rev_dt) if int(dec(rev_no)) else None, day(e_from) or order.date,
                      day(vd_upto), parent.pk if parent and parent.pk != order.pk else None)
            if (order.revision_no, order.revision_date, order.valid_from, order.valid_upto, order.amended_from_id) != values:
                (order.revision_no, order.revision_date, order.valid_from, order.valid_upto, order.amended_from_id) = values
                order.save(update_fields=["revision_no", "revision_date", "valid_from", "valid_upto", "amended_from"])
                stats["orders updated"] += 1

        by_key = {}
        seen = Counter()
        order_ids = {o.pk: coid for coid, o in orders.items()}
        for line in CustomerOrderLine.objects.filter(order_id__in=order_ids).select_related("item").order_by("order_id", "line_no"):
            coid = order_ids[line.order_id]
            seen[(coid, line.item.code)] += 1
            by_key[(coid, line.item.code, seen[(coid, line.item.code)])] = line
        for coid, item_code, nth, e_yn, p_coid, p_item, p_nth, *_ in read(folder, "order_lines.tsv"):
            line = by_key.get((coid.strip(), item_code.strip(), int(dec(nth))))
            if line is None:
                stats["order lines not found"] += 1
                continue
            parent = by_key.get((text(p_coid), text(p_item), int(dec(p_nth)))) if text(p_coid) not in ("", "0") else None
            closed = text(e_yn) in ("1", "Y")
            # A whole closed order is closed at the order; E_YN on a line of an open order is a short close.
            short = closed and line.order.status == CustomerOrder.Status.OPEN
            fields = []
            if line.closed != short:
                line.closed = short
                line.close_reason = "Closed in CMC" if short else ""
                fields += ["closed", "close_reason"]
            parent_id = parent.pk if parent and parent.pk != line.pk else None
            if line.amended_from_id != parent_id:
                line.amended_from_id = parent_id
                fields.append("amended_from")
            if fields:
                line.save(update_fields=fields)
                stats["order lines updated"] += 1
