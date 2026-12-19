"""Production and quality rules: approvals, posting, stock movements, inspection and reports."""

from collections import defaultdict
from decimal import Decimal

from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Sum
from django.utils import timezone

from apps.core import audit
from apps.core.models import NumberSeries
from apps.inventory.models import StockMovement, stock_on_hand

from .models import (
    Approval,
    Bom,
    BomLine,
    Inspection,
    InspectionParameter,
    InspectionPlan,
    InspectionReading,
    ProductionConsumption,
    ProductionEntry,
    ProductionLine,
    QualitySettings,
    Reason,
    WorkOrder,
    WorkOrderLine,
)

ZERO = Decimal(0)


def _units(company):
    """Reports take one unit or the list of units ticked in the header; always a list for `company__in`."""
    return list(company) if isinstance(company, (list, tuple)) else [company]


def _tag(row, unit_id, units):
    """With several units, a report row says whose it is."""
    if len(units) > 1:
        row["_unit"] = unit_id
        row["_unit_code"] = next((u.code for u in units if u.pk == unit_id), "")
    return row


def quality_settings(company):
    return QualitySettings.objects.get_or_create(company=company)[0]


# ---------------------------------------------------------------- stock helpers


def _line_owner(line):
    """Whose parts a production line makes: the work order's customer for job work, else own stock."""
    return line.wo_line.work_order.party if line.wo_line.work_order.party_id else None


def _move(company, item, location, when, *, qty_in=ZERO, qty_out=ZERO, reference, source, owner=None):
    if not item.is_stocked or not (qty_in or qty_out):
        return
    if qty_out and not company.allow_negative_stock:
        available = stock_on_hand(item, location, lock=True, owner=owner)
        if available < qty_out:
            whose = f"{owner.name}'s own parts" if owner else "own stock"
            raise ValidationError(f"Not enough {item.code} at {location.code}: {available} in stock ({whose}), {qty_out} needed.")
    StockMovement.objects.create(company=company, item=item, location=location, date=when, qty_in=qty_in, qty_out=qty_out,
                                 reference=reference[:60], source_model=source._meta.label, source_id=source.pk, owner=owner)


def _reverse(source, reference):
    """Undo every stock movement a document made (newest first), refusing if the parts have moved on."""
    for m in StockMovement.objects.filter(source_model=source._meta.label, source_id=source.pk).select_related("item", "location").order_by("-id"):
        if m.qty_in and not m.company.allow_negative_stock and stock_on_hand(m.item, m.location, lock=True, owner=m.owner) < m.qty_in:
            raise ValidationError(f"{m.item.code} from this document has already left {m.location.code}; it cannot be taken back.")
    for m in list(StockMovement.objects.filter(source_model=source._meta.label, source_id=source.pk).order_by("-id")):
        StockMovement.objects.create(company=m.company, item=m.item, location=m.location, date=m.date, qty_in=m.qty_out,
                                     qty_out=m.qty_in, reference=reference[:60], source_model=m.source_model, source_id=m.source_id,
                                     owner_id=m.owner_id)


# ---------------------------------------------------------------- BOM / check sheet approval and revisions


@transaction.atomic
def approve_bom(bom, *, user=None, request=None):
    bom = Bom.objects.select_for_update().get(pk=bom.pk)
    if bom.status == Approval.APPROVED:
        raise ValidationError("This revision is already approved.")
    if not bom.lines.exists():
        raise ValidationError("Add at least one material line before approving.")
    bom.status, bom.approved_by, bom.approved_at = Approval.APPROVED, user, timezone.now()
    bom.save()
    audit.record("APPROVE", bom, user=user, request=request)
    return bom


