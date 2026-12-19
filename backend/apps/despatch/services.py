"""Business rules for schedules, DI, packing lists, Autopack and the despatch reports."""

import calendar
import math
from collections import defaultdict
from datetime import date, datetime, time
from decimal import Decimal, InvalidOperation

from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Q, Sum
from django.utils import timezone

from apps.core import audit
from apps.core.models import DocType, FinancialYear, NumberSeries
from apps.inventory.models import StockMovement, stock_on_hand
from apps.masters.models import Item, PartyItem
from apps.sales import services as sales_services
from apps.sales.models import CustomerOrder, CustomerOrderLine, DocStatus, SalesInvoice, SalesInvoiceLine

from .models import (
    ZERO,
    DeliveryInstruction,
    DeliveryInstructionLine,
    MonthlySchedule,
    PackingLine,
    PackingList,
    order_line_balance,
    packed_unbilled_qty,
    reserved_stock,
)

Q3 = Decimal("0.001")


def units_of(company):
    """Reports take one unit or the list of units ticked in the header; always a list for `company__in`."""
    return list(company) if isinstance(company, (list, tuple)) else [company]


def tag_unit(row, unit_id, units):
    """With several units, a report row says whose it is."""
    if len(units) > 1:
        row["_unit"] = unit_id
        row["_unit_code"] = next((u.code for u in units if u.pk == unit_id), "")
    return row


def packets_for(qty, pack_qty):
    """Legacy T_CASE = ceil(qty / avg qty), avg qty taken as 1 when not set."""
    size = pack_qty if pack_qty and pack_qty > 0 else Decimal(1)
    return int(math.ceil(qty / size)) if qty > 0 else 0


def effective_pack_qty(order_line):
    return order_line.pack_qty or order_line.item.pack_qty or ZERO


# ---------------------------------------------------------------- pending order lines for packing


def open_order_lines(company, party, when=None):
    """Order lines of the party that can still be packed (legacy vsCOItemsPack)."""
    qs = (CustomerOrderLine.objects
          .filter(order__company=company, order__party=party, order__status=CustomerOrder.Status.OPEN, closed=False)
          .select_related("order", "item__uom", "item__hsn")
          .order_by("order__date", "order__id", "line_no"))
    return qs


def pending_order_lines(company, party, *, location=None, exclude_packing=None, when=None):
    when = when or timezone.localdate()
    rows = []
    stock_cache = {}
    di_rows = defaultdict(list)
    for dl in (DeliveryInstructionLine.objects
               .filter(di__company=company, di__party=party)
               .select_related("di").order_by("di__date", "line_no")):
        bal = dl.qty - dl.packed_qty(exclude_packing=exclude_packing)
        if bal > 0:
            di_rows[dl.item_id].append({"di_line": dl.pk, "di_no": dl.di_no, "di_date": dl.di.date.isoformat(),
                                        "unload_time": dl.unload_time, "balance_qty": str(bal)})
    for ol in open_order_lines(company, party, when):
        balance = order_line_balance(ol, exclude_packing)
        if balance is not None and balance <= 0:
            continue
        if location is not None:
            key = ol.item_id
            if key not in stock_cache:
                stock_cache[key] = stock_on_hand(ol.item, location, owner=None) - reserved_stock(ol.item, location, exclude_packing)
        entry = PartyItem.current(party, ol.item, when)
        rows.append({
            "order_line": ol.pk, "order": ol.order_id, "order_number": ol.order.number, "order_date": ol.order.date.isoformat(),
            "customer_po_no": ol.order.customer_po_no, "item": ol.item_id, "item_code": ol.item.code, "item_name": ol.item.name,
            "customer_item_code": entry.customer_item_code if entry else "", "uom": ol.item.uom.code,
            "ordered_qty": str(ol.qty), "open_ended": ol.is_open_ended,
            "balance_qty": None if balance is None else str(balance),
            "rate": str(ol.rate), "discount_pct": str(ol.discount_pct), "pack_qty": str(effective_pack_qty(ol)),
            "weight_kg": str(ol.item.weight_kg), "delivery_date": ol.delivery_date.isoformat() if ol.delivery_date else None,
            "free_stock": None if location is None else str(stock_cache[ol.item_id]),
            "di_lines": di_rows.get(ol.item_id, []),
        })
    return rows


# ---------------------------------------------------------------- packing list validation


