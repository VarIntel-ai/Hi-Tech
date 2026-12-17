"""E-way bills made directly on the e-way bill system (no IRN).

Used for job work invoices (every line is a service, so the IRN route is refused),
delivery challans and goods sent out for job work. For a job work invoice the
goods moving are the customer's own parts, so the e-way bill carries their value
(from the 57F4 challans) plus the invoice total, as High Tech files them today.
"""

from collections import OrderedDict
from datetime import timedelta
from decimal import Decimal

from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils import timezone

from apps.core import audit
from apps.core.seller import is_own_gstin, seller_for, seller_of

from .models import EwayBill, EwayBillLine
from .providers import ProviderError, get_provider
from .services import EWB_CANCEL_REASONS, VEHICLE_REASONS, _clean_vehicle

CANCEL_WINDOW = timedelta(hours=24)
TOLERANCE = Decimal("1.00")
ZERO = Decimal(0)


def _money(value):
    return Decimal(value or 0).quantize(Decimal("0.01"))


def _goods_hsn(item):
    """The item's goods HSN (item master), else its HSN when that is goods, else for a service code (job work SAC 99...)
    the goods HSN used on its last e-way bill."""
    if getattr(item, "goods_hsn", ""):
        return item.goods_hsn
    code = item.hsn.code if item.hsn_id else ""
    if code and not item.hsn.is_service:
        return code
    last = (EwayBillLine.objects.filter(item=item, ewb__status=EwayBill.Status.GENERATED)
            .exclude(hsn_code__startswith="99").order_by("-ewb__ewb_date").values_list("hsn_code", flat=True).first())
    return last or ""


def _rates(invoice, gst_rate):
    if invoice.igst_amount > 0:
        return {"cgst_rate": ZERO, "sgst_rate": ZERO, "igst_rate": gst_rate}
    half = (Decimal(gst_rate) / 2).quantize(Decimal("0.01"))
    return {"cgst_rate": half, "sgst_rate": half, "igst_rate": ZERO}


def _from_company(company, seller=None):
    """Part A "from": the seller (a plant with its own GSTIN, or the company)."""
    s = seller or seller_for(company)
    return {
        "from_gstin": s.gstin, "from_name": s.legal_name[:100], "from_address": s.address[:120],
        "from_place": s.city[:50], "from_pincode": s.pincode, "from_state": s.state.pk,
    }


def own_gstin(ewb):
    """Our GSTIN on this e-way bill, the one the portal login is for: "from" when we send, "to" when we receive."""
    g = ewb.from_gstin if ewb.supply_type == "O" else ewb.to_gstin
    # Same PAN = one of our registrations, even if the plant master has moved on since.
    return g if g == ewb.company.gstin or is_own_gstin(ewb.company, g) else ewb.company.gstin


def prefill_from_party(company, party):
    """Part A for a challan or other document to a party, with no lines yet."""
    data = {
        "supply_type": "O", "sub_supply_type": 4, "doc_type": "CHL", "doc_no": "", "doc_date": timezone.localdate(),
        "transaction_type": 1, **_from_company(company), "party": party.pk if party else None, "lines": [],
        "total_value": "0.00", "cgst_value": "0.00", "sgst_value": "0.00", "igst_value": "0.00", "cess_value": "0.00",
        "other_value": "0.00", "total_inv_value": "0.00", "trans_mode": "1", "distance_km": 0,
    }
    if party is not None:
        data.update({
            "to_gstin": party.gstin or "URP", "to_name": party.name[:100],
            "to_address": ", ".join(p for p in [party.address1, party.address2] if p)[:120],
            "to_place": party.city[:50], "to_pincode": party.pincode, "to_state": party.state_id,
        })
    return data


# The note on an e-way bill made from an invoice that has service lines (e.g. job work SAC 998898, freight).
SERVICES_LEFT_OUT = ("Services on the invoice and IRN are left out: an e-way bill is only for goods, "
                     "not for services.")
EWB_LIMIT = Decimal("50000")


