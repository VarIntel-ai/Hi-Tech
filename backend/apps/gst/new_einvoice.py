"""The three ways to make an e-invoice from the E-invoice list's New button:

* direct   - a posted bill or note of the ERP that has no IRN yet: the ERP asks the IRP for it now;
* recorded - the IRN was made on the government IRP portal itself (portal-only day, urgent case): enter it here;
* manual   - a document that is not in the ERP, typed in by hand and sent to the IRP.
"""

import re
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal

from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils import timezone

from apps.core import audit
from apps.core.models import State
from apps.core.seller import seller_for
from apps.sales.models import DocStatus, SalesInvoice, SalesNote

from . import services
from .models import EInvoice

GSTIN_RE = re.compile(r"^[0-9]{2}[0-9A-Z]{13}$")
HSN_RE = re.compile(r"^(\d{4}|\d{6}|\d{8})$")


def _doc(company, kind, doc_id):
    model = SalesInvoice if kind == "invoice" else SalesNote if kind == "note" else None
    if model is None:
        raise ValidationError({"document_type": "Choose an invoice or a note."})
    doc = model.objects.filter(company=company, pk=doc_id).first()
    if doc is None:
        raise ValidationError({"document_id": "No such document in this company."})
    if doc.status != DocStatus.POSTED:
        raise ValidationError({"document_id": "Only posted documents get an IRN."})
    return doc


def candidates(company, search="", limit=50):
    """Posted bills and notes without a live IRN: what the direct and recorded routes can pick from."""
    out = []
    for model, kind in ((SalesInvoice, "invoice"), (SalesNote, "note")):
        qs = (model.objects.filter(company=company, status=DocStatus.POSTED)
              .exclude(einvoice__status__in=[EInvoice.Status.GENERATED, EInvoice.Status.CANCELLED])
              .select_related("einvoice").order_by("-date", "-id"))
        if search:
            qs = qs.filter(number__icontains=search) | qs.filter(bill_name__icontains=search)
        # An IRN is only for registered buyers (and exports, whose buyer is URP): the rest are left out.
        from django.db.models import Q

        export = Q(invoice_type__in=("EXPWP", "EXPWOP")) if model is SalesInvoice else Q(pk__in=[])
        qs = qs.filter(export | (~Q(bill_gstin="") & ~Q(bill_gstin="URP")))
        for d in qs[:limit]:
            einv = getattr(d, "einvoice", None)
            out.append({
                "document_type": kind, "document_id": d.pk, "number": d.number, "date": d.date,
                "party_name": d.bill_name, "gstin": d.bill_gstin, "amount": str(d.grand_total),
                "einvoice_id": einv.pk if einv else None, "status": einv.status if einv else "",
                "error": einv.error if einv else "",
            })
    out.sort(key=lambda r: (r["date"], r["number"]), reverse=True)
    return out[:limit]


@transaction.atomic
def start_direct(company, kind, doc_id, *, user=None):
    """Ask the IRP for the IRN of a posted ERP document now."""
    doc = _doc(company, kind, doc_id)
    einv = EInvoice.objects.select_for_update().filter(**{kind: doc}).first()
    if einv is None:
        if kind == "invoice":
            from apps.sales.services import start_einvoice

            einv = start_einvoice(doc, user=user)
        else:
            einv = EInvoice.objects.create(company=company, note=doc, next_attempt_at=timezone.now())
    if einv.status == EInvoice.Status.GENERATED:
        raise ValidationError("This document already has an IRN.")
    if einv.status == EInvoice.Status.CANCELLED:
        raise ValidationError("This document's IRN was cancelled. A cancelled IRN cannot be made again for the same number.")
    return services.retry(einv, user=user)