def validate_packing(company, packing, lines, *, instance=None):
    """Check the lines of a packing list. `lines` are dicts with model instances; raises ValidationError."""
    party = packing["party"]
    location = packing["location"]
    if not lines:
        raise ValidationError({"lines": "Add at least one item."})
    per_order_line = defaultdict(lambda: ZERO)
    per_item = defaultdict(lambda: ZERO)
    per_di = defaultdict(lambda: ZERO)
    for line in lines:
        ol = line["order_line"]
        if ol.order.company_id != company.pk or ol.order.party_id != party.pk:
            raise ValidationError({"lines": f"Order line {ol} belongs to another customer."})
        if ol.order.status != CustomerOrder.Status.OPEN:
            raise ValidationError({"lines": f"{ol.order} is not open."})
        if ol.closed:
            raise ValidationError({"lines": f"{ol.item.code}: line {ol.line_no} of order {ol.order.number} is short-closed."})
        if line["qty"] <= 0:
            raise ValidationError({"lines": f"{ol.item.code}: quantity must be more than zero."})
        per_order_line[ol] += line["qty"]
        per_item[ol.item] += line["qty"]
        dl = line.get("di_line")
        if dl is not None:
            if dl.di.company_id != company.pk or dl.di.party_id != party.pk or dl.item_id != ol.item_id:
                raise ValidationError({"lines": f"DI {dl.di_no} is for another customer or item."})
            per_di[dl] += line["qty"]
    for ol, qty in per_order_line.items():
        balance = order_line_balance(ol, exclude_packing=instance)
        if balance is not None and qty > balance:
            raise ValidationError({"lines": f"{ol.item.code}: {qty} is more than the balance {balance} on order {ol.order.number}."})
    for dl, qty in per_di.items():
        balance = dl.qty - dl.packed_qty(exclude_packing=instance)
        if qty > balance:
            raise ValidationError({"lines": f"{dl.item.code}: {qty} is more than the balance {balance} on DI {dl.di_no}."})
    if not company.allow_negative_stock:
        for item, qty in per_item.items():
            if not item.is_stocked:
                continue
            free = stock_on_hand(item, location, lock=True, owner=None) - reserved_stock(item, location, exclude_packing=instance)
            if qty > free:
                raise ValidationError({"lines": f"Not enough stock of {item.code} at {location.code}: {free} of own stock free "
                                                f"(after other packing lists), {qty} needed."})


def fill_line(line):
    """Default rate, packet size, packets and weight from the order line and item."""
    ol = line["order_line"]
    line["item"] = ol.item
    line["rate"] = ol.rate
    if not line.get("pack_qty"):
        line["pack_qty"] = effective_pack_qty(ol)
    line["packets"] = packets_for(line["qty"], line["pack_qty"])
    line["net_weight_kg"] = (line["qty"] * ol.item.weight_kg).quantize(Q3)
    return line


def refresh_weights(packing):
    net = packing.lines.aggregate(w=Sum("net_weight_kg"))["w"] or ZERO
    packing.net_weight_kg = net
    packing.gross_weight_kg = net + packing.tare_weight_kg
    packing.save(update_fields=["net_weight_kg", "gross_weight_kg"])


def assert_unbilled(packing, action):
    billed = packing.lines.filter(invoice__isnull=False).exclude(invoice__status=DocStatus.CANCELLED).select_related("invoice").first()
    if billed is not None:
        inv = billed.invoice
        raise ValidationError(f"Cannot {action}: line {billed.line_no} is on invoice {inv.number or '(draft #%s)' % inv.pk}. "
                              "Cancel or delete that invoice first.")


@transaction.atomic
def cancel_packing(packing, *, reason, user=None, request=None):
    packing = PackingList.objects.select_for_update().get(pk=packing.pk)
    if packing.status == PackingList.Status.CANCELLED:
        raise ValidationError("This packing list is already cancelled.")
    if not reason:
        raise ValidationError({"reason": "Give a reason for cancelling."})
    assert_unbilled(packing, "cancel")
    packing.financial_year.check_date(packing.date)
    packing.status = PackingList.Status.CANCELLED
    packing.cancel_reason = reason[:200]
    packing.cancelled_at = timezone.now()
    packing.save()
    audit.record("CANCEL", packing, user=user, request=request, changes={"reason": reason})
    return packing