@transaction.atomic
def new_bom_revision(bom, *, user=None, request=None):
    latest = Bom.objects.filter(company=bom.company, item=bom.item, location=bom.location).order_by("-rev_no").first()
    if latest.status != Approval.APPROVED:
        raise ValidationError(f"Revision {latest.rev_no} is still a draft; change that one.")
    lines = list(latest.lines.all())
    new = Bom.objects.create(company=bom.company, item=bom.item, location=bom.location, rev_no=latest.rev_no + 1,
                             rev_date=timezone.localdate(), cycle_time_sec=latest.cycle_time_sec, output_location=latest.output_location,
                             is_jobwork=latest.is_jobwork, remarks=latest.remarks)
    BomLine.objects.bulk_create(BomLine(bom=new, line_no=l.line_no, component=l.component, qty=l.qty, waste_pct=l.waste_pct,
                                        is_customer_supplied=l.is_customer_supplied, issue_location=l.issue_location) for l in lines)
    audit.record("CREATE", new, user=user, request=request, changes={"revision_of": latest.pk})
    return new


@transaction.atomic
def approve_plan(plan, *, user=None, request=None):
    plan = InspectionPlan.objects.select_for_update().get(pk=plan.pk)
    if plan.status == Approval.APPROVED:
        raise ValidationError("This check sheet is already approved.")
    if not plan.parameters.exists():
        raise ValidationError("Add at least one parameter before approving.")
    plan.status, plan.approved_by, plan.approved_at = Approval.APPROVED, user, timezone.now()
    plan.save()
    audit.record("APPROVE", plan, user=user, request=request)
    return plan


@transaction.atomic
def new_plan_revision(plan, *, user=None, request=None):
    latest = InspectionPlan.objects.filter(company=plan.company, item=plan.item).order_by("-rev_no").first()
    if latest.status != Approval.APPROVED:
        raise ValidationError(f"Revision {latest.rev_no} is still a draft; change that one.")
    new = InspectionPlan.objects.create(company=plan.company, item=plan.item, rev_no=latest.rev_no + 1,
                                        rev_date=timezone.localdate(), remarks=latest.remarks)
    InspectionParameter.objects.bulk_create(InspectionParameter(
        plan=new, line_no=p.line_no, parameter=p.parameter, method=p.method, specification=p.specification, instrument=p.instrument,
        target=p.target, lsl=p.lsl, usl=p.usl, sample_size=p.sample_size) for p in latest.parameters.all())
    audit.record("CREATE", new, user=user, request=request, changes={"revision_of": latest.pk})
    return new


# ---------------------------------------------------------------- work orders


def check_work_order(wo):
    lines = list(wo.lines.select_related("bom", "item"))
    if not lines:
        raise ValidationError({"lines": "Add at least one item."})
    if wo.wo_type == WorkOrder.Type.JOBWORK and not wo.party_id:
        raise ValidationError({"party": "Job work orders need the customer whose material is processed."})
    seen = set()
    for l in lines:
        if l.bom.item_id != l.item_id or l.bom.company_id != wo.company_id:
            raise ValidationError({"lines": f"Line {l.line_no}: the BOM is for another item."})
        if l.bom.status != Approval.APPROVED:
            raise ValidationError({"lines": f"Line {l.line_no}: BOM revision {l.bom.rev_no} of {l.item.code} is not approved."})
        if l.bom.location_id != wo.location_id:
            raise ValidationError({"lines": f"Line {l.line_no}: {l.item.code} has no approved BOM at {wo.location.code}."})
        if l.item_id in seen:
            raise ValidationError({"lines": f"{l.item.code} is entered twice."})
        seen.add(l.item_id)


@transaction.atomic
def approve_work_order(wo, *, user=None, request=None):
    wo = WorkOrder.objects.select_for_update().get(pk=wo.pk)
    if wo.status != WorkOrder.Status.DRAFT:
        raise ValidationError("Only work orders awaiting approval can be approved.")
    check_work_order(wo)
    wo.status, wo.approved_by, wo.approved_at = WorkOrder.Status.OPEN, user, timezone.now()
    wo.save()
    audit.record("APPROVE", wo, user=user, request=request)
    return wo