def ewb_need(invoice):
    """Whether this invoice's consignment needs an e-way bill: goods moving worth over Rs 50,000. A job work bill
    moves the customer's parts (their challan value) with the bill; a bill of services only moves nothing."""
    if invoice.job_work:
        goods = sum((r.value for r in invoice.job_work_returns.all()), ZERO) + invoice.grand_total
        has_goods = invoice.job_work_returns.exists()
    else:
        lines = [l for l in invoice.lines.select_related("item__hsn") if not l.item.hsn.is_service]
        has_goods = bool(lines)
        goods = invoice.grand_total if has_goods else ZERO
    goods = _money(goods)
    if not has_goods:
        return {"needed": False, "goods_value": "0.00", "why": "Services only: no goods move, so no e-way bill."}
    if goods > EWB_LIMIT:
        return {"needed": True, "goods_value": str(goods), "why": f"Goods worth Rs {goods} move (over Rs 50,000): e-way bill needed."}
    return {"needed": False, "goods_value": str(goods), "why": f"Goods worth Rs {goods} move (Rs 50,000 or less): no e-way bill needed."}


def prefill_from_invoice(invoice):
    """Part A and B from a posted invoice. Job work: the customer's parts (value from their
    challans) are the goods; the invoice total is added on top."""
    data = prefill_from_party(invoice.company, invoice.party)
    data.update(_from_company(invoice.company, seller_of(invoice)))  # a plant with its own GSTIN sends under it
    data.update({
        "invoice": invoice.pk, "doc_type": "INV", "doc_no": invoice.number, "doc_date": invoice.date,
        "to_gstin": invoice.bill_gstin or "URP", "to_name": (invoice.bill_name or invoice.party.name)[:100],
        "distance_km": invoice.distance_km, "trans_mode": invoice.transport_mode or "1",
        "vehicle_no": invoice.vehicle_no, "transporter_id": invoice.transporter_gstin,
        "transporter_name": invoice.transporter_name, "trans_doc_no": invoice.lr_no, "trans_doc_date": invoice.lr_date,
        "vehicle_type": invoice.vehicle_type or "R", "transaction_type": invoice.ewb_transaction_type(),
    })
    if invoice.distance_auto:
        data["distance_km"] = 0
    disp = invoice.dispatch_from()
    if disp is not None:
        data.update({"from_address": disp["address"][:120], "from_place": (disp["place"] or "")[:50],
                     "from_pincode": disp["pincode"]})  # same state: another state would be a separate GSTIN
    ship = invoice.ship_to
    if ship is not None:
        data.update({
            "to_address": ", ".join(p for p in [ship.address1, getattr(ship, "address2", "")] if p)[:120],
            "to_place": ship.city[:50], "to_pincode": ship.pincode, "ship_to_state": ship.state_id,
        })
    taxes = {"cgst_value": invoice.cgst_amount, "sgst_value": invoice.sgst_amount,
             "igst_value": invoice.igst_amount, "cess_value": invoice.cess_amount}
    tax_total = sum(taxes.values(), ZERO)
    lines = []
    if invoice.job_work:
        grouped = OrderedDict()
        for r in invoice.job_work_returns.select_related("receipt_line__item__hsn", "receipt_line__item__uom", "invoice_line"):
            item = r.receipt_line.item
            row = grouped.setdefault(item.pk, {
                "item": item.pk, "product_name": item.name[:100], "product_desc": item.code[:100],
                "hsn_code": _goods_hsn(item), "qty": ZERO, "unit": item.uom.gst_uqc if item.uom_id else "NOS",
                "taxable_value": ZERO, **_rates(invoice, r.invoice_line.gst_rate), "cess_rate": ZERO,
            })
            row["qty"] += r.qty
            row["taxable_value"] += r.value
        lines = list(grouped.values())
        goods = sum((l["taxable_value"] for l in lines), ZERO)
        data.update({"total_value": goods, "other_value": invoice.grand_total - tax_total,
                     "total_inv_value": goods + invoice.grand_total,
                     "remarks": "Customer's parts returned after job work. " + SERVICES_LEFT_OUT})
    else:
        skipped = False
        for line in invoice.lines.select_related("item__hsn", "item__uom"):
            if line.item.hsn.is_service:
                skipped = True
                continue
            lines.append({
                "item": line.item_id, "product_name": (line.description or line.item.name)[:100], "product_desc": "",
                "hsn_code": line.hsn_code, "qty": line.qty, "unit": line.uqc or "NOS", "taxable_value": line.taxable_value,
                **_rates(invoice, line.gst_rate), "cess_rate": line.cess_rate,
            })
        goods = sum((l["taxable_value"] for l in lines), ZERO)
        data.update({"total_value": goods, "other_value": invoice.grand_total - goods - tax_total,
                     "total_inv_value": invoice.grand_total})
        if skipped:
            data["remarks"] = SERVICES_LEFT_OUT
    data.update(taxes)
    data["lines"] = lines
    return data