@transaction.atomic
def expire_lines(company, ids, *, user=None, request=None):
    """Legacy S5054: unbilled packing lines that will not be billed are expired; they release the order and stock."""
    lines = list(PackingLine.objects.select_for_update(of=("self",)).filter(packing_list__company=company, pk__in=ids)
                 .select_related("packing_list", "invoice"))
    if len(lines) != len(set(ids)):
        raise ValidationError("Some packing lines were not found.")
    for line in lines:
        if line.expired_at:
            raise ValidationError(f"{line} is already expired.")
        if line.invoice_id and line.invoice.status != DocStatus.CANCELLED:
            raise ValidationError(f"{line} is on an invoice and cannot be expired.")
        line.expired_at = timezone.now()
        line.expired_by = user
        line.invoice = None
        line.save(update_fields=["expired_at", "expired_by", "invoice"])
        audit.record("EXPIRE", line.packing_list, user=user, request=request, changes={"line": line.line_no})
    return lines


# ---------------------------------------------------------------- Autopack


def billable_packing_lines(company, party=None):
    """Packing lines ready for Autopack (legacy vsPackingList_GST: BILLDATAID IS NULL, not expired)."""
    qs = (PackingLine.objects
          .filter(packing_list__company=company, packing_list__status=PackingList.Status.ACTIVE, expired_at__isnull=True)
          .filter(Q(invoice__isnull=True) | Q(invoice__status=DocStatus.CANCELLED))
          .select_related("packing_list__location", "packing_list__party", "item__uom", "order_line__order", "di_line__di")
          .order_by("item__code", "packing_list__date", "packing_list__id", "line_no"))
    if party is not None:
        qs = qs.filter(packing_list__party=party)
    return qs


@transaction.atomic
def autopack(company, *, party, series, when, line_ids, user=None, request=None):
    """Make one draft sales invoice for one customer from whole packing lines (legacy Autopack, S5045)."""
    if series.doc_type != DocType.SALES_INVOICE or series.company_id != company.pk:
        raise ValidationError({"series": "Choose a sales invoice series."})
    fy = FinancialYear.for_date(company, when)
    fy.check_date(when)
    series = NumberSeries.in_year(series, fy)
    lines = list(billable_packing_lines(company, party).select_for_update(of=("self",)).filter(pk__in=line_ids))
    if not lines or len(lines) != len(set(line_ids)):
        raise ValidationError({"lines": "Some packing lines are already billed, expired or belong to another customer. Reload and try again."})
    locations = {l.packing_list.location_id for l in lines}
    if len(locations) > 1:
        raise ValidationError({"lines": "Pick packing lists from one despatch location only."})
    packings = sorted({l.packing_list for l in lines}, key=lambda p: (p.date, p.pk))
    first = packings[0]
    ship_tos = {p.ship_to_id for p in packings}
    orders = {l.order_line.order for l in lines}
    order = next(iter(orders)) if len(orders) == 1 else None
    # The customer's own parts sent in on job-work challans make this a job-work bill (annexure, place of supply).
    from apps.gate.models import JobWorkReceipt, JobWorkReceiptLine

    job_work = JobWorkReceiptLine.objects.filter(
        receipt__company=company, receipt__party=party, item__in={l.item_id for l in lines},
    ).exclude(receipt__status=JobWorkReceipt.Status.CANCELLED).exists()
    invoice = SalesInvoice.objects.create(
        company=company, financial_year=fy, series=series, date=when, party=party, job_work=job_work,
        invoice_type=sales_services.default_invoice_type(party), location=first.location,
        ship_to=first.ship_to if len(ship_tos) == 1 else None,
        order=order, customer_po_no=order.customer_po_no if order else "",
        customer_po_date=order.customer_po_date if order else None,
        transporter_name=first.transporter_name, vehicle_no=first.vehicle_no,
        removal_at=first.removal_at,
        packages=sum(l.packets for l in lines),
        gross_weight_kg=sum((p.gross_weight_kg for p in packings), ZERO),
        remarks=("Packing list " + ", ".join(p.number for p in packings))[:300],
        created_by=user,
    )
    SalesInvoiceLine.objects.bulk_create(
        SalesInvoiceLine(invoice=invoice, line_no=n, item=l.item, qty=l.qty, rate=l.order_line.rate,
                         discount_pct=l.order_line.discount_pct, order_line=l.order_line, description="",
                         pack_qty=l.pack_qty, packets=l.packets)
        for n, l in enumerate(lines, start=1)
    )
    PackingLine.objects.filter(pk__in=[l.pk for l in lines]).update(invoice=invoice)
    sales_services.recalculate(invoice)
    if job_work:
        sales_services.allocate_job_work(invoice)
    audit.record("CREATE", invoice, user=user, request=request,
                 changes={"autopack": [p.number for p in packings], "lines": len(lines)})
    return invoice