@transaction.atomic
def unapprove_work_order(wo, *, user=None, request=None):
    wo = WorkOrder.objects.select_for_update().get(pk=wo.pk)
    if wo.status != WorkOrder.Status.OPEN:
        raise ValidationError("Only approved, open work orders can be sent back.")
    if ProductionLine.objects.filter(wo_line__work_order=wo).exclude(entry__status=ProductionEntry.Status.CANCELLED).exists():
        raise ValidationError("Production is entered against this work order; it cannot be changed.")
    wo.status, wo.approved_by, wo.approved_at = WorkOrder.Status.DRAFT, None, None
    wo.save()
    audit.record("UNAPPROVE", wo, user=user, request=request, changes={"status": "unapproved", "screen": "Work order"})
    return wo


@transaction.atomic
def close_work_order(wo, *, reason, user=None, request=None):
    """Legacy S4026 expire / carry forward: stop further production against the balance."""
    wo = WorkOrder.objects.select_for_update().get(pk=wo.pk)
    if wo.status == WorkOrder.Status.CLOSED:
        raise ValidationError("Already closed.")
    if not reason:
        raise ValidationError({"reason": "Give a reason for closing."})
    if ProductionLine.objects.filter(wo_line__work_order=wo, entry__status=ProductionEntry.Status.DRAFT).exists():
        raise ValidationError("A draft production entry uses this work order. Post or delete it first.")
    wo.status, wo.closed_at, wo.close_reason = WorkOrder.Status.CLOSED, timezone.now(), reason[:200]
    wo.save()
    audit.record("CLOSE", wo, user=user, request=request, changes={"reason": reason})
    return wo


def requirement(wo):
    """Material needed for the plan, and what production has used so far (legacy WODATAC)."""
    need = defaultdict(lambda: {"required": ZERO, "consumed": ZERO})
    info = {}
    for l in wo.lines.select_related("bom").prefetch_related("bom__lines__component__uom"):
        for b in l.bom.lines.all():
            need[b.component_id]["required"] += b.need_for(l.plan_qty)
            info[b.component_id] = (b.component, b.is_customer_supplied)
    used = (ProductionConsumption.objects.filter(line__wo_line__work_order=wo, line__entry__status=ProductionEntry.Status.POSTED)
            .values("item").annotate(t=Sum("qty")))
    for u in used:
        if u["item"] in need:
            need[u["item"]]["consumed"] += u["t"]
    rows = []
    for item_id, v in need.items():
        item, cs = info[item_id]
        rows.append({"item": item_id, "item_code": item.code, "item_name": item.name, "uom": item.uom.code, "customer_supplied": cs,
                     "required": str(v["required"]), "consumed": str(v["consumed"])})
    return sorted(rows, key=lambda r: r["item_code"])


def pending_wo_lines(company, *, location=None, item=None, exclude_entry=None):
    """Approved work order lines with a balance to produce (legacy vsPlan_PM)."""
    qs = (WorkOrderLine.objects.filter(work_order__company=company, work_order__status=WorkOrder.Status.OPEN)
          .select_related("work_order__party", "work_order__location", "item__uom", "bom", "machine").order_by("work_order__date", "id"))
    if location:
        qs = qs.filter(work_order__location=location)
    if item:
        qs = qs.filter(item=item)
    rows = []
    for l in qs:
        bal = l.balance_qty(exclude_entry)
        if bal <= 0:
            continue
        wo = l.work_order
        rows.append({
            "wo_line": l.pk, "work_order": wo.pk, "wo_number": wo.number, "wo_date": wo.date.isoformat(), "wo_type": wo.wo_type,
            "party_name": wo.party.name if wo.party_id else "", "lot_no": wo.lot_no, "location": wo.location_id, "location_code": wo.location.code,
            "item": l.item_id, "item_code": l.item.code, "item_name": l.item.name, "uom": l.item.uom.code,
            "bom": l.bom_id, "bom_rev": l.bom.rev_no, "machine": l.machine_id, "machine_code": l.machine.code if l.machine_id else "",
            "plan_qty": str(l.plan_qty), "balance_qty": str(bal), "output_location": l.bom.output_location_id,
            "cycle_time_sec": str(l.bom.cycle_time_sec),
        })
    return rows