def prefill_from_purchase_return(ret):
    """Part A and B for goods going back to a supplier: outward, sub type Others ("Purchase return")."""
    data = prefill_from_party(ret.company, ret.party)
    data.update({
        "purchase_return": ret.pk, "sub_supply_type": 8, "sub_supply_desc": "Purchase return", "doc_type": "CHL",
        "doc_no": ret.number, "doc_date": ret.date, "vehicle_no": ret.vehicle_no, "transporter_name": ret.transporter[:100],
        "remarks": (f"Return against bill {ret.bill.bill_no}" if ret.bill_id else "Goods returned to supplier")[:200],
    })
    lines = []
    for line in ret.lines.select_related("item__hsn", "item__uom"):
        if line.item.hsn_id and line.item.hsn.is_service:
            continue
        lines.append({
            "item": line.item_id, "product_name": (line.description or line.item.name)[:100], "product_desc": line.item.code[:100],
            "hsn_code": line.hsn_code or _goods_hsn(line.item), "qty": line.qty,
            "unit": line.uqc or (line.item.uom.gst_uqc if line.item.uom_id else "NOS"), "taxable_value": line.taxable_value,
            **_rates(ret, line.gst_rate), "cess_rate": line.cess_rate,
        })
    goods = sum((l["taxable_value"] for l in lines), ZERO)
    taxes = {"cgst_value": ret.cgst_amount, "sgst_value": ret.sgst_amount, "igst_value": ret.igst_amount, "cess_value": ret.cess_amount}
    data.update(taxes)
    data.update({"total_value": goods, "other_value": ret.grand_total - goods - sum(taxes.values(), ZERO),
                 "total_inv_value": ret.grand_total, "lines": lines})
    return data


def check(ewb):
    """Rules the e-way bill system applies, checked here so the clerk gets a clear message."""
    errors = {}
    lines = list(ewb.lines.all())
    if not lines:
        errors["lines"] = "Add at least one item."
    elif all(l.hsn_code.startswith("99") for l in lines):
        errors["lines"] = "At least one item must have the HSN code of goods (not a 99... service code)."
    for l in lines:
        if not l.hsn_code or not l.hsn_code.isdigit():
            errors["lines"] = f"Line {l.line_no}: give the HSN code of {l.product_name}."
    line_sum = sum((l.taxable_value for l in lines), ZERO)
    if abs(line_sum - ewb.total_value) > TOLERANCE:
        errors["total_value"] = f"Taxable value {ewb.total_value} does not match the items ({line_sum})."
    parts = ewb.total_value + ewb.cgst_value + ewb.sgst_value + ewb.igst_value + ewb.cess_value + ewb.other_value
    if abs(parts - ewb.total_inv_value) > TOLERANCE:
        errors["total_inv_value"] = f"Total {ewb.total_inv_value} should be taxable value + taxes + other ({parts})."
    if ewb.trans_mode == "1" and not ewb.vehicle_no and not ewb.transporter_id:
        errors["vehicle_no"] = "Give the vehicle number, or the transporter's GSTIN to let them fill it in."
    if ewb.trans_mode in ("2", "3", "4") and not ewb.trans_doc_no:
        errors["trans_doc_no"] = "Rail, air and ship need the transport document number."
    if ewb.distance_km > 4000:
        errors["distance_km"] = "Distance must be at most 4000 km."
    if ewb.sub_supply_type == 1 and ewb.doc_type not in ("INV", "BIL"):
        errors["doc_type"] = "A supply needs a tax invoice or bill of supply. For a challan choose the sub type Job work, Own use or Others."
    if ewb.supply_type == "O" and ewb.sub_supply_type in (2, 6, 7):
        errors["sub_supply_type"] = "This sub type is only for inward movement."
    if ewb.invoice_id and getattr(getattr(ewb.invoice, "einvoice", None), "ewb_active", False):
        errors["invoice"] = "This invoice already has an e-way bill made with its e-invoice."
    if ewb.sub_supply_type == 8 and not ewb.sub_supply_desc:
        errors["sub_supply_desc"] = "Describe the sub type when it is Others."
    if not ewb.from_pincode or not ewb.to_pincode:
        errors["to_pincode"] = "Both PIN codes are needed."
    else:
        from apps.core.pincodes import check_eway_bill

        errors.update(check_eway_bill(ewb))  # the portal refuses a PIN code of another state
    if ewb.invoice_id and ewb.invoice.status != "P":
        errors["invoice"] = "The invoice must be posted first."
    if ewb.invoice_id and EwayBill.objects.filter(invoice=ewb.invoice, status=EwayBill.Status.GENERATED).exclude(pk=ewb.pk).exists():
        errors["invoice"] = "This invoice already has an active e-way bill."
    if errors:
        raise ValidationError(errors)