# ---------------------------------------------------------------- DI import


DI_COLUMNS = {"date": "date", "di date": "date", "item": "item", "item code": "item", "qty": "qty", "quantity": "qty",
              "di no": "di_no", "di no.": "di_no", "dino": "di_no", "rem date": "removal_at", "removal date": "removal_at",
              "unload time": "unload_time", "ul time": "unload_time", "tentative": "tentative_qty", "tent qty": "tentative_qty"}


def read_di_sheet(company, party, upload, when):
    """Legacy DI Excel import: Sheet1 with Date, Item, Qty, DI No, Rem date. Rows for other dates are skipped."""
    from openpyxl import load_workbook

    head = upload.read(8)
    upload.seek(0)
    if head.startswith(b"\xd0\xcf\x11\xe0"):
        raise ValidationError({"file": "This is an old .xls file. Open it in Excel and save it as .xlsx, then upload again."})
    try:
        wb = load_workbook(upload, read_only=True, data_only=True)
    except Exception:
        raise ValidationError({"file": "Could not read the file. Upload an Excel .xlsx file."})
    ws = wb.worksheets[0]
    rows = ws.iter_rows(values_only=True)
    header = next(rows, None) or ()
    cols = {}
    for i, h in enumerate(header):
        key = DI_COLUMNS.get(str(h or "").strip().lower())
        if key and key not in cols:
            cols[key] = i
    missing = [k for k in ("item", "qty", "di_no") if k not in cols]
    if missing:
        raise ValidationError({"file": "Columns missing: " + ", ".join(missing) + ". Expected Date, Item, Qty, DI No, Rem date."})
    items = {i.code.upper(): i for i in Item.objects.filter(company=company)}
    by_customer_code = {pi.customer_item_code.upper(): pi.item for pi in PartyItem.objects.filter(party=party).select_related("item")
                        if pi.customer_item_code}
    out, errors = [], []
    for n, row in enumerate(rows, start=2):
        get = lambda k: row[cols[k]] if k in cols and cols[k] < len(row) else None
        if not any(row):
            continue
        d = _as_date(get("date"))
        if "date" in cols and d is not None and d != when:
            continue
        code = str(get("item") or "").strip().upper()
        item = items.get(code) or by_customer_code.get(code)
        if item is None:
            errors.append(f"Row {n}: item {code or '(blank)'} not found (neither our code nor the customer's part no.).")
            continue
        try:
            qty = Decimal(str(get("qty") or 0))
            tent = Decimal(str(get("tentative_qty") or 0))
        except InvalidOperation:
            errors.append(f"Row {n}: quantity is not a number.")
            continue
        di_no = str(get("di_no") or "").strip()
        if not di_no:
            errors.append(f"Row {n}: DI No is blank.")
            continue
        removal = get("removal_at")
        removal_at = removal if isinstance(removal, datetime) else (
            datetime.combine(_as_date(removal), time(0)) if _as_date(removal) else None)
        out.append({"item": item.pk, "item_code": item.code, "item_name": item.name, "di_no": di_no, "qty": str(qty),
                    "tentative_qty": str(tent), "unload_time": str(get("unload_time") or "")[:10],
                    "removal_at": timezone.make_aware(removal_at).isoformat() if removal_at else None})
    if errors:
        raise ValidationError({"errors": errors})
    existing = set(DeliveryInstructionLine.objects.filter(di__company=company, di__party=party,
                                                          di_no__in=[r["di_no"] for r in out]).values_list("di_no", flat=True))
    if existing:
        raise ValidationError({"errors": [f"DI No {', '.join(sorted(existing))} is already entered (this file may have been imported before)."]})
    return out


def _as_date(value):
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str) and value.strip():
        for fmt in ("%d-%m-%Y", "%d/%m/%Y", "%Y-%m-%d", "%d.%m.%Y"):
            try:
                return datetime.strptime(value.strip(), fmt).date()
            except ValueError:
                pass
    return None


# ---------------------------------------------------------------- reports