# ---------------------------------------------------------------- production entry


def fill_consumption(line):
    """Material used for this line from its BOM (legacy backflush)."""
    line.consumption.all().delete()
    ProductionConsumption.objects.bulk_create(
        ProductionConsumption(line=line, item=b.component, location=b.issue_location or line.entry.from_location,
                              qty=b.need_for(line.prod_qty), is_customer_supplied=b.is_customer_supplied)
        for b in line.bom.lines.select_related("component", "issue_location") if b.qty)


def check_entry(entry):
    lines = list(entry.lines.select_related("wo_line__work_order", "item", "bom").prefetch_related("reasons__reason"))
    if not lines:
        raise ValidationError({"lines": "Add at least one line."})
    used = defaultdict(lambda: ZERO)
    for l in lines:
        wo = l.wo_line.work_order
        if wo.company_id != entry.company_id or wo.status != WorkOrder.Status.OPEN:
            raise ValidationError({"lines": f"Line {l.line_no}: work order {wo.number} is not approved and open."})
        if l.item_id != l.wo_line.item_id or l.bom_id != l.wo_line.bom_id:
            raise ValidationError({"lines": f"Line {l.line_no}: item does not match the work order."})
        if l.rej_qty > l.prod_qty:
            raise ValidationError({"lines": f"Line {l.line_no}: rejected quantity is more than produced."})
        used[l.wo_line_id] += l.prod_qty
        balance = l.wo_line.balance_qty(exclude_entry=entry)
        if used[l.wo_line_id] > balance:
            raise ValidationError({"lines": f"Line {l.line_no}: {l.item.code} on {wo.number} has only {balance} left to make."})
        rejected = sum((r.qty for r in l.reasons.all() if r.reason.kind == Reason.Kind.REJECTION), ZERO)
        if l.rej_qty and rejected != l.rej_qty:
            raise ValidationError({"lines": f"Line {l.line_no}: split the {l.rej_qty} rejected by reason (now {rejected})."})
        if not l.rej_qty and rejected:
            raise ValidationError({"lines": f"Line {l.line_no}: rejection reasons given but no rejected quantity."})
        down = sum((r.qty for r in l.reasons.all() if r.reason.kind == Reason.Kind.BREAKDOWN), ZERO)
        if down > l.hours and l.hours:
            raise ValidationError({"lines": f"Line {l.line_no}: breakdown hours ({down}) are more than the hours worked."})
        for r in l.reasons.all():
            if r.reason.company_id != entry.company_id:
                raise ValidationError({"lines": "A reason belongs to another company."})


@transaction.atomic
def post_entry(entry, *, user=None, request=None):
    entry = ProductionEntry.objects.select_for_update().select_related("company", "from_location").get(pk=entry.pk)
    if entry.status != ProductionEntry.Status.DRAFT:
        raise ValidationError("This production entry is already posted or cancelled.")
    entry.financial_year.check_date(entry.date)
    if entry.series.doc_type != "PE":
        raise ValidationError({"series": "Choose a production series."})
    # lock the work order lines so two entries cannot overshoot the plan together
    list(WorkOrderLine.objects.select_for_update().filter(production_lines__entry=entry))
    check_entry(entry)
    qs = quality_settings(entry.company)
    entry.number = NumberSeries.allocate(entry.series_id, entry.date)
    ref = f"Production {entry.number}"
    for l in entry.lines.select_related("item", "to_location", "entry__from_location", "wo_line__work_order__party"):
        fill_consumption(l)
        owner = _line_owner(l)
        for c in l.consumption.select_related("item", "location"):
            # the customer's own parts are used from their stock; chemicals and other material from own stock
            _move(entry.company, c.item, c.location, entry.date, qty_out=c.qty, reference=ref, source=entry,
                  owner=owner if c.is_customer_supplied else None)
        l.needs_qc = l.item.needs_inspection
        if l.needs_qc and qs.qc_hold_location is None:
            raise ValidationError(f"{l.item.code} needs inspection: set the QC hold store in Production settings first.")
        if l.rej_qty and qs.rejection_location is None:
            raise ValidationError("Set the rejection store in Production settings first.")
        _move(entry.company, l.item, qs.qc_hold_location if l.needs_qc else l.to_location, entry.date, qty_in=l.ok_qty, reference=ref,
              source=entry, owner=owner)
        if l.rej_qty:
            _move(entry.company, l.item, qs.rejection_location, entry.date, qty_in=l.rej_qty, reference=f"{ref} rejected", source=entry,
                  owner=owner)
        l.save(update_fields=["needs_qc"])
    entry.status, entry.posted_by, entry.posted_at = ProductionEntry.Status.POSTED, user, timezone.now()
    entry.save()
    audit.record("POST", entry, user=user, request=request, changes={"number": entry.number})
    return entry


