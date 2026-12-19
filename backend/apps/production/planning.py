"""Schedule -> production plan -> material requirement (legacy S4009 plan explosion, S4010/S4011 shortage).

The month's customer schedules say what has to go out. Against that we count what was already despatched,
finished stock and open work orders; the rest is what to make. Exploding that through the approved BOMs
(and the BOMs of semi-finished components) gives the material needed, which is compared with stock and
open purchase orders.
"""

from calendar import monthrange
from collections import defaultdict
from datetime import date
from decimal import Decimal

from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import F, Sum

from apps.core import audit
from apps.core.models import FinancialYear, NumberSeries
from apps.inventory.models import StockMovement
from apps.masters.models import Item

from .models import Bom, WorkOrder, WorkOrderLine
from .services import check_work_order, quality_settings

ZERO = Decimal(0)
MAX_DEPTH = 6


def _q(value):
    return str(Decimal(value).quantize(Decimal("0.001")))


def _not_free_locations(company):
    qs = quality_settings(company)
    return [l for l in (qs.qc_hold_location_id, qs.rejection_location_id, qs.rework_location_id) if l]


def _stock(company, item_ids, *, locations=None, exclude=()):
    qs = StockMovement.objects.filter(company=company, item_id__in=item_ids, owner__isnull=True)  # plan on own stock only
    if locations is not None:
        qs = qs.filter(location_id__in=locations)
    if exclude:
        qs = qs.exclude(location_id__in=exclude)
    return {r["item_id"]: r["q"] or ZERO for r in qs.values("item_id").annotate(q=Sum(F("qty_in") - F("qty_out")))}


def _finished_stock(company, items):
    """Stock in finished-goods stores only: job-work parts waiting for processing share the item code."""
    finished = quality_settings(company).finished_location_id
    out = {}
    for item in items:
        stores = {finished} if finished else set()
        stores |= set(Bom.objects.filter(item=item, output_location__isnull=False).values_list("output_location_id", flat=True))
        out[item.pk] = _stock(company, [item.pk], locations=stores).get(item.pk, ZERO) if stores else ZERO
    return out


def _open_wo_balance(company, item_ids=None):
    """Quantity still to be produced on work orders awaiting approval or approved."""
    qs = WorkOrderLine.objects.filter(work_order__company=company,
                                      work_order__status__in=[WorkOrder.Status.DRAFT, WorkOrder.Status.OPEN])
    if item_ids is not None:
        qs = qs.filter(item_id__in=item_ids)
    bal = defaultdict(lambda: ZERO)
    lines = []
    for l in qs.select_related("bom"):
        b = l.balance_qty()
        if b > 0:
            bal[l.item_id] += b
            lines.append((l, b))
    return bal, lines


def _month_bounds(year, month, upto_day=None):
    last = monthrange(year, month)[1]
    end = min(int(upto_day), last) if upto_day else last
    return date(year, month, 1), date(year, month, end), end


def schedule_plan(company, *, year, month, party=None, upto_day=None):
    """Per scheduled item: scheduled, despatched, finished stock, on work orders and the balance to make."""
    from apps.despatch.models import MonthlyScheduleLine
    from apps.sales.models import DocStatus, SalesInvoiceLine

    start, end, last_day = _month_bounds(year, month, upto_day)
    lines = MonthlyScheduleLine.objects.filter(schedule__company=company, schedule__year=year, schedule__month=month)
    if party:
        lines = lines.filter(schedule__party_id=party)
    scheduled, parties, party_names = defaultdict(lambda: ZERO), defaultdict(set), {}
    items = {}
    for l in lines.select_related("item__uom", "schedule__party"):
        qty = sum((Decimal(str(v)) for d, v in l.days.items() if str(d).isdigit() and int(d) <= last_day), ZERO)
        if qty <= 0:
            continue
        scheduled[l.item_id] += qty
        parties[l.item_id].add(l.schedule.party_id)
        party_names[l.schedule.party_id] = l.schedule.party.name
        items[l.item_id] = l.item
    if not items:
        return []
    sent = defaultdict(lambda: ZERO)
    for item_id, party_ids in parties.items():
        sent[item_id] = (SalesInvoiceLine.objects.filter(
            item_id=item_id, invoice__party_id__in=party_ids, invoice__company=company, invoice__status=DocStatus.POSTED,
            invoice__date__gte=start, invoice__date__lte=end).aggregate(q=Sum("qty"))["q"] or ZERO)
    finished = _finished_stock(company, items.values())
    on_wo, _ = _open_wo_balance(company, list(items))
    rows = []
    for item_id, item in sorted(items.items(), key=lambda kv: kv[1].code):
        bom = Bom.current(item)
        to_make = max(ZERO, scheduled[item_id] - sent[item_id] - finished[item_id] - on_wo[item_id])
        rows.append({
            "item": item_id, "item_code": item.code, "item_name": item.name, "uom": item.uom.code,
            "parties": [{"id": p, "name": party_names[p]} for p in sorted(parties[item_id])], "scheduled": _q(scheduled[item_id]), "despatched": _q(sent[item_id]),
            "finished_stock": _q(finished[item_id]), "on_work_orders": _q(on_wo[item_id]), "to_make": _q(to_make),
            "bom": bom.pk if bom else None, "bom_location": bom.location.code if bom else "", "is_jobwork": bool(bom and bom.is_jobwork),
        })
    return rows