def despatch_planning(company, *, date_from, date_to, party=None, item=None, pending_only=True):
    """Legacy S5032: DI quantity against packed and invoiced quantity, with free stock."""
    units = units_of(company)
    qs = (DeliveryInstructionLine.objects
          .filter(di__company__in=units, di__date__gte=date_from, di__date__lte=date_to)
          .select_related("di__party", "item__uom")
          .order_by("removal_at", "di__date", "di__party__name", "line_no"))
    if party:
        qs = qs.filter(di__party_id=party)
    if item:
        qs = qs.filter(item_id=item)
    stock = {}
    rows = []
    for dl in qs:
        packed = dl.packed_qty()
        invoiced = dl.invoiced_qty()
        balance = dl.qty - packed
        if pending_only and balance <= 0:
            continue
        if dl.item_id not in stock:
            # An item belongs to one unit, so its stock is that unit's. Packing sells own goods, never a customer's parts.
            total = StockMovement.objects.filter(company__in=units, item=dl.item, owner__isnull=True).aggregate(i=Sum("qty_in"), o=Sum("qty_out"))
            held = PackingLine.objects.filter(item=dl.item, packing_list__company__in=units,
                                              packing_list__status=PackingList.Status.ACTIVE, expired_at__isnull=True).filter(
                Q(invoice__isnull=True) | Q(invoice__status=DocStatus.DRAFT)).aggregate(q=Sum("qty"))["q"] or ZERO
            stock[dl.item_id] = (total["i"] or ZERO) - (total["o"] or ZERO) - held
        rows.append(tag_unit({
            "di": dl.di_id, "di_line": dl.pk, "party": dl.di.party_id, "party_name": dl.di.party.name,
            "di_date": dl.di.date.isoformat(), "di_no": dl.di_no, "removal_at": dl.removal_at.isoformat() if dl.removal_at else None,
            "unload_time": dl.unload_time, "item": dl.item_id, "item_code": dl.item.code, "item_name": dl.item.name,
            "uom": dl.item.uom.code, "di_qty": str(dl.qty), "packed_qty": str(packed), "invoiced_qty": str(invoiced),
            "balance_qty": str(balance), "free_stock": str(stock[dl.item_id]),
        }, dl.di.company_id, units))
    return rows


def schedule_performance(company, *, year, month, party=None):
    """Legacy S5006 (Sale Schedule Performance): scheduled vs despatched (posted invoices) for one month."""
    first = date(year, month, 1)
    last = date(year, month, calendar.monthrange(year, month)[1])
    units = units_of(company)
    schedules = MonthlySchedule.objects.filter(company__in=units, year=year, month=month).prefetch_related("lines__item__uom").select_related("party")
    if party:
        schedules = schedules.filter(party_id=party)
    sold = defaultdict(lambda: ZERO)
    value = defaultdict(lambda: ZERO)
    inv_lines = SalesInvoiceLine.objects.filter(invoice__company__in=units, invoice__status=DocStatus.POSTED,
                                                invoice__date__gte=first, invoice__date__lte=last)
    if party:
        inv_lines = inv_lines.filter(invoice__party_id=party)
    for r in inv_lines.values("invoice__party_id", "item_id").annotate(q=Sum("qty"), v=Sum("taxable_value")):
        sold[(r["invoice__party_id"], r["item_id"])] = r["q"]
        value[(r["invoice__party_id"], r["item_id"])] = r["v"]
    rows = []
    for s in schedules:
        for line in s.lines.all():
            key = (s.party_id, line.item_id)
            scheduled = line.total
            despatched = sold.pop(key, ZERO)
            rows.append(tag_unit({
                "party": s.party_id, "party_name": s.party.name, "item": line.item_id, "item_code": line.item.code,
                "item_name": line.item.name, "uom": line.item.uom.code, "scheduled_qty": str(scheduled),
                "despatched_qty": str(despatched), "balance_qty": str(max(scheduled - despatched, ZERO)),
                "excess_qty": str(max(despatched - scheduled, ZERO)),
                "achieved_pct": str((despatched * 100 / scheduled).quantize(Decimal("0.1"))) if scheduled else None,
                "despatched_value": str(value.pop(key, ZERO)), "tentative_1": str(line.tentative_1), "tentative_2": str(line.tentative_2),
            }, s.company_id, units))
    rows.sort(key=lambda r: (r["party_name"], r["item_code"]))
    return rows