@transaction.atomic
def cancel_entry(entry, *, reason, user=None, request=None):
    entry = ProductionEntry.objects.select_for_update().get(pk=entry.pk)
    if entry.status != ProductionEntry.Status.POSTED:
        raise ValidationError("Only posted production can be cancelled. Delete drafts instead.")
    if not reason:
        raise ValidationError({"reason": "Give a reason for cancelling."})
    entry.financial_year.check_date(entry.date)
    if Inspection.objects.filter(production_line__entry=entry, is_cancelled=False).exists():
        raise ValidationError("This production is already inspected. Cancel the inspection first.")
    _reverse(entry, f"Cancelled production {entry.number}")
    entry.status, entry.cancelled_at, entry.cancel_reason = ProductionEntry.Status.CANCELLED, timezone.now(), reason[:200]
    entry.save()
    audit.record("CANCEL", entry, user=user, request=request, changes={"reason": reason})
    return entry


# ---------------------------------------------------------------- inspection


def reading_ok(param, values):
    nums = []
    for v in values:
        if v in (None, ""):
            continue
        try:
            nums.append(Decimal(str(v)))
        except ArithmeticError:
            raise ValidationError({"readings": f"{param.parameter}: {v} is not a number."})
    if not nums:
        return None
    return all((param.lsl is None or n >= param.lsl) and (param.usl is None or n <= param.usl) for n in nums)


def pending_inspection(company):
    units = _units(company)
    lines = (ProductionLine.objects.filter(entry__company__in=units, entry__status=ProductionEntry.Status.POSTED, needs_qc=True)
             .exclude(inspections__is_cancelled=False)
             .select_related("entry", "item__uom", "machine", "operator", "wo_line__work_order__party").order_by("entry__date", "id"))
    return [_tag({
        "production_line": l.pk, "entry": l.entry_id, "entry_number": l.entry.number, "date": l.entry.date.isoformat(),
        "wo_number": l.wo_line.work_order.number, "lot_no": l.wo_line.work_order.lot_no,
        "party_name": l.wo_line.work_order.party.name if l.wo_line.work_order.party_id else "",
        "item": l.item_id, "item_code": l.item.code, "item_name": l.item.name, "uom": l.item.uom.code,
        "ok_qty": str(l.ok_qty), "machine_code": l.machine.code if l.machine_id else "", "operator_name": l.operator.name if l.operator_id else "",
        "age_days": (timezone.localdate() - l.entry.date).days,
    }, l.entry.company_id, units) for l in lines]