def _num(value):
    return float(_money(value))


def _pin(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return 999999


def build(ewb):
    """The request in the NIC e-way bill schema."""
    body = {
        "supplyType": ewb.supply_type, "subSupplyType": str(ewb.sub_supply_type), "subSupplyDesc": ewb.sub_supply_desc,
        "docType": ewb.doc_type, "docNo": ewb.doc_no, "docDate": ewb.doc_date.strftime("%d/%m/%Y"),
        "fromGstin": ewb.from_gstin, "fromTrdName": ewb.from_name, "fromAddr1": ewb.from_address[:120],
        "fromPlace": ewb.from_place, "fromPincode": _pin(ewb.from_pincode),
        "fromStateCode": int(ewb.from_state.code), "actFromStateCode": int(ewb.from_state.code),
        "toGstin": ewb.to_gstin or "URP", "toTrdName": ewb.to_name, "toAddr1": ewb.to_address[:120],
        "toPlace": ewb.to_place, "toPincode": _pin(ewb.to_pincode), "toStateCode": int(ewb.to_state.code),
        "actToStateCode": int((ewb.ship_to_state or ewb.to_state).code),
        "transactionType": ewb.transaction_type,
        "totalValue": _num(ewb.total_value), "cgstValue": _num(ewb.cgst_value), "sgstValue": _num(ewb.sgst_value),
        "igstValue": _num(ewb.igst_value), "cessValue": _num(ewb.cess_value), "cessNonAdvolValue": 0,
        "otherValue": _num(ewb.other_value), "totInvValue": _num(ewb.total_inv_value),
        "transMode": ewb.trans_mode, "transDistance": str(ewb.distance_km),
        "transporterId": ewb.transporter_id.upper(), "transporterName": ewb.transporter_name,
        "transDocNo": ewb.trans_doc_no, "transDocDate": ewb.trans_doc_date.strftime("%d/%m/%Y") if ewb.trans_doc_date and ewb.trans_doc_no else "",
        "vehicleNo": _clean_vehicle(ewb.vehicle_no), "vehicleType": ewb.vehicle_type if ewb.vehicle_no else "",
        "itemList": [
            {
                "productName": l.product_name, "productDesc": l.product_desc or l.product_name, "hsnCode": int(l.hsn_code),
                "quantity": float(l.qty), "qtyUnit": l.unit or "NOS", "taxableAmount": _num(l.taxable_value),
                "cgstRate": float(l.cgst_rate), "sgstRate": float(l.sgst_rate), "igstRate": float(l.igst_rate),
                "cessRate": float(l.cess_rate), "cessNonadvol": 0,
            }
            for l in ewb.lines.all()
        ],
    }
    return {k: v for k, v in body.items() if v not in ("", None)}


def live_ewb_no(invoice):
    """The live e-way bill number of an invoice, made with its IRN or on its own; "" when none.
    One bill moves on one e-way bill at a time."""
    from apps.gst.models import EInvoice

    einv = EInvoice.objects.filter(invoice=invoice).first()
    if einv is not None and einv.ewb_no and einv.ewb_active:
        return einv.ewb_no
    other = EwayBill.objects.filter(invoice=invoice, status=EwayBill.Status.GENERATED).first()
    return other.ewb_no if other else ""


@transaction.atomic
def generate(ewb, *, user=None):
    ewb = EwayBill.objects.select_for_update(of=("self",)).select_related("company", "from_state", "to_state", "ship_to_state", "invoice").get(pk=ewb.pk)
    if ewb.status != EwayBill.Status.DRAFT:
        raise ValidationError("This e-way bill has already been generated.")
    live = live_ewb_no(ewb.invoice) if ewb.invoice_id else ""
    if live:
        raise ValidationError(f"E-way bill {live} is already live for invoice {ewb.invoice.number}. "
                              "Change its vehicle, or cancel it first.")
    check(ewb)
    body = build(ewb)
    ewb.request_payload = body
    provider = get_provider()
    try:
        result = provider.generate_bill(own_gstin(ewb), body)
    except ProviderError as exc:
        # The portal may have made it and the reply got lost (timeout), or this is a retry of such a case:
        # ask the portal before giving up, so a second e-way bill is never made for the same document.
        result = _recover(provider.find_bill, own_gstin(ewb), body.get("docType", ""), body.get("docNo", ""))
        if result is None:
            raise ValidationError(f"E-way bill not generated: {exc}")
        audit.record("EWAYBILL", ewb, user=user, changes={"result": "recovered", "ewb_no": result.ewb_no, "error": str(exc)})
    ewb.status = EwayBill.Status.GENERATED
    ewb.ewb_no, ewb.ewb_date, ewb.valid_until = result.ewb_no, result.ewb_date, result.valid_until
    ewb.vehicle_no = _clean_vehicle(ewb.vehicle_no)
    ewb.response, ewb.error = result.raw, ""
    ewb.save()
    audit.record("EWAYBILL", ewb, user=user, changes={"result": "generated", "ewb_no": ewb.ewb_no})
    return ewb


def _recover(lookup, *args):
    """Ask the portal for an e-way bill it already made; None when there is none or the portal can't be asked."""
    try:
        return lookup(*args)
    except (ProviderError, NotImplementedError):
        return None


def check_cancellable(ewb):
    if ewb.ewb_date and timezone.now() - ewb.ewb_date > CANCEL_WINDOW:
        raise ValidationError(f"E-way bill {ewb.ewb_no} is more than 24 hours old and cannot be cancelled on the portal.")


def check_invoice_cancellable(invoice):
    for ewb in EwayBill.objects.filter(invoice=invoice, status=EwayBill.Status.GENERATED):
        check_cancellable(ewb)


def cancel(ewb, *, reason_code=2, remarks="", user=None):
    if ewb.status != EwayBill.Status.GENERATED:
        raise ValidationError("Only a generated e-way bill can be cancelled.")
    check_cancellable(ewb)
    reason = EWB_CANCEL_REASONS.get(int(reason_code), "")
    try:
        result = get_provider().cancel_ewb(own_gstin(ewb), ewb.ewb_no, int(reason_code), remarks or reason)
    except ProviderError as exc:
        raise ValidationError(f"E-way bill not cancelled: {exc}")
    ewb.status, ewb.cancelled_at = EwayBill.Status.CANCELLED, timezone.now()
    ewb.cancel_reason = (f"{reason}: {remarks}" if remarks else reason)[:60]
    ewb.response = {**ewb.response, "cancel": result}
    ewb.save()
    audit.record("EWAYBILL", ewb, user=user, changes={"result": "cancelled", "ewb_no": ewb.ewb_no})
    return ewb


def update_vehicle(ewb, *, vehicle_no, from_place, reason_code="1", reason_remarks="", trans_mode="1",
                   trans_doc_no="", trans_doc_date=None, user=None):
    if ewb.status != EwayBill.Status.GENERATED:
        raise ValidationError("Only a generated e-way bill can have its vehicle changed.")
    vehicle_no = _clean_vehicle(vehicle_no)
    if not vehicle_no:
        raise ValidationError({"vehicle_no": "Give the new vehicle number."})
    details = {
        "vehicleNo": vehicle_no, "fromPlace": from_place[:50], "fromState": int(ewb.from_state.code),
        "reasonCode": str(reason_code), "reasonRem": (reason_remarks or VEHICLE_REASONS.get(str(reason_code), ""))[:50],
        "transMode": trans_mode, "transDocNo": trans_doc_no,
        "transDocDate": trans_doc_date.strftime("%d/%m/%Y") if trans_doc_date else "", "vehicleType": "R",
    }
    try:
        result = get_provider().update_vehicle(own_gstin(ewb), ewb.ewb_no, details)
    except ProviderError as exc:
        raise ValidationError(f"Vehicle not updated: {exc}")
    old = ewb.vehicle_no
    ewb.vehicle_no, ewb.trans_mode = vehicle_no, trans_mode
    if result.valid_until:
        ewb.valid_until = result.valid_until
    ewb.response = {**ewb.response, "vehicle": result.raw}
    ewb.save()
    audit.record("EWAYBILL", ewb, user=user, changes={"vehicle": [old, vehicle_no]})
    return ewb


def cancel_for_invoice(invoice, *, user=None):
    """When an invoice is cancelled, its active stand-alone e-way bills go too."""
    for ewb in EwayBill.objects.filter(invoice=invoice, status=EwayBill.Status.GENERATED):
        cancel(ewb, reason_code=2, remarks=f"Invoice {invoice.number} cancelled", user=user)