@transaction.atomic
def record_portal_irn(company, kind, doc_id, *, irn, ack_no, ack_date, signed_qr="", user=None):
    """Enter an IRN that was made on the IRP portal for a posted ERP document."""
    from apps.gst import payload as payload_builder

    doc = _doc(company, kind, doc_id)
    irn = (irn or "").strip().lower()
    errors = {}
    if not re.fullmatch(r"[0-9a-f]{64}", irn):
        errors["irn"] = "The IRN is 64 letters and digits (0-9, a-f). Copy it from the portal."
    if not re.fullmatch(r"\d{10,20}", (ack_no or "").strip()):
        errors["ack_no"] = "The Ack no. is the long number the portal shows next to the IRN."
    if ack_date is None:
        errors["ack_date"] = "Enter the Ack date and time."
    elif ack_date > timezone.now():
        errors["ack_date"] = "The Ack date cannot be in the future."
    if EInvoice.objects.filter(company=company, irn=irn).exclude(**{kind: doc}).exists():
        errors["irn"] = "This IRN is already entered against another document."
    if errors:
        raise ValidationError(errors)
    einv = EInvoice.objects.select_for_update().filter(**{kind: doc}).first()
    if einv is not None and einv.status in (EInvoice.Status.GENERATED, EInvoice.Status.CANCELLED):
        raise ValidationError("This document already has an IRN.")
    einv = einv or EInvoice(company=company, **{kind: doc})
    try:
        einv.request_payload = payload_builder.build(doc)  # for reading on the e-invoice page; nothing is sent
    except Exception:  # the page still shows the IRN; the document itself is in the ERP
        pass
    einv.status = EInvoice.Status.GENERATED
    einv.recorded = True
    einv.irn, einv.ack_no, einv.ack_date, einv.signed_qr = irn, ack_no.strip(), ack_date, (signed_qr or "").strip()
    einv.error = ""
    einv.save()
    audit.record("EINVOICE", doc, user=user, changes={"result": "recorded from portal", "irn": irn})
    return einv


def _money(v):
    return float(Decimal(str(v or 0)).quantize(Decimal("0.01"), ROUND_HALF_UP))


def build_manual_payload(company, data):
    """The NIC request for a typed-in document. Taxes are worked out here from the rates, so they always add up."""
    errors = {}
    doc_type = data.get("doc_type") or "INV"
    if doc_type not in ("INV", "CRN", "DBN"):
        errors["doc_type"] = "Invoice, credit note or debit note."
    doc_no = (data.get("doc_no") or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9/-]{1,16}", doc_no) or doc_no[0] in "0/-":
        errors["doc_no"] = "Up to 16 letters, digits, / and -; not starting with 0, / or -."
    try:
        doc_date = datetime.strptime(data.get("doc_date") or "", "%Y-%m-%d").date()
        if doc_date > timezone.localdate():
            errors["doc_date"] = "The date cannot be in the future."
    except ValueError:
        doc_date = None
        errors["doc_date"] = "Enter the date."
    sup = data.get("supply_type") or "B2B"
    if sup not in ("B2B", "SEZWP", "SEZWOP", "EXPWP", "EXPWOP", "DEXP"):
        errors["supply_type"] = "Choose the supply type."
    export = sup.startswith("EXP")

    seller = seller_for(company)
    if not seller.gstin:
        errors["seller"] = "The company has no GSTIN. Fill it in Company settings."
    b = data.get("buyer") or {}
    b_gstin = (b.get("gstin") or "").strip().upper()
    if export:
        b_gstin = "URP"
    elif not GSTIN_RE.match(b_gstin):
        errors["buyer.gstin"] = "A 15-character GSTIN. E-invoices are for registered buyers (or exports)."
    if not (b.get("name") or "").strip():
        errors["buyer.name"] = "Enter the buyer's legal name."
    state = State.objects.filter(pk=b.get("state")).first()
    if not export and state is None:
        errors["buyer.state"] = "Choose the buyer's state."
    pos = State.objects.filter(pk=b.get("pos")).first() or state
    pin = str(b.get("pincode") or "").strip()
    if not export and not re.fullmatch(r"[1-9]\d{5}", pin):
        errors["buyer.pincode"] = "A 6-digit PIN code."
    if not (b.get("address") or "").strip() or not (b.get("place") or "").strip():
        errors["buyer.address"] = "Enter the address and place."

    lines = [l for l in (data.get("lines") or []) if (l.get("description") or l.get("hsn"))]
    if not lines:
        errors["lines"] = "Add at least one item."
    inter = export or sup.startswith("SEZ") or (pos is not None and pos.code != seller.state.code)
    items, tot = [], {"ass": 0.0, "cgst": 0.0, "sgst": 0.0, "igst": 0.0, "total": 0.0}
    for i, l in enumerate(lines, 1):
        hsn = str(l.get("hsn") or "").strip()
        if not HSN_RE.match(hsn):
            errors[f"lines.{i}"] = f"Item {i}: HSN/SAC must be 4, 6 or 8 digits."
            continue
        qty = float(l.get("qty") or 0)
        rate = float(l.get("rate") or 0)
        gst = float(l.get("gst_rate") or 0)
        if gst not in (0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40):
            errors[f"lines.{i}"] = f"Item {i}: {gst}% is not a GST rate."
        amount = _money(qty * rate)
        disc = _money(l.get("discount") or 0)
        ass = _money(amount - disc)
        tax = _money(ass * gst / 100)
        igst = tax if inter else 0
        cgst = sgst = 0 if inter else _money(tax / 2)
        total = _money(ass + igst + cgst + sgst)
        tot["ass"] += ass; tot["igst"] += igst; tot["cgst"] += cgst; tot["sgst"] += sgst; tot["total"] += total
        items.append({
            "SlNo": str(i), "PrdDesc": (l.get("description") or "")[:300], "IsServc": "Y" if hsn.startswith("99") else "N",
            "HsnCd": hsn, "Qty": round(qty, 3), "Unit": (l.get("unit") or "NOS").upper()[:8], "UnitPrice": round(rate, 3),
            "TotAmt": amount, "Discount": disc, "AssAmt": ass, "GstRt": gst,
            "IgstAmt": igst, "CgstAmt": cgst, "SgstAmt": sgst, "TotItemVal": total,
        })
    if errors:
        raise ValidationError(errors)
    other = _money(data.get("other_charges") or 0)
    round_off = _money(data.get("round_off") or 0)
    buyer = {
        "Gstin": b_gstin, "LglNm": b["name"].strip()[:100], "Pos": "96" if export else pos.code,
        "Addr1": b["address"].strip()[:100], "Loc": b["place"].strip()[:50],
        "Pin": 999999 if export else int(pin), "Stcd": "96" if export else state.code,
    }
    payload = {
        "Version": "1.1",
        "TranDtls": {"TaxSch": "GST", "SupTyp": sup, "RegRev": "Y" if data.get("reverse_charge") else "N", "IgstOnIntra": "N"},
        "DocDtls": {"Typ": doc_type, "No": doc_no, "Dt": doc_date.strftime("%d/%m/%Y")},
        "SellerDtls": {
            "Gstin": seller.gstin, "LglNm": seller.legal_name, "TrdNm": seller.trade_name, "Addr1": seller.address1[:100],
            "Loc": seller.city[:50], "Pin": int(seller.pincode) if str(seller.pincode).isdigit() else 999999, "Stcd": seller.state.code,
        },
        "BuyerDtls": buyer,
        "ItemList": items,
        "ValDtls": {
            "AssVal": _money(tot["ass"]), "CgstVal": _money(tot["cgst"]), "SgstVal": _money(tot["sgst"]), "IgstVal": _money(tot["igst"]),
            "OthChrg": other, "RndOffAmt": round_off, "TotInvVal": _money(tot["total"] + other + round_off),
        },
    }
    ref = data.get("original") or {}
    if doc_type in ("CRN", "DBN") and ref.get("no"):
        try:
            payload["RefDtls"] = {"PrecDocDtls": [{"InvNo": ref["no"][:16], "InvDt": datetime.strptime(ref["date"], "%Y-%m-%d").strftime("%d/%m/%Y")}]}
        except (KeyError, TypeError, ValueError):
            raise ValidationError({"original": "Enter the original invoice's number and date."})
    if seller.address2:
        payload["SellerDtls"]["Addr2"] = seller.address2[:100]
    return payload