@transaction.atomic
def inspect(company, *, line, when, accepted, rejected, hold, reject_reason=None, hold_reason="", form_no="", remarks="",
            readings=(), challan_no="", plating_type=None, colour=None, user=None, request=None):
    line = ProductionLine.objects.select_for_update().select_related("entry", "item", "to_location").get(pk=line.pk)
    if line.entry.company_id != company.pk or line.entry.status != ProductionEntry.Status.POSTED or not line.needs_qc:
        raise ValidationError("This production lot is not waiting for inspection.")
    if Inspection.objects.filter(production_line=line, is_cancelled=False).exists():
        raise ValidationError("This lot is already inspected.")
    if when < line.entry.date:
        raise ValidationError({"date": "Inspection cannot be before the production date."})
    if min(accepted, rejected, hold) < 0 or accepted + rejected + hold != line.ok_qty:
        raise ValidationError({"accepted_qty": f"Accepted + rejected + on hold must equal the lot quantity ({line.ok_qty})."})
    if rejected and reject_reason is None:
        raise ValidationError({"reject_reason": "Choose the rejection reason."})
    if hold and not hold_reason:
        raise ValidationError({"hold_reason": "Say why the parts are on hold."})
    qs = quality_settings(company)
    if rejected and qs.rejection_location is None:
        raise ValidationError("Set the rejection store in Production settings first.")
    plan = InspectionPlan.current(line.item)
    params = {p.pk: p for p in (plan.parameters.all() if plan else [])}
    all_ok = True
    rows = []
    for r in readings:
        p = params.get(int(r.get("parameter") or 0))
        if p is None:
            raise ValidationError({"readings": "A reading is for a parameter not on the current check sheet."})
        values = [v for v in (r.get("values") or [])][:30]
        auto = reading_ok(p, values) if p.is_measured else None
        ok = auto if auto is not None else bool(r.get("is_ok", True))
        all_ok &= ok
        rows.append(InspectionReading(parameter=p, values=values, observation=str(r.get("observation") or "")[:100], is_ok=ok))
    result = Inspection.Result.HOLD if hold else (Inspection.Result.NG if rejected or not all_ok else Inspection.Result.OK)
    insp = Inspection.objects.create(
        company=company, production_line=line, plan=plan, date=when, form_no=form_no[:30], accepted_qty=accepted, rejected_qty=rejected,
        hold_qty=hold, reject_reason=reject_reason if rejected else None, hold_reason=hold_reason if hold else "", result=result,
        remarks=remarks[:200], inspected_by=user, challan_no=(challan_no or "").strip()[:60],
        # The finish comes from the item unless the inspector changed it for this lot.
        plating_type=(line.item.plating_type if plating_type is None else plating_type).strip()[:60],
        colour=(line.item.colour if colour is None else colour).strip()[:40],
    )
    for row in rows:
        row.inspection = insp
    InspectionReading.objects.bulk_create(rows)
    ref = f"QC {line.entry.number}"
    owner = _line_owner(line)
    _move(company, line.item, qs.qc_hold_location, when, qty_out=accepted + rejected, reference=ref, source=insp, owner=owner)
    _move(company, line.item, line.to_location, when, qty_in=accepted, reference=ref, source=insp, owner=owner)
    if rejected:
        _move(company, line.item, qs.rejection_location, when, qty_in=rejected, reference=f"{ref} rejected", source=insp, owner=owner)
    audit.record("CREATE", insp, user=user, request=request, changes={"result": result})
    return insp


@transaction.atomic
def cancel_inspection(insp, *, user=None, request=None):
    insp = Inspection.objects.select_for_update().get(pk=insp.pk)
    if insp.is_cancelled:
        raise ValidationError("Already cancelled.")
    if insp.decision_at:
        raise ValidationError("A decision is already taken on the held parts; it cannot be undone here.")
    _reverse(insp, "Cancelled QC")
    insp.is_cancelled = True
    insp.save(update_fields=["is_cancelled"])
    audit.record("CANCEL", insp, user=user, request=request)
    return insp