def material_requirement(company, plan):
    """Material for `plan` ([(item, qty)]) plus what open work orders still need, against stock and open POs.

    Semi-finished components with their own approved BOM are exploded for the part not covered by stock."""
    from apps.purchase.services import pending_po_lines

    required, committed = defaultdict(lambda: ZERO), defaultdict(lambda: ZERO)
    flags, missing_bom = {}, []
    stock_cache = {}
    blocked = _not_free_locations(company)

    def free_stock(item_id):
        if item_id not in stock_cache:
            stock_cache[item_id] = _stock(company, [item_id], exclude=blocked).get(item_id, ZERO)
        return stock_cache[item_id]

    def explode(item, qty, depth, path, into):
        bom = Bom.current(item)
        if bom is None:
            if depth == 0:
                missing_bom.append(item.code)
            return
        for b in bom.lines.select_related("component__uom"):
            comp = b.component
            need = b.need_for(qty)
            if need <= 0:
                continue
            flags[comp.pk] = (comp, b.is_customer_supplied or flags.get(comp.pk, (None, False))[1])
            into[comp.pk] += need
            if comp.pk == item.pk or comp.pk in path or depth + 1 >= MAX_DEPTH or b.is_customer_supplied:
                continue
            if Bom.current(comp) is not None:
                # Make the part of a semi-finished component that stock does not cover
                short = max(ZERO, into[comp.pk] - free_stock(comp.pk))
                already = explode_done.get(comp.pk, ZERO)
                if short > already:
                    explode_done[comp.pk] = short
                    explode(comp, short - already, depth + 1, path | {comp.pk}, into)

    explode_done = {}
    for item, qty in plan:
        if qty > 0:
            explode(item, Decimal(qty), 0, {item.pk}, required)
    _, open_lines = _open_wo_balance(company)
    for l, bal in open_lines:
        for b in l.bom.lines.select_related("component__uom"):
            flags[b.component_id] = (b.component, b.is_customer_supplied or flags.get(b.component_id, (None, False))[1])
            committed[b.component_id] += b.need_for(bal)

    on_order = defaultdict(lambda: ZERO)
    for r in pending_po_lines(company):
        on_order[r["item"]] += Decimal(r["balance_qty"])
    rows = []
    for item_id, (comp, cs) in sorted(flags.items(), key=lambda kv: kv[1][0].code):
        need = required[item_id] + committed[item_id]
        have = free_stock(item_id)
        short = max(ZERO, need - have)
        rows.append({
            "item": item_id, "item_code": comp.code, "item_name": comp.name, "uom": comp.uom.code, "customer_supplied": cs,
            "required": _q(required[item_id]), "committed": _q(committed[item_id]), "in_stock": _q(have),
            "on_order": _q(on_order[item_id]), "shortage": _q(short), "short_after_orders": _q(max(ZERO, short - on_order[item_id])),
        })
    return {"rows": rows, "missing_bom": sorted(set(missing_bom))}


@transaction.atomic
def make_work_orders(company, *, series, when, lines, party=None, remarks="", user=None, request=None):
    """Draft work orders from planned quantities, one per process location of the items' current BOMs."""
    if series.doc_type != "WO" or series.company_id != company.pk:
        raise ValidationError({"series": "Choose a work order series."})
    fy = FinancialYear.for_date(company, when)
    fy.check_date(when)
    series = NumberSeries.in_year(series, fy)
    groups = defaultdict(list)
    for row in lines:
        qty = Decimal(str(row.get("qty") or 0))
        if qty <= 0:
            continue
        item = Item.objects.filter(company=company, pk=row.get("item")).first()
        if item is None:
            raise ValidationError({"lines": "Unknown item."})
        bom = Bom.current(item)
        if bom is None:
            raise ValidationError({"lines": f"{item.code} has no approved BOM; approve one before planning it."})
        party_id = row.get("party") or (party.pk if party else None)
        if bom.is_jobwork and not party_id:
            raise ValidationError({"lines": f"{item.code} is job work: say whose material it is."})
        groups[(bom.location_id, bom.is_jobwork, party_id if bom.is_jobwork else None)].append((item, bom, qty))
    if not groups:
        raise ValidationError({"lines": "Nothing to plan: give a quantity for at least one item."})
    made = []
    from apps.masters.models import Party

    for (location_id, is_jobwork, party_id), rows in groups.items():
        if party_id and not Party.objects.filter(company=company, pk=party_id).exists():
            raise ValidationError({"lines": "Unknown customer."})
        wo = WorkOrder.objects.create(
            company=company, financial_year=fy, series=series, number=NumberSeries.allocate(series.pk, when), date=when,
            wo_type=WorkOrder.Type.JOBWORK if is_jobwork else WorkOrder.Type.INHOUSE,
            party_id=party_id, location_id=location_id, remarks=(remarks or "From customer schedule")[:200],
            created_by=user,
        )
        for n, (item, bom, qty) in enumerate(rows, 1):
            WorkOrderLine.objects.create(work_order=wo, line_no=n, item=item, bom=bom, plan_qty=qty)
        check_work_order(wo)
        audit.record("CREATE", wo, user=user, request=request, changes={"from": "schedule plan", "lines": len(rows)})
        made.append(wo)
    return made