@transaction.atomic
def create_manual(company, data, *, user=None):
    """A typed-in document: build the request, refuse a number already used, and send it to the IRP now."""
    payload = build_manual_payload(company, data)
    no, typ = payload["DocDtls"]["No"], payload["DocDtls"]["Typ"]
    # A document number is unique per GSTIN and financial year (the IRP's own rule), so only that year clashes.
    from datetime import datetime

    from .services import financial_year_of

    year = financial_year_of(datetime.strptime(payload["DocDtls"]["Dt"], "%d/%m/%Y").date())
    same_year = [e for e in EInvoice.objects.filter(company=company, manual=True, request_payload__DocDtls__No=no,
                                                    request_payload__DocDtls__Typ=typ).exclude(status=EInvoice.Status.FAILED)
                 if financial_year_of(datetime.strptime(e.request_payload["DocDtls"]["Dt"], "%d/%m/%Y").date()) == year]
    clash = bool(same_year) or (typ == "INV" and SalesInvoice.objects.filter(company=company, number=no,
                                                                          financial_year__name=year).exists())
    if clash:
        raise ValidationError({"doc_no": f"{no} already has an e-invoice or is an ERP bill. Use the ERP bill (From a posted bill)."})
    einv = EInvoice.objects.create(company=company, manual=True, request_payload=payload, next_attempt_at=timezone.now())
    audit.record("EINVOICE", einv, user=user, changes={"result": "typed in", "doc_no": no})
    return services.generate(einv, user=user)