@transaction.atomic
def decide(insp, *, ok, reject, rework, remarks, reject_reason=None, user=None, request=None):
    """Deviation approval and disposition of held parts (legacy S1521 + S1503 in one step)."""
    insp = Inspection.objects.select_for_update().select_related("production_line__item", "production_line__to_location", "company").get(pk=insp.pk)
    if insp.is_cancelled or not insp.hold_qty:
        raise ValidationError("There are no parts on hold in this inspection.")
    if insp.decision_at:
        raise ValidationError("A decision is already recorded.")
    if min(ok, reject, rework) < 0 or ok + reject + rework != insp.hold_qty:
        raise ValidationError({"dev_ok_qty": f"OK + reject + rework must equal the parts on hold ({insp.hold_qty})."})
    if not remarks:
        raise ValidationError({"decision_remarks": "Write the decision (e.g. who approved the deviation and why)."})
    qs = quality_settings(insp.company)
    if reject and qs.rejection_location is None:
        raise ValidationError("Set the rejection store in Production settings first.")
    if rework and qs.rework_location is None:
        raise ValidationError("Set the rework store in Production settings first.")
    line = insp.production_line
    when = timezone.localdate()
    ref = f"Hold decision QC {insp.pk}"
    owner = _line_owner(line)
    _move(insp.company, line.item, qs.qc_hold_location, when, qty_out=insp.hold_qty, reference=ref, source=insp, owner=owner)
    _move(insp.company, line.item, line.to_location, when, qty_in=ok, reference=ref, source=insp, owner=owner)
    if reject:
        _move(insp.company, line.item, qs.rejection_location, when, qty_in=reject, reference=ref, source=insp, owner=owner)
    if rework:
        _move(insp.company, line.item, qs.rework_location, when, qty_in=rework, reference=ref, source=insp, owner=owner)
    insp.dev_ok_qty, insp.dev_reject_qty, insp.dev_rework_qty = ok, reject, rework
    if reject and reject_reason is not None and insp.reject_reason_id is None:
        insp.reject_reason = reject_reason
    insp.decision_remarks, insp.decision_at, insp.decision_by = remarks[:200], timezone.now(), user
    insp.save()
    audit.record("UPDATE", insp, user=user, request=request, changes={"ok": str(ok), "reject": str(reject), "rework": str(rework)})
    return insp


# ---------------------------------------------------------------- reports


def production_register(company, start, end, *, machine=None, operator=None, shift=None, item=None):
    """Legacy S4005 / S4025: posted production lines in a period."""
    units = _units(company)
    qs = (ProductionLine.objects.filter(entry__company__in=units, entry__status=ProductionEntry.Status.POSTED,
                                        entry__date__gte=start, entry__date__lte=end)
          .select_related("entry__shift", "item__uom", "machine", "operator", "wo_line__work_order__party")
          .prefetch_related("reasons__reason").order_by("entry__date", "entry_id", "line_no"))
    for field, value in (("machine", machine), ("operator", operator), ("entry__shift", shift), ("item", item)):
        if value:
            qs = qs.filter(**{field: value})
    rows = []
    for l in qs:
        wo = l.wo_line.work_order
        rows.append(_tag({
            "id": l.pk, "entry": l.entry_id, "date": l.entry.date.isoformat(), "number": l.entry.number,
            "shift": l.entry.shift.code if l.entry.shift_id else "", "wo_number": wo.number, "wo_type": wo.wo_type,
            "party_name": wo.party.name if wo.party_id else "", "item_code": l.item.code, "item_name": l.item.name, "uom": l.item.uom.code,
            "machine": l.machine.code if l.machine_id else "", "operator": l.operator.name if l.operator_id else "",
            "prod_qty": str(l.prod_qty), "rej_qty": str(l.rej_qty), "ok_qty": str(l.ok_qty), "hours": str(l.hours),
            "rej_pct": str((l.rej_qty * 100 / l.prod_qty).quantize(Decimal("0.01"))) if l.prod_qty else "0",
            "reasons": ", ".join(f"{r.reason.name} {r.qty.normalize():f}" for r in l.reasons.all() if r.reason.kind == "R"),
            "breakdown": ", ".join(f"{r.reason.name} {r.qty.normalize():f} h" for r in l.reasons.all() if r.reason.kind == "B"),
        }, l.entry.company_id, units))
    return rows


def plan_vs_actual(company, start, end, *, status=None):
    """Legacy S4015 / S4029: plan quantity against posted production, per work order line."""
    units = _units(company)
    qs = (WorkOrderLine.objects.filter(work_order__company__in=units, work_order__date__gte=start, work_order__date__lte=end)
          .exclude(work_order__status=WorkOrder.Status.DRAFT)
          .select_related("work_order__party", "work_order__location", "item__uom", "machine").order_by("work_order__date", "id"))
    if status:
        qs = qs.filter(work_order__status=status)
    rows = []
    for l in qs:
        posted = l.production_lines.filter(entry__status=ProductionEntry.Status.POSTED).aggregate(p=Sum("prod_qty"), r=Sum("rej_qty"))
        made, rej = posted["p"] or ZERO, posted["r"] or ZERO
        wo = l.work_order
        rows.append(_tag({
            "work_order": wo.pk, "wo_number": wo.number, "date": wo.date.isoformat(), "status": wo.status, "status_display": wo.get_status_display(),
            "wo_type": wo.wo_type, "party_name": wo.party.name if wo.party_id else "", "location_code": wo.location.code, "lot_no": wo.lot_no,
            "item_code": l.item.code, "item_name": l.item.name, "uom": l.item.uom.code, "machine": l.machine.code if l.machine_id else "",
            "plan_qty": str(l.plan_qty), "produced_qty": str(made), "rejected_qty": str(rej), "ok_qty": str(made - rej),
            "balance_qty": str(max(l.plan_qty - made, ZERO)),
            "achieved_pct": str((made * 100 / l.plan_qty).quantize(Decimal("0.1"))) if l.plan_qty else None,
        }, wo.company_id, units))
    return rows


def rejection_analysis(company, start, end, *, group="reason"):
    """Legacy S1526: rejected quantity in production and at QC, grouped by reason, item, machine or operator."""
    units = _units(company)
    totals = defaultdict(lambda: {"production": ZERO, "qc": ZERO, "produced": ZERO})
    lines = (ProductionLine.objects.filter(entry__company__in=units, entry__status=ProductionEntry.Status.POSTED,
                                           entry__date__gte=start, entry__date__lte=end)
             .select_related("item", "machine", "operator").prefetch_related("reasons__reason"))

    def key(l, reason=None):
        if group == "item":
            return f"{l.item.code} {l.item.name}"
        if group == "machine":
            return l.machine.code if l.machine_id else "(no machine)"
        if group == "operator":
            return l.operator.name if l.operator_id else "(no operator)"
        return reason.name if reason else "(no reason)"

    for l in lines:
        if group != "reason":
            totals[key(l)]["produced"] += l.prod_qty
            totals[key(l)]["production"] += l.rej_qty
        else:
            for r in l.reasons.all():
                if r.reason.kind == "R":
                    totals[key(l, r.reason)]["production"] += r.qty
    for i in (Inspection.objects.filter(company__in=units, is_cancelled=False, date__gte=start, date__lte=end)
              .select_related("production_line__item", "production_line__machine", "production_line__operator", "reject_reason")):
        rejected = i.rejected_qty + i.dev_reject_qty
        if rejected:
            totals[key(i.production_line, i.reject_reason)]["qc"] += rejected
    rows = [{"key": k, "production": str(v["production"]), "qc": str(v["qc"]), "total": str(v["production"] + v["qc"]),
             "produced": str(v["produced"]) if group != "reason" else None,
             "rej_pct": str(((v["production"] + v["qc"]) * 100 / v["produced"]).quantize(Decimal("0.01"))) if v["produced"] else None}
            for k, v in totals.items() if v["production"] or v["qc"]]
    return sorted(rows, key=lambda r: -Decimal(r["total"]))
