"""Business operations on sales documents: recalculate, post, cancel.

Posting replaces the legacy stored procedures (ppIUSB_GST, ppIUDC_GST): it
allocates the document number and books stock, the accounting voucher and the
receivable in one transaction.
"""

from collections import defaultdict
from datetime import timedelta
from decimal import Decimal

from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Sum
from django.utils import timezone

from apps.accounts.models import LedgerAccount, OpenItem, Voucher
from apps.accounts.services import cancel_open_items, cancel_voucher, create_voucher, open_item_for
from apps.core import audit
from apps.core.models import DocType, FinancialYear, NumberSeries
from apps.core.seller import seller_for, seller_of
from apps.inventory.models import StockMovement, stock_on_hand
from apps.masters.models import Party, PartyItem

from . import tax
from .boxes import fill_boxes

ZERO = Decimal(0)
from .models import DocStatus, InvoiceType, JobWorkReturn, SalesInvoice, SalesNote, SalesNoteLine

K = LedgerAccount.SystemKey
NEEDS_GSTIN = {InvoiceType.B2B, InvoiceType.SEZ_WITH_PAY, InvoiceType.SEZ_WITHOUT_PAY, InvoiceType.DEEMED_EXPORT}


def without_eway_bill(invoices):
    """Posted invoices that still have no live e-way bill: nothing on the e-invoice, no stand-alone
    e-way bill, and no e-invoice still waiting in the queue (the worker will bring that one)."""
    from apps.gst.models import EInvoice, EwayBill

    covered = EwayBill.objects.filter(status=EwayBill.Status.GENERATED, cancelled_at__isnull=True, invoice__isnull=False).values("invoice_id")
    return (
        invoices.filter(status=DocStatus.POSTED)
        .exclude(einvoice__ewb_no__gt="", einvoice__ewb_cancelled_at__isnull=True)
        .exclude(einvoice__status=EInvoice.Status.PENDING)
        .exclude(pk__in=covered)
    )


# An e-way bill is needed for goods worth more than this (the e-way bill rules, rule 138); job work goods
# always need one, whatever the value, because the customer's parts go with them.
EWB_NEEDED_ABOVE = Decimal("50000")


def with_stage(docs, *, notes=False):
    """Annotates how far each posted bill has got, for the list's stage dots and its "waiting" filters:
    irn_needed / irn_done, and for invoices ewb_needed / ewb_done. "Needed" follows the rules the bill page uses:
    an IRN for a registered buyer (or an export) when the company e-invoices; an e-way bill for goods (not
    services only) worth more than EWB_NEEDED_ABOVE, or any job work (the customer's parts go back)."""
    from django.db.models import BooleanField, Exists, ExpressionWrapper, OuterRef, Q

    from apps.gst.models import EInvoice, EwayBill

    registered = ~Q(bill_gstin="") & ~Q(bill_gstin="URP")
    if not notes:
        registered |= Q(invoice_type__in=(InvoiceType.EXPORT_WITH_PAY, InvoiceType.EXPORT_WITHOUT_PAY))  # exports: buyer URP, IRN still needed
    irn_needed = Q(status=DocStatus.POSTED, company__einvoice_enabled=True) & registered
    if not notes:
        irn_needed &= ~Q(invoice_type=InvoiceType.B2C)
    # Subqueries, not joins: a bill with no e-invoice row must read "not done", not "unknown".
    own = {"note": OuterRef("pk")} if notes else {"invoice": OuterRef("pk")}
    out = docs.annotate(
        irn_needed=ExpressionWrapper(irn_needed, output_field=BooleanField()),
        irn_done=Exists(EInvoice.objects.filter(status=EInvoice.Status.GENERATED, **own)),
    )
    if notes:
        return out
    from .models import SalesInvoiceLine

    goods = Exists(SalesInvoiceLine.objects.filter(invoice=OuterRef("pk")).exclude(hsn_code__startswith="99"))
    standalone = Exists(EwayBill.objects.filter(invoice=OuterRef("pk"), status=EwayBill.Status.GENERATED, cancelled_at__isnull=True))
    with_irn = Exists(EInvoice.objects.filter(invoice=OuterRef("pk"), ewb_no__gt="", ewb_cancelled_at__isnull=True))
    return out.annotate(has_goods=goods, standalone_ewb=standalone, irn_ewb=with_irn).annotate(
        # Job work always moves the customer's parts back, even when the bill's lines carry the plating SAC (99xx).
        ewb_needed=ExpressionWrapper(Q(status=DocStatus.POSTED) & (Q(job_work=True) | Q(has_goods=True, grand_total__gt=EWB_NEEDED_ABOVE)),
                                     output_field=BooleanField()),
        ewb_done=ExpressionWrapper(Q(irn_ewb=True) | Q(standalone_ewb=True),
                                   output_field=BooleanField()),
    )


def filter_stage(docs, stage, *, notes=False):
    """waiting_ewb / waiting_irn: posted bills that need that document and don't have it yet.
    done: posted bills with nothing left to make."""
    from django.db.models import Q

    docs = with_stage(docs, notes=notes)
    wait_irn = Q(irn_needed=True, irn_done=False)
    wait_ewb = Q(pk__in=[]) if notes else Q(ewb_needed=True, ewb_done=False)
    if stage == "waiting_irn":
        return docs.filter(wait_irn)
    if stage == "waiting_ewb":
        return docs.filter(wait_ewb)
    if stage == "done":
        return docs.filter(status=DocStatus.POSTED).exclude(wait_irn).exclude(wait_ewb)
    return docs


def allocate_job_work(invoice, *, strict=False):
    """Match each line of a job work invoice to the customer's challans: first the challans the user chose for the
    line (`challan_picks`), then the rest oldest customer challan (F57) date first, as CMC.

    Returns the shortfalls as [(line, missing_qty)]; empty when every part is covered. With `strict` (posting), a
    chosen challan that no longer holds the chosen quantity is refused rather than quietly replaced."""
    from apps.gate.services import open_challan_lines

    JobWorkReturn.objects.filter(invoice=invoice).delete()
    if not invoice.job_work:
        return []
    short, used = [], {}

    def take(line, receipt_line, qty):
        JobWorkReturn.objects.create(
            invoice=invoice, invoice_line=line, receipt_line=receipt_line, qty=qty, rate=receipt_line.rate,
            value=(qty * receipt_line.rate).quantize(Decimal("0.01")),
        )
        used[receipt_line.pk] = used.get(receipt_line.pk, 0) + qty

    for line in invoice.lines.select_related("item").order_by("line_no"):
        if not line.item.is_stocked:
            continue  # a charge such as tooling or packing has no parts to send back
        need = line.qty
        open_lines = open_challan_lines(
            invoice.company, invoice.party, line.item, as_on=invoice.date, exclude_invoice=invoice
        )
        by_pk = {rl.pk: (rl, balance) for rl, balance in open_lines}
        for pick in line.challan_picks or []:
            want = min(Decimal(str(pick["qty"])), need)
            rl, balance = by_pk.get(int(pick["receipt_line"]), (None, Decimal(0)))
            room = balance - used.get(rl.pk, 0) if rl else Decimal(0)
            got = min(want, max(room, Decimal(0)))
            if strict and got < want:
                where = f"challan {rl.receipt.f57_no or rl.receipt.challan_no} ({rl.receipt.number})" if rl else "a chosen challan"
                raise ValidationError(
                    f"Line {line.line_no}: {where} has only {max(room, Decimal(0)).normalize():f} {line.item.code} left "
                    f"for this customer, but {want.normalize():f} is chosen. Choose the challans again."
                )
            if got > 0:
                take(line, rl, got)
                need -= got
        for receipt_line, balance in open_lines:
            if need <= 0:
                break
            room = balance - used.get(receipt_line.pk, 0)
            qty = min(need, room)
            if qty <= 0:
                continue
            take(line, receipt_line, qty)
            need -= qty
        if need > 0:
            short.append((line, need))
    return short


def refresh_job_work_drafts(company, party_id, *, exclude=None):
    """Re-match this customer's draft job work invoices after their challan balances changed,
    so an old draft never shows parts that another bill has since taken."""
    drafts = SalesInvoice.objects.filter(company=company, party_id=party_id, job_work=True, status=DocStatus.DRAFT)
    if exclude is not None:
        drafts = drafts.exclude(pk=exclude.pk)
    for draft in drafts.order_by("id"):
        allocate_job_work(draft)


def job_work_annexure(invoice):
    """Rows of the "Job work only" annexure: one per challan line the invoice returns."""
    from apps.gate.services import returned_by_receipt_line

    returns = list(
        invoice.job_work_returns.select_related("receipt_line__receipt", "receipt_line__item__uom", "invoice_line")
    )
    if not returns:
        return []
    party_ids = [invoice.party_id]
    item_ids = list({r.receipt_line.item_id for r in returns})
    returned = returned_by_receipt_line(invoice.company, party_ids=party_ids, item_ids=item_ids, exclude_invoice=invoice)
    if invoice.status == DocStatus.POSTED and invoice.posted_at:
        # For a posted invoice, "previously" means invoices posted before it, so reprints don't change.
        later = JobWorkReturn.objects.filter(
            invoice__status=DocStatus.POSTED, invoice__posted_at__gt=invoice.posted_at,
            receipt_line__in=[r.receipt_line_id for r in returns],
        ).values("receipt_line_id").annotate(q=Sum("qty"))
        for row in later:
            returned[row["receipt_line_id"]] -= row["q"] or 0
    rows = []
    for r in returns:
        rl = r.receipt_line
        receipt = rl.receipt
        previous = Decimal(returned[rl.pk]).quantize(Decimal("0.001"))
        rows.append({
            "receipt_line": rl.pk,
            "receipt_number": receipt.number,
            "f57_no": receipt.f57_no or receipt.challan_no or receipt.number,
            "f57_date": receipt.f57_date or receipt.challan_date or receipt.date,
            "invoice_line_no": r.invoice_line.line_no,
            "item_code": rl.item.code,
            "item_name": rl.item.name,
            "uom": rl.item.uom.code if rl.item.uom_id else "",
            "received_qty": rl.received_qty,
            "received_value": rl.value,
            "rejected_qty": rl.rejected_qty,
            "previous_qty": previous,
            "qty": r.qty,
            "rate": r.rate,
            "value": r.value,
            "balance_qty": rl.received_qty - rl.rejected_qty - previous - r.qty,
        })
    return rows


def default_invoice_type(party):
    return {
        Party.Registration.SEZ: InvoiceType.SEZ_WITH_PAY,
        Party.Registration.OVERSEAS: InvoiceType.EXPORT_WITHOUT_PAY,
        Party.Registration.UNREGISTERED: InvoiceType.B2C,
    }.get(party.registration, InvoiceType.B2B)


def _address(obj):
    parts = [obj.address1, obj.address2, obj.city, getattr(obj, "pincode", "")]
    return ", ".join(p for p in parts if p)[:300]


def fill_seller(doc):
    """A draft follows its store's plant (or the invoice it corrects); posting freezes the GSTIN."""
    against = getattr(doc, "against_invoice", None)
    doc.seller_gstin = against.seller_gstin if against is not None and against.seller_gstin \
        else seller_for(doc.company, getattr(doc, "location", None)).gstin


def fill_buyer(doc):
    if doc.status == DocStatus.DRAFT:
        fill_seller(doc)
    party = doc.party
    doc.bill_name = party.name
    doc.bill_gstin = party.gstin
    doc.bill_address = _address(party)
    doc.bill_state = party.state
    if doc.place_of_supply_id is None:
        doc.place_of_supply = auto_place_of_supply(
            party, getattr(doc, "ship_to", None), doc.invoice_type, getattr(doc, "job_work", False)
        )


def auto_place_of_supply(party, ship_to, invoice_type, job_work):
    """Place of supply when none is chosen by hand. Used both when saving and for the live preview."""
    if invoice_type in (InvoiceType.EXPORT_WITH_PAY, InvoiceType.EXPORT_WITHOUT_PAY):
        from apps.core.models import State

        return State.objects.filter(code="96").first() or party.state
    if job_work:
        # Job work is a service: the place of supply is where the customer is registered, not where the parts go.
        return party.state
    return ship_to.state if ship_to else party.state


def recalculate(doc):
    """Refresh buyer details, line tax rates and all amounts on a draft document."""
    if doc.status != DocStatus.DRAFT:
        raise ValidationError("Only draft documents can be recalculated.")
    doc.financial_year = FinancialYear.for_date(doc.company, doc.date)
    fill_buyer(doc)
    is_invoice = isinstance(doc, SalesInvoice)
    lines = list(doc.lines.select_related("item__hsn", "item__uom", *(["order_line"] if is_invoice else [])))
    inputs = []
    # A credit or debit note carries the tax rate of the invoice it corrects.
    against = getattr(doc, "against_invoice", None)
    rate_date = against.date if against is not None else doc.date
    for line in lines:
        hsn_rate = line.item.hsn.rate_on(rate_date)
        line.hsn_code = line.item.hsn.code
        line.uqc = line.item.uom.gst_uqc
        line.gst_rate = hsn_rate.gst_rate
        line.cess_rate = hsn_rate.cess_rate
        if not line.description:
            line.description = line.item.name
        fill_boxes(line)
        if not line.customer_item_code:
            source = getattr(line, "against_line", None)
            if source is not None and source.customer_item_code:
                line.customer_item_code = source.customer_item_code
            else:
                entry = PartyItem.current(doc.party, line.item, doc.date)
                if entry:
                    line.customer_item_code = entry.customer_item_code
        inputs.append(tax.LineIn(line.qty, line.rate, line.gst_rate, line.discount_pct, line.cess_rate))

    # CGST + SGST or IGST: the seller's state (the plant's, when it has its own GSTIN) against the place of supply.
    kind = tax.supply_kind(seller_of(doc).state.code, doc.place_of_supply.code, doc.invoice_type)
    totals = tax.compute_document(
        inputs,
        kind,
        freight=doc.freight_amount if is_invoice else 0,
        tcs_rate=doc.tcs_rate if is_invoice else 0,
        round_off=doc.company.round_off_invoice,
        tax_rounding=tax.NOTE_TAX_ROUNDING if isinstance(doc, SalesNote) else tax.BILL_TAX_ROUNDING,
    )
    fields = ["discount_amount", "taxable_value", "cgst_amount", "sgst_amount", "igst_amount", "cess_amount", "line_total"]
    for line, out in zip(lines, totals.lines):
        for f in fields:
            setattr(line, f, getattr(out, f))
    if lines:
        type(lines[0]).objects.bulk_update(
            lines, fields + ["hsn_code", "uqc", "gst_rate", "cess_rate", "description", "pack_qty", "packets"]
            + ["customer_item_code"]
        )
    for f in ("taxable_value", "cgst_amount", "sgst_amount", "igst_amount", "cess_amount", "round_off", "grand_total"):
        setattr(doc, f, getattr(totals, f))
    if is_invoice:
        doc.freight_tax = totals.freight_tax
        doc.tcs_amount = totals.tcs_amount
        # Packages = the lines' boxes added up (CMC BILLMAS.T_CASE), unless typed by hand or no line has boxes.
        boxes = sum(line.packets for line in lines)
        if boxes and not doc.packages_manual:
            doc.packages = boxes
    doc.save()
    return totals


def _validate_common(doc, doc_type):
    if doc.status != DocStatus.DRAFT:
        raise ValidationError("This document is already posted or cancelled.")
    doc.financial_year = FinancialYear.for_date(doc.company, doc.date)
    doc.financial_year.check_date(doc.date)
    if doc.series.doc_type == doc_type:
        doc.series = NumberSeries.in_year(doc.series, doc.financial_year)
    if doc.series.doc_type != doc_type or doc.series.financial_year_id != doc.financial_year.pk:
        raise ValidationError({"series": f"Choose a {DocType(doc_type).label.lower()} series for {doc.financial_year.name}."})
    # The store's plant may have changed since the draft was saved, and bills made by the system skip the form:
    # settle the GSTIN now and keep each GSTIN's numbers in its own series.
    fill_seller(doc)
    if doc.series.gstin and doc.series.gstin != doc.seller_gstin:
        raise ValidationError({"series": f"Series {doc.series.code} is for GSTIN {doc.series.gstin}; this document is issued under {doc.seller_gstin or 'no GSTIN'}."})
    if not doc.lines.exists():
        raise ValidationError("Add at least one line.")
    if doc.lines.filter(qty__lte=0).exists() and not isinstance(doc, SalesNote):
        raise ValidationError("Every line needs a quantity greater than zero.")
    if doc.lines.filter(qty__lt=0).exists() or doc.lines.filter(rate__lt=0).exists():
        raise ValidationError("Quantity and rate cannot be negative.")
    if doc.lines.exclude(discount_pct__gte=0, discount_pct__lte=100).exists():
        raise ValidationError("Discount must be between 0 and 100 percent.")
    if doc.invoice_type in NEEDS_GSTIN and not doc.party.gstin:
        raise ValidationError({"party": "This invoice type needs a buyer GSTIN."})


def _check_einvoice_rates(doc):
    """The e-invoice system takes the rate to 3 decimals and checks quantity x rate itself."""
    if not doc.company.einvoice_enabled:
        return
    for line in doc.lines.all():
        sent = (line.qty * line.rate.quantize(Decimal("0.001"))).quantize(Decimal("0.01"))
        if abs(sent - (line.taxable_value + line.discount_amount)) > 1:
            raise ValidationError(
                f"Line {line.line_no}: the rate {line.rate.normalize():f} has 4 decimals and the e-invoice system "
                f"only takes 3, which changes the amount by more than a rupee. Use a rate with 3 decimals."
            )


def _maybe_queue_einvoice(doc, *, hold_minutes=0, **link):
    """Queue the IRN. A sales invoice waits `hold_minutes` for its transport details first, so the e-way bill
    can be made with the IRN; the person can generate it sooner from the invoice page."""
    from apps.gst.models import EInvoice

    if doc.company.einvoice_enabled and doc.invoice_type != InvoiceType.B2C and seller_of(doc).gstin:
        EInvoice.objects.create(company=doc.company, next_attempt_at=timezone.now() + timedelta(minutes=hold_minutes), **link)


def irn_readiness(invoice):
    """Everything the IRN page explains: whether this bill needs an IRN and why (not), what the portal will check,
    item by item, and where to fix it. Nothing is sent anywhere."""
    import re

    from django.conf import settings

    company = invoice.company
    seller = seller_of(invoice)
    einv = getattr(invoice, "einvoice", None) if invoice.pk else None
    registered = bool(invoice.bill_gstin) and invoice.bill_gstin != "URP"
    if invoice.status == DocStatus.DRAFT:
        need, why = False, "Bill is a draft"
    elif invoice.status == DocStatus.CANCELLED:
        need, why = False, "Bill is cancelled"
    elif not company.einvoice_enabled:
        need, why = False, "E-invoicing is off for this company"
    elif invoice.invoice_type == InvoiceType.B2C:
        need, why = False, "Buyer is unregistered (B2C)"
    elif not seller.gstin:
        need, why = False, "No seller GSTIN"
    else:
        need, why = True, ""

    hsn_bad = [l.line_no for l in invoice.lines.all() if not re.fullmatch(r"\d{4}|\d{6}|\d{8}", (l.hsn_code or ""))]
    dest = invoice.destination()
    checks = [
        {"key": "seller", "label": "Our GSTIN and address", "fix": "company",
         "ok": bool(seller.gstin and re.fullmatch(r"[1-9]\d{5}", seller.pincode or "")),
         "detail": f"{seller.gstin or 'no GSTIN'} · {seller.city} {seller.pincode}"},
        {"key": "buyer", "label": "Buyer's GSTIN", "fix": "customer", "ok": registered or invoice.invoice_type != InvoiceType.B2B,
         "detail": invoice.bill_gstin or "Not registered"},
        {"key": "buyer_pin", "label": "Delivery PIN code", "fix": "customer",
         "ok": bool(re.fullmatch(r"[1-9]\d{5}", dest["pincode"] or "")), "detail": f"{dest['place']} {dest['pincode'] or '—'}"},
        {"key": "hsn", "label": "HSN codes (4, 6 or 8 digits)", "fix": "bill", "ok": not hsn_bad,
         "detail": "All lines" if not hsn_bad else "Line " + ", ".join(str(n) for n in hsn_bad)},
    ]
    age = (timezone.localdate() - invoice.date).days
    # The IRP refuses a bill over 30 days old. In practice mode (mock provider) it is only a warning, so old bills
    # (e.g. a month of legacy bills replayed later) can still be practised on; test and live modes still block.
    practice = getattr(settings, "EINVOICE_PROVIDER", "mock") == "mock"
    checks.append({"key": "date", "label": "Reported within 30 days", "fix": None, "ok": age <= 30, "optional": practice,
                   "detail": f"Bill date {invoice.date:%d %b %Y}, {age} day{'s' if age != 1 else ''} ago"
                             + ("" if age <= 30 else " (over the 30-day limit)")})
    transport = bool((invoice.vehicle_no or invoice.transporter_gstin) and (invoice.distance_km or invoice.distance_auto))
    checks.append({"key": "transport", "label": "Transport details (optional)", "fix": "transport", "ok": transport, "optional": True,
                   "detail": "E-way bill made with the IRN" if transport else "Only the IRN; e-way bill after"})
    provider = getattr(settings, "EINVOICE_PROVIDER", "mock")
    if provider == "sandbox":
        own = (getattr(settings, "SANDBOX_IRP_CREDENTIALS", None) or {}).get(seller.gstin) or {}
        login = bool((own.get("username") or settings.SANDBOX_IRP_USERNAME) and (own.get("password") or settings.SANDBOX_IRP_PASSWORD))
        checks.append({"key": "login", "label": "E-invoice portal login for this GSTIN", "fix": None, "ok": login,
                       "detail": "Set up" if login else "Not set up"})
    cancel_until = None
    if einv is not None and einv.status == "GENERATED" and einv.ack_date:
        cancel_until = einv.ack_date + timedelta(hours=24)
    return {
        "needed": need, "reason": why, "can_start": need and einv is None, "seller_gstin": seller.gstin,
        "mode": {"mock": "practice", "sandbox": "test"}.get(provider, "live"),
        "checks": checks, "ready": all(c["ok"] for c in checks if not c.get("optional")),
        "cancel_until": cancel_until,
    }


@transaction.atomic
def start_einvoice(invoice, *, user=None, request=None):
    """Queue the IRN for a posted bill that has none, e.g. e-invoicing was switched on after it was posted."""
    from apps.gst.models import EInvoice

    invoice = SalesInvoice.objects.select_for_update().get(pk=invoice.pk)
    info = irn_readiness(invoice)
    if not info["needed"]:
        raise ValidationError(info["reason"])
    if EInvoice.objects.filter(invoice=invoice).exists():
        raise ValidationError("This bill already has an e-invoice entry.")
    einv = EInvoice.objects.create(company=invoice.company, invoice=invoice, next_attempt_at=timezone.now())
    audit.record("UPDATE", invoice, user=user, request=request, changes={"einvoice": "queued"})
    return einv


def make_eway_bill(invoice, *, user=None, request=None):
    """The Transport page's "Generate e-way bill": from the saved transport details, by the right portal route.
    With e-invoicing the e-way bill goes with the IRN (one request makes both); job work bills, bills of a
    business without e-invoicing, and B2C bills get a stand-alone e-way bill. Returns the e-way bill number."""
    from apps.gst import ewaybill
    from apps.gst import services as gst
    from apps.gst.models import EInvoice, EwayBill
    from apps.gst.serializers import EwayBillSerializer

    if invoice.status != DocStatus.POSTED:
        raise ValidationError("Post the bill first.")
    errors = transport_errors(invoice)
    if errors:
        raise ValidationError(errors)
    goods = invoice.job_work or invoice.lines.exclude(hsn_code__startswith="99").exists()
    if not goods:
        raise ValidationError("A bill of services only moves no goods: no e-way bill is needed.")
    einv = EInvoice.objects.filter(invoice=invoice).first()

    if einv is not None and not invoice.job_work:
        if einv.status in (EInvoice.Status.PENDING, EInvoice.Status.FAILED):
            gst.retry(einv, user=user)  # IRN and e-way bill in one request
        elif einv.status == EInvoice.Status.GENERATED and not einv.ewb_active:
            gst.generate_ewb(einv, distance=0 if invoice.distance_auto else invoice.distance_km,
                             trans_mode=invoice.transport_mode or "1", vehicle_no=invoice.vehicle_no,
                             transporter_gstin=invoice.transporter_gstin, transporter_name=invoice.transporter_name,
                             trans_doc_no=invoice.lr_no, trans_doc_date=invoice.lr_date, user=user)
        einv.refresh_from_db()
        if not einv.ewb_active:
            raise ValidationError(einv.error or "The portal did not return an e-way bill. Try again.")
        return einv.ewb_no

    live = EwayBill.objects.filter(invoice=invoice, status=EwayBill.Status.GENERATED).first()
    if live is not None:
        return live.ewb_no
    draft = EwayBill.objects.filter(invoice=invoice, status=EwayBill.Status.DRAFT).order_by("-pk").first()
    data = ewaybill.prefill_from_invoice(invoice)
    if invoice.distance_auto:
        data["distance_km"] = 0
    # An HSN typed on this bill's e-way bill draft wins over the item master's (the Edit on the e-way bill).
    if draft is not None:
        typed = {l.item_id: l.hsn_code for l in draft.lines.all() if l.item_id and l.hsn_code}
        for line in data.get("lines", []):
            if line.get("item") in typed:
                line["hsn_code"] = typed[line["item"]]
    missing = [line.get("product_desc") or line.get("product_name") for line in data.get("lines", []) if not line.get("hsn_code")]
    if missing:
        raise ValidationError({"lines": "These parts have no goods HSN for the e-way bill: " + ", ".join(missing)
                               + ". Give it once in the item master (Goods HSN), or on this bill's e-way bill."})
    ser = EwayBillSerializer(instance=draft, data=data, context={"request": request, "company": invoice.company})
    ser.is_valid(raise_exception=True)
    ewb = ser.save(company=invoice.company) if draft else ser.save(company=invoice.company, created_by=user)
    ewb = ewaybill.generate(ewb, user=user)
    return ewb.ewb_no


def _tax_lines(doc, *, sign):
    """Voucher lines for output taxes. sign=+1 credits them (sales), -1 debits them (credit notes)."""
    company = doc.company
    pairs = [
        (K.OUTPUT_CGST, doc.cgst_amount),
        (K.OUTPUT_SGST, doc.sgst_amount),
        (K.OUTPUT_IGST, doc.igst_amount),
        (K.OUTPUT_CESS, doc.cess_amount),
    ]
    rows = []
    for key, amount in pairs:
        if amount:
            account = LedgerAccount.system(company, key)
            rows.append((account, 0, amount, "") if sign > 0 else (account, amount, 0, ""))
    return rows


def _round_line(company, amount, *, sign):
    """Round-off in the direction that balances the voucher."""
    if not amount:
        return []
    account = LedgerAccount.system(company, K.ROUND_OFF)
    value = amount * sign
    return [(account, 0, value, "")] if value > 0 else [(account, -value, 0, "")]


@transaction.atomic
def post_invoice(invoice, *, user=None, request=None):
    invoice = SalesInvoice.objects.select_for_update().select_related("company__state", "party", "series").get(pk=invoice.pk)
    _validate_common(invoice, DocType.SALES_INVOICE)
    recalculate(invoice)
    _check_einvoice_rates(invoice)
    company, party = invoice.company, invoice.party

    # Order balance check (the same order line may be on several lines of this invoice)
    by_order_line = {}
    for line in invoice.lines.select_related("order_line"):
        if line.order_line_id:
            entry = by_order_line.setdefault(line.order_line_id, [line.order_line, line.line_no, Decimal(0)])
            entry[2] += line.qty
    for ol, line_no, qty in by_order_line.values():
        if ol.closed:
            raise ValidationError(f"Line {line_no}: order line {ol} is short-closed. Reopen it on the order to bill it.")
        if not company.allow_over_order_invoice and not ol.is_open_ended and ol.invoiced_qty(exclude_invoice=invoice) + qty > ol.qty:
            raise ValidationError(f"Line {line_no}: quantity exceeds the balance on order line {ol}.")

    _check_packing_match(invoice)

    # Credit limit check (0 = no limit)
    if party.credit_limit:
        open_items = OpenItem.objects.filter(party=party, side=OpenItem.Side.RECEIVABLE, is_cancelled=False).aggregate(a=Sum("amount"), s=Sum("settled"))
        outstanding = (open_items["a"] or 0) - (open_items["s"] or 0)
        if outstanding + invoice.grand_total > party.credit_limit:
            raise ValidationError(
                f"Credit limit exceeded for {party.name}: outstanding {outstanding} + this invoice "
                f"{invoice.grand_total} > limit {party.credit_limit}."
            )

    if invoice.job_work:
        # One job work bill at a time per customer, so two users can't both take the same challan balance.
        Party.objects.select_for_update().get(pk=party.pk)
        short = allocate_job_work(invoice, strict=True)
        if short:
            line, missing = short[0]
            raise ValidationError(
                f"Line {line.line_no}: {missing.normalize():f} {line.item.code} is more than is left on "
                f"{party.name}'s job work challans. Enter and authorise their material receipt first, "
                f"or untick 'Job work invoice'."
            )

    # A bill opened again for correction keeps the number it was posted with.
    if not invoice.number:
        invoice.number = NumberSeries.allocate(invoice.series_id, invoice.date)

    # Stock issue; stock packed for other customers' packing lists is not free to bill.
    # A job work bill sends back the customer's own parts, so only that customer's stock counts; any other bill
    # takes High Tech's own stock.
    owner = party if invoice.job_work else None
    for line in invoice.lines.select_related("item"):
        if not line.item.is_stocked:
            continue
        if not company.allow_negative_stock:
            from apps.despatch.models import reserved_stock

            on_hand = stock_on_hand(line.item, invoice.location, lock=True, owner=owner)
            # packing lists hold own goods for orders; they never hold a customer's job work parts
            held = reserved_stock(line.item, invoice.location, exclude_invoice=invoice) if owner is None else ZERO
            if on_hand - held < line.qty:
                packed = f" ({held} of it is packed for other invoices)" if held else ""
                if owner:
                    raise ValidationError(
                        f"Not enough stock of {line.item.code} at {invoice.location.code}: {party.name} has {on_hand} of their "
                        f"own parts here{packed}, {line.qty} needed."
                    )
                theirs = stock_on_hand(line.item, invoice.location, owner=party)
                hint = (f" {party.name} has {theirs.normalize():f} of their own parts here: tick 'Job work invoice' to bill them back."
                        if theirs > 0 else "")
                raise ValidationError(
                    f"Not enough stock of {line.item.code} at {invoice.location.code}: {on_hand} of own stock on hand{packed}, "
                    f"{line.qty} needed.{hint}"
                )
        StockMovement.objects.create(
            company=company, item=line.item, location=invoice.location, date=invoice.date, qty_out=line.qty,
            rate=line.rate, reference=f"Invoice {invoice.number}", source_model=invoice._meta.label, source_id=invoice.pk,
            owner=owner,
        )

    # Accounting voucher: Dr customer, Cr sales / freight / taxes / TCS, round-off either side
    sales_value = invoice.taxable_value - invoice.freight_amount
    lines = [(party.ledger, invoice.grand_total, 0, f"Invoice {invoice.number}")]
    lines.append((LedgerAccount.system(company, K.SALES), 0, sales_value, ""))
    if invoice.freight_amount:
        lines.append((LedgerAccount.system(company, K.FREIGHT), 0, invoice.freight_amount, ""))
    lines += _tax_lines(invoice, sign=+1)
    if invoice.tcs_amount:
        lines.append((LedgerAccount.system(company, K.TCS_PAYABLE), 0, invoice.tcs_amount, ""))
    lines += _round_line(company, invoice.round_off, sign=+1)
    invoice.voucher = create_voucher(
        company=company, financial_year=invoice.financial_year, voucher_type=Voucher.VoucherType.SALES,
        number=invoice.number, date=invoice.date, narration=f"Sales invoice {invoice.number} to {party.name}",
        lines=lines, source=invoice,
    )

    invoice.due_date = invoice.date + timedelta(days=party.credit_days)
    open_item_for(
        invoice, company=company, party=party, doc_type="SI", doc_number=invoice.number, doc_date=invoice.date,
        due_date=invoice.due_date, amount=invoice.grand_total,
    )

    invoice.status = DocStatus.POSTED
    invoice.posted_by = user
    invoice.posted_at = timezone.now()
    if not invoice.removal_at:
        invoice.removal_at = invoice.posted_at
    if not invoice.vendor_code:  # kept as posted; a bill opened again and reposted keeps its first code
        invoice.vendor_code = party.vendor_code
    invoice.save()

    orders = {l.order_line.order for l in invoice.lines.select_related("order_line__order") if l.order_line_id}
    if invoice.order_id:
        orders.add(invoice.order)
    for order in orders:
        _close_order_if_complete(order)
    refresh_job_work_drafts(company, party.pk, exclude=invoice)
    _maybe_queue_einvoice(invoice, hold_minutes=settings.EINVOICE_HOLD_MINUTES, invoice=invoice)
    audit.record("POST", invoice, user=user, request=request, changes={"number": invoice.number, "total": str(invoice.grand_total)})
    return invoice


TRANSPORT_FIELDS = (
    "transporter_name", "transporter_gstin", "transport_mode", "vehicle_no", "driver_name", "distance_km",
    "lr_no", "lr_date", "removal_at", "packages", "gross_weight_kg", "vehicle_type", "driver_mobile", "distance_auto",
    "manual_ewb_no", "manual_ewb_date",
)


def transport_errors(invoice):
    """What the e-way bill portal would refuse, field by field, so the clerk fixes it before the IRN is sent."""
    import re

    errors = {}
    road = invoice.transport_mode in ("", SalesInvoice.TransportMode.ROAD)
    if road:
        if not (invoice.vehicle_no or invoice.transporter_gstin):
            errors["vehicle_no"] = "Give the vehicle number, or the transporter's GSTIN / ID if they will add the vehicle."
        elif invoice.vehicle_no and not re.fullmatch(r"[A-Z]{2}[0-9A-Z]{1,3}[A-Z]{0,3}[0-9]{4}|TM[0-9A-Z]{6,10}|[A-Z]{2}[0-9]{2}BH[0-9]{4}[A-Z]{1,2}", invoice.vehicle_no):
            errors["vehicle_no"] = "This doesn't look like a vehicle number. Use the format HR55AB1234 (no spaces)."
    else:
        if invoice.vehicle_type == "O":
            errors["vehicle_type"] = "Over dimensional cargo applies only to road transport."
        if not invoice.lr_no:
            errors["lr_no"] = f"Give the {dict(SalesInvoice.TransportMode.choices)[invoice.transport_mode].lower()} transport document number (RR, airway bill or bill of lading)."
        if not invoice.lr_date:
            errors["lr_date"] = "Give the transport document date."
    if invoice.lr_no and len(invoice.lr_no) > 15:
        errors["lr_no"] = "The transport document number can be at most 15 characters."
    if invoice.transporter_gstin and not re.fullmatch(r"[0-9A-Z]{15}", invoice.transporter_gstin):
        errors["transporter_gstin"] = "A transporter GSTIN / ID has 15 letters and digits."
    if not invoice.distance_km and not invoice.distance_auto:
        errors["distance_km"] = "Give the distance in km, or let the portal work it out from the PIN codes."
    if invoice.driver_mobile and not re.fullmatch(r"[6-9][0-9]{9}", invoice.driver_mobile):
        errors["driver_mobile"] = "Give a 10-digit mobile number."
    # PIN codes: the portal works out distance and validity from them, so a missing one can't be sent as a dummy.
    dest = invoice.destination()
    if not re.fullmatch(r"[1-9][0-9]{5}", dest["pincode"] or ""):
        errors["route"] = f"The delivery address ({dest['name']}) has no valid PIN code. Add it in the customer master."
    seller = seller_of(invoice)
    if not re.fullmatch(r"[1-9][0-9]{5}", seller.pincode or ""):
        errors["route"] = (f"Plant {seller.plant.code} has no valid PIN code. Add it in the plant master." if seller.plant
                           else "The company has no valid PIN code. Add it in company settings.")
    loc = invoice.location
    if loc is not None and loc.address1 and not (loc.pincode and loc.state_id):
        errors["route"] = f"Store {loc.code} has an address but no PIN code or state. Complete it in the locations master."
    return errors


def remember_vehicle(doc):
    """Keep the truck in the vehicle master, with its transporter and driver, so next time a few digits are enough.
    A new truck is added; a known truck only gets what its master entry is missing (nothing filled is overwritten)."""
    from apps.masters.models import Vehicle, clean_vehicle_no

    number = clean_vehicle_no(doc.vehicle_no)
    if not number:
        return
    known = Vehicle.objects.filter(company=doc.company, vehicle_no=number).first()
    if known is not None:
        changed = []
        if known.transporter_id is None and (doc.transporter_gstin or doc.transporter_name):
            known.transporter = _transporter_for(doc)
            changed.append("transporter")
        for field in ("driver_name", "driver_mobile"):
            value = getattr(doc, field, "") or ""
            if value and not getattr(known, field):
                setattr(known, field, value)
                changed.append(field)
        if changed:
            known.save(update_fields=changed)
        return
    Vehicle.objects.create(company=doc.company, vehicle_no=number, vehicle_type=doc.vehicle_type or "R",
                           transporter=_transporter_for(doc), driver_name=doc.driver_name or "",
                           driver_mobile=getattr(doc, "driver_mobile", "") or "")


def _transporter_for(doc):
    """The transporter named on the document, from the master (added the first time it is seen)."""
    from apps.masters.models import Transporter

    transporter = None
    tid, tname = (doc.transporter_gstin or "").upper(), (doc.transporter_name or "").strip()
    if tid:
        transporter = Transporter.objects.filter(company=doc.company, transporter_id=tid).first()
    if transporter is None and tname:
        transporter = Transporter.objects.filter(company=doc.company, name__iexact=tname).first()
    if transporter is None and (tid or tname):
        base = "".join(ch for ch in (tname or tid).upper() if ch.isalnum())[:8] or "T"
        code, n = base, 1
        while Transporter.objects.filter(company=doc.company, code=code).exists():
            n += 1
            code = f"{base[:7]}{n}"
        transporter = Transporter.objects.create(company=doc.company, code=code, name=tname or tid, transporter_id=tid)
    elif transporter is not None and tid and not transporter.transporter_id:
        transporter.transporter_id = tid  # the GSTIN / ID was missing in the master: keep it now
        transporter.save(update_fields=["transporter_id"])
    return transporter


def dispatch_plant_error(invoice, plant):
    """Why goods of this bill can't leave from `plant`, or "" if they can: it must be ours, active, with an
    address, and under the GSTIN the bill was issued in."""
    if plant.company_id != invoice.company_id:
        return "Unknown plant."
    if not plant.is_active:
        return f"Plant {plant.code} is inactive."
    if not (plant.address1 and plant.pincode and plant.state_id):
        return f"Plant {plant.code} has no full address (address, PIN code and state) in the plant master."
    gstin = plant.gstin or invoice.company.gstin
    if gstin != (invoice.seller_gstin or invoice.company.gstin):
        return f"Plant {plant.code} is under GSTIN {gstin}; this bill was issued under {invoice.seller_gstin}. Make a new bill from that plant."
    return ""


def ship_to_error(invoice, ship):
    """Why the goods can't go to `ship` (None = the buyer's own address), or "" if they can: an address of this
    customer that keeps the place of supply, and so the tax, of the posted bill."""
    if ship is not None and ship.party_id != invoice.party_id:
        return "That address belongs to another customer."
    pos = auto_place_of_supply(invoice.party, ship, invoice.invoice_type, invoice.job_work)
    if pos.pk != invoice.place_of_supply_id:
        return (f"Delivering there makes the place of supply {pos.name}, but the bill was taxed for "
                f"{invoice.place_of_supply.name}. Cancel the bill and make a new one for that address.")
    return ""


@transaction.atomic
def update_transport(invoice, data, *, user=None, request=None):
    """Step 2 after posting: transport details for the e-way bill. Allowed whenever no e-way bill is live (say the
    last one was cancelled for a wrong distance). Once the IRN is made its addresses are fixed, since the IRN carries
    them; the truck, transporter, distance and LR are not part of the IRN and may still be corrected."""
    from apps.gst.models import EInvoice, EwayBill

    invoice = SalesInvoice.objects.select_for_update().get(pk=invoice.pk)
    if invoice.status != DocStatus.POSTED:
        raise ValidationError("Transport details are added after the invoice is posted; on a draft, save the bill first.")
    # Lock the e-invoice so the worker can't send it while the details change.
    einv = EInvoice.objects.select_for_update().filter(invoice=invoice).first()
    from apps.gst.ewaybill import live_ewb_no

    live = live_ewb_no(invoice)
    if live:
        raise ValidationError(f"E-way bill {live} is live, so these details are fixed. Change its vehicle, or cancel it first.")
    irn_made = einv is not None and einv.status not in (EInvoice.Status.PENDING, EInvoice.Status.FAILED)
    if irn_made and (("dispatch_plant" in data and data["dispatch_plant"] != invoice.dispatch_plant)
                     or ("ship_to" in data and data["ship_to"] != invoice.ship_to)):
        raise ValidationError("The IRN is made, so the dispatch and delivery addresses are fixed. "
                              "The truck, transporter and distance can still change.")
    changes = {}
    for field in TRANSPORT_FIELDS:
        if field in data and getattr(invoice, field) != data[field]:
            changes[field] = str(data[field])
            setattr(invoice, field, data[field])
    # Where the goods actually leave from and go to may still change, as long as the tax on the bill does not.
    if "dispatch_plant" in data and data["dispatch_plant"] != invoice.dispatch_plant:
        plant = data["dispatch_plant"]
        if plant is not None and dispatch_plant_error(invoice, plant):
            raise ValidationError({"dispatch_plant": dispatch_plant_error(invoice, plant)})
        changes["dispatch_plant"] = plant.code if plant else ""
        invoice.dispatch_plant = plant
    if "ship_to" in data and data["ship_to"] != invoice.ship_to:
        ship = data["ship_to"]
        error = ship_to_error(invoice, ship)
        if error:
            raise ValidationError({"ship_to": error})
        changes["ship_to"] = ship.name if ship else "same as buyer"
        invoice.ship_to = ship
    if "packages" in changes:
        # Typed here: keep it if the bill is opened again, rather than adding up the lines' boxes.
        invoice.packages_manual = invoice.packages != sum(l.packets for l in invoice.lines.all())
    errors = transport_errors(invoice)
    if errors:
        raise ValidationError(errors)
    invoice.save(update_fields=[*TRANSPORT_FIELDS, "dispatch_plant", "ship_to", "packages_manual", "updated_at"])
    remember_vehicle(invoice)
    if changes:
        audit.record("UPDATE", invoice, user=user, request=request, changes=changes)
    return invoice


def _check_packing_match(invoice):
    """An invoice made by Autopack must bill its packing lists whole (legacy: BALQTY is read-only)."""
    packed = {}
    for pl in invoice.packing_lines.select_related("item"):
        packed[pl.item_id] = packed.get(pl.item_id, Decimal(0)) + pl.qty
    if not packed:
        return
    billed = {}
    for line in invoice.lines.all():
        billed[line.item_id] = billed.get(line.item_id, Decimal(0)) + line.qty
    for item_id in set(packed) | set(billed):
        if item_id in packed and billed.get(item_id, Decimal(0)) != packed[item_id]:
            code = invoice.packing_lines.filter(item_id=item_id).first().item.code
            raise ValidationError(f"{code}: the invoice has {billed.get(item_id, 0)} but the packing lists have "
                                  f"{packed[item_id]}. Packing lists are billed whole; remove the packing list from Autopack instead.")


def _close_order_if_complete(order):
    """Close an order once every line is billed in full or short-closed (an open-ended line stays open until closed)."""
    lines = list(order.lines.all())
    if not lines or any(line.is_open_ended and not line.closed for line in lines):
        return
    if all(line.closed or line.invoiced_qty() >= line.qty for line in lines):
        order.status = order.Status.CLOSED
        order.save(update_fields=["status"])


def _reopen_order(order):
    """A bill against the order was cancelled or opened again: the order is open again, unless every line
    was short-closed by hand (those stay closed)."""
    if order.status == order.Status.CLOSED and not all(line.closed for line in order.lines.all()):
        order.status = order.Status.OPEN
        order.save(update_fields=["status"])


# ---------------------------------------------------------------- order lines: short close, amendments


def close_order_line(line, *, reason="", user=None, request=None):
    """Short-close one order line (legacy PORDER.E_YN): its balance is no longer billed or packed."""
    if line.order.status == line.order.Status.CANCELLED:
        raise ValidationError("This order is cancelled.")
    if line.closed:
        raise ValidationError(f"Line {line.line_no} is already closed.")
    line.closed = True
    line.closed_at = timezone.now()
    line.closed_by = user
    line.close_reason = (reason or "")[:200]
    line.save(update_fields=["closed", "closed_at", "closed_by", "close_reason"])
    _close_order_if_complete(line.order)
    audit.record("UPDATE", line.order, user=user, request=request,
                 changes={"line_closed": line.line_no, "reason": line.close_reason})
    return line


def reopen_order_line(line, *, user=None, request=None):
    order = line.order
    if order.status == order.Status.CANCELLED:
        raise ValidationError("This order is cancelled.")
    if not line.closed:
        raise ValidationError(f"Line {line.line_no} is not closed.")
    line.closed = False
    line.closed_at = None
    line.closed_by = None
    line.close_reason = ""
    line.save(update_fields=["closed", "closed_at", "closed_by", "close_reason"])
    if order.status == order.Status.CLOSED and (line.is_open_ended or line.invoiced_qty() < line.qty):
        order.status = order.Status.OPEN
        order.save(update_fields=["status"])
    audit.record("UPDATE", order, user=user, request=request, changes={"line_reopened": line.line_no})
    return line


ORDER_SNAPSHOT_FIELDS = ("date", "customer_po_no", "customer_po_date", "is_job_work", "valid_from", "valid_upto", "remarks")
ORDER_LINE_SNAPSHOT_FIELDS = ("qty", "rate", "discount_pct", "delivery_date", "customer_po_line", "pack_qty", "remarks")


def _plain(value):
    return value.isoformat() if hasattr(value, "isoformat") else str(value) if value is not None else None


def order_snapshot(order):
    """The order header and lines as plain values, kept with each amendment."""
    return {
        "revision_no": order.revision_no,
        "revision_date": _plain(order.revision_date),
        **{f: _plain(getattr(order, f)) for f in ORDER_SNAPSHOT_FIELDS},
        "lines": [
            {"id": l.pk, "line_no": l.line_no, "item": l.item_id, "item_code": l.item.code,
             **{f: _plain(getattr(l, f)) for f in ORDER_LINE_SNAPSHOT_FIELDS}}
            for l in order.lines.select_related("item")
        ],
    }


def order_changes(before, after):
    """What an amendment changed, as rows a person can read: field, old, new (per line by item)."""
    out = []
    for f in ORDER_SNAPSHOT_FIELDS:
        if before.get(f) != after.get(f):
            out.append({"line": None, "item_code": "", "field": f, "old": before.get(f), "new": after.get(f)})
    old_lines = {l["id"]: l for l in before["lines"]}
    new_ids = set()
    for l in after["lines"]:
        new_ids.add(l["id"])
        prev = old_lines.get(l["id"])
        if prev is None:
            out.append({"line": l["line_no"], "item_code": l["item_code"], "field": "added", "old": None, "new": l["qty"]})
            continue
        for f in ORDER_LINE_SNAPSHOT_FIELDS:
            if prev.get(f) != l.get(f):
                out.append({"line": l["line_no"], "item_code": l["item_code"], "field": f, "old": prev.get(f), "new": l.get(f)})
    for pk, l in old_lines.items():
        if pk not in new_ids:
            out.append({"line": l["line_no"], "item_code": l["item_code"], "field": "removed", "old": l["qty"], "new": None})
    return out


def start_amendment(order, *, revision_date, reason="", user=None):
    """Keep the order as it is now and number the next revision. Call apply_amendment after changing it."""
    from .models import CustomerOrderRevision

    if order.status == order.Status.CANCELLED:
        raise ValidationError("A cancelled order can't be amended.")
    if revision_date < order.date:
        raise ValidationError({"revision_date": "The amendment date can't be before the order date."})
    if order.revision_date and revision_date < order.revision_date:
        raise ValidationError({"revision_date": f"The amendment date can't be before the last one ({order.revision_date:%d-%m-%Y})."})
    return CustomerOrderRevision(order=order, revision_no=order.revision_no + 1, revision_date=revision_date,
                                 reason=(reason or "")[:200], before=order_snapshot(order), changed_by=user)


def apply_amendment(revision, *, request=None):
    """After the order was changed: record what changed and bump its revision number and date."""
    order = revision.order
    order.revision_no = revision.revision_no
    order.revision_date = revision.revision_date
    order.save(update_fields=["revision_no", "revision_date"])
    revision.changes = order_changes(revision.before, order_snapshot(order))
    revision.save()
    if order.status == order.Status.CLOSED and any(
        not l.closed and (l.is_open_ended or l.invoiced_qty() < l.qty) for l in order.lines.all()
    ):
        order.status = order.Status.OPEN  # a quantity was raised: there is something to bill again
        order.save(update_fields=["status"])
    else:
        _close_order_if_complete(order)
    audit.record("UPDATE", order, user=revision.changed_by, request=request,
                 changes={"amendment": revision.revision_no, "reason": revision.reason, "changed": len(revision.changes)})
    return revision


def expired_order_warnings(invoice):
    """Orders this bill takes lines from whose validity ended before the bill date. CMC warns but bills anyway."""
    orders = {}
    if invoice.order_id:
        orders[invoice.order_id] = invoice.order
    for line in invoice.lines.all():
        if line.order_line_id:
            orders.setdefault(line.order_line.order_id, line.order_line.order)
    return [
        f"Order {o.number} was valid until {o.valid_upto:%d-%m-%Y}; this bill is dated {invoice.date:%d-%m-%Y}."
        for o in sorted(orders.values(), key=lambda o: o.pk) if o.expired_on(invoice.date)
    ]


def _check_cancel(doc):
    """Everything that could stop a cancellation is checked before the government portals are told,
    because a portal cancellation can't be taken back."""
    from apps.gst.ewaybill import check_invoice_cancellable
    from apps.gst.services import check_cancellable

    items = OpenItem.objects.filter(source_model=doc._meta.label, source_id=doc.pk, is_cancelled=False)
    if any(i.settled for i in items):
        raise ValidationError("Receipts are already adjusted against this document; remove them first.")
    einv = getattr(doc, "einvoice", None)
    if einv is not None:
        check_cancellable(einv)
    if isinstance(doc, SalesInvoice):
        check_invoice_cancellable(doc)


def cancel_preview(doc):
    """What cancelling this posted document would do, for the screen: whether it is allowed (and why not),
    and which IRN / e-way bills the portals will be asked to cancel with it, each with its 24-hour deadline."""
    from apps.gst.ewaybill import CANCEL_WINDOW
    from apps.gst.models import EInvoice, EwayBill

    if doc.status == DocStatus.CANCELLED:
        # After the fact: which IRN and e-way bills went with it, for the cancelled bill's step bar.
        gone = []
        if isinstance(doc, SalesInvoice):
            gone += [{"kind": "E-way bill", "no": e.ewb_no, "at": e.cancelled_at}
                     for e in EwayBill.objects.filter(invoice=doc, status=EwayBill.Status.CANCELLED).exclude(ewb_no="")]
        einv = getattr(doc, "einvoice", None)
        if einv is not None and einv.ewb_no and einv.ewb_cancelled_at:
            gone.append({"kind": "E-way bill", "no": einv.ewb_no, "at": einv.ewb_cancelled_at})
        if einv is not None and einv.irn and einv.status == EInvoice.Status.CANCELLED:
            gone.append({"kind": "IRN", "no": einv.irn, "at": einv.cancelled_at})
        return {"allowed": False, "why": "Already cancelled.", "also": [], "until": None, "cancelled": gone}
    if doc.status != DocStatus.POSTED:
        return None
    also = []
    if isinstance(doc, SalesInvoice):
        for ewb in EwayBill.objects.filter(invoice=doc, status=EwayBill.Status.GENERATED):
            also.append({"kind": "E-way bill", "no": ewb.ewb_no, "until": ewb.ewb_date + CANCEL_WINDOW if ewb.ewb_date else None,
                         "url": f"/gst/eway-bills/{ewb.pk}/cancel/"})
    einv = getattr(doc, "einvoice", None)
    if einv is not None and einv.status == EInvoice.Status.GENERATED:
        if einv.ewb_active:
            also.append({"kind": "E-way bill", "no": einv.ewb_no, "until": einv.ewb_date + CANCEL_WINDOW if einv.ewb_date else None,
                         "url": f"/gst/einvoices/{einv.pk}/cancel-e-way-bill/"})
        # The IRN goes with the invoice itself (url None): one request cancels both.
        also.append({"kind": "IRN", "no": einv.irn, "until": einv.ack_date + CANCEL_WINDOW if einv.ack_date else None, "url": None})
    why = ""
    try:
        if isinstance(doc, SalesInvoice) and doc.notes.exclude(status=DocStatus.CANCELLED).exists():
            raise ValidationError("Cancel the debit/credit notes raised against this invoice first.")
        _check_cancel(doc)
    except ValidationError as exc:
        why = " ".join(exc.messages)
    deadlines = [a["until"] for a in also if a["until"]]
    return {"allowed": not why, "why": why, "also": also, "until": min(deadlines) if deadlines else None}


def _cancel_einvoice(doc, reason=""):
    from apps.gst.ewaybill import cancel_for_invoice
    from apps.gst.services import cancel_irn

    _check_cancel(doc)

    if isinstance(doc, SalesInvoice):
        cancel_for_invoice(doc)
    einv = getattr(doc, "einvoice", None)
    if einv is not None:
        cancel_irn(einv, "2", (reason or "Cancelled")[:100])


CANCEL_MARGIN = timedelta(minutes=2)


def check_whole_invoice_cancellable(invoice):
    """Everything cancel_invoice would refuse, checked against the clock now. The cancel dialog sends this
    bill's e-way bills to the portal one by one before the bill and its IRN: each of those requests runs this
    first, so a deadline that passed while the page sat open stops the whole run before anything is cancelled.
    A deadline less than CANCEL_MARGIN away also stops it: the rest of the run might not make it in time."""
    if invoice.status != DocStatus.POSTED:
        raise ValidationError("Only posted invoices can be cancelled.")
    invoice.financial_year.check_date(invoice.date)
    if invoice.notes.exclude(status=DocStatus.CANCELLED).exists():
        raise ValidationError("Cancel the debit/credit notes raised against this invoice first.")
    _check_cancel(invoice)
    info = cancel_preview(invoice) or {}
    soon = [a for a in info.get("also", []) if a["until"] and a["until"] - timezone.now() < CANCEL_MARGIN]
    if soon:
        raise ValidationError(
            f"Less than {CANCEL_MARGIN.seconds // 60} minutes are left to cancel {soon[0]['kind']} {soon[0]['no']} on the "
            f"portal: not enough to cancel everything safely. After the deadline, correct the bill with a credit note.")


@transaction.atomic
def cancel_invoice(invoice, *, reason, user=None, request=None):
    invoice = SalesInvoice.objects.select_for_update().get(pk=invoice.pk)
    if invoice.status != DocStatus.POSTED:
        raise ValidationError("Only posted invoices can be cancelled. Delete drafts instead.")
    if not reason:
        raise ValidationError({"reason": "Give a reason for cancelling."})
    invoice.financial_year.check_date(invoice.date)
    if invoice.notes.exclude(status=DocStatus.CANCELLED).exists():
        raise ValidationError("Cancel the debit/credit notes raised against this invoice first.")
    _cancel_einvoice(invoice, reason)
    cancel_open_items(invoice)
    cancel_voucher(invoice.voucher)
    _return_stock(invoice, f"Cancelled invoice {invoice.number}")
    invoice.status = DocStatus.CANCELLED
    invoice.cancelled_at = timezone.now()
    invoice.cancel_reason = reason[:200]
    invoice.save()
    # Packing lists billed by this invoice become available for billing again (legacy purge resets BILLDATAID).
    invoice.packing_lines.update(invoice=None)
    orders = {l.order_line.order for l in invoice.lines.select_related("order_line__order") if l.order_line_id}
    if invoice.order_id:
        orders.add(invoice.order)
    for order in orders:
        _reopen_order(order)
    refresh_job_work_drafts(invoice.company, invoice.party_id)
    audit.record("CANCEL", invoice, user=user, request=request, changes={"reason": reason})
    return invoice


def _return_stock(invoice, reference):
    """Puts back the stock a posted invoice issued: what is still out (issued less already returned)."""
    from django.db.models import Sum as _Sum

    moves = StockMovement.objects.filter(source_model=invoice._meta.label, source_id=invoice.pk)
    net = moves.values("company_id", "item_id", "location_id", "owner_id").annotate(out=_Sum("qty_out"), back=_Sum("qty_in"))
    for m in net:
        left = (m["out"] or 0) - (m["back"] or 0)
        if left > 0:
            last = moves.filter(item_id=m["item_id"], location_id=m["location_id"], owner_id=m["owner_id"], qty_out__gt=0).last()
            StockMovement.objects.create(
                company_id=m["company_id"], item_id=m["item_id"], location_id=m["location_id"], date=invoice.date,
                qty_in=left, rate=last.rate if last else 0, reference=reference,
                source_model=invoice._meta.label, source_id=invoice.pk, owner_id=m["owner_id"],
            )


def irn_maybe_made(einv):
    """True when an IRN request went out and its answer is unknown (a timeout or a lost reply), so the IRP may
    have registered the bill. A refusal from the IRP carries its error code ("2189: ..."): then nothing was made."""
    import re

    from apps.gst.models import EInvoice

    if einv is None or einv.status not in (EInvoice.Status.PENDING, EInvoice.Status.FAILED) or not einv.attempts:
        return False
    return not re.match(r"^\d{4}:", einv.error or "")


def edit_preview(invoice):
    """Whether a posted bill can be opened again to correct it, and what that would do.

    A bill with an IRN can't change: the IRN fixes its contents for good, so the way out is to cancel it and
    make a new bill. Without an IRN the bill opens again as a draft with the same number: stock, accounts and
    job work are reversed, a live e-way bill is cancelled on the portal (it would no longer match), and once
    posted again the bill gets its e-way bill and IRN as any new bill does."""
    from apps.gst.ewaybill import CANCEL_WINDOW, check_cancellable
    from apps.gst.models import EInvoice, EwayBill

    if invoice.status != DocStatus.POSTED:
        return None
    ewbs = list(EwayBill.objects.filter(invoice=invoice, status=EwayBill.Status.GENERATED))
    einv = getattr(invoice, "einvoice", None)
    why = ""
    try:
        if einv is not None and einv.status == EInvoice.Status.GENERATED:
            raise ValidationError(
                f"The IRN is made, and a bill with an IRN can't be changed. To correct it, cancel it "
                f"(and its IRN) and make a new bill.")
        if invoice.notes.exclude(status=DocStatus.CANCELLED).exists():
            raise ValidationError("Debit/credit notes are raised against this bill: cancel them first.")
        if OpenItem.objects.filter(source_model=invoice._meta.label, source_id=invoice.pk, is_cancelled=False, settled__gt=0).exists():
            raise ValidationError("Receipts are already adjusted against this bill: remove them first.")
        invoice.financial_year.check_date(invoice.date)
        if irn_maybe_made(einv):
            raise ValidationError(
                "An IRN request for this bill got no clear answer from the IRP, so the IRN may already be made. "
                "Retry it on the IRN step first: if the IRP made it, the bill can't change; if the IRP refuses it, "
                "the bill can be edited.")
        for ewb in ewbs:
            check_cancellable(ewb)
    except ValidationError as exc:
        why = " ".join(exc.messages)
    return {
        "allowed": not why, "why": why,
        "ewbs": [{"no": e.ewb_no, "until": e.ewb_date + CANCEL_WINDOW if e.ewb_date else None} for e in ewbs],
        "irn_queued": bool(einv is not None and einv.status in (EInvoice.Status.PENDING, EInvoice.Status.FAILED)),
    }


@transaction.atomic
def reopen_invoice(invoice, *, user=None, request=None):
    """Opens a posted bill (no IRN) again as a draft with the same number, so it can be corrected and posted again."""
    from apps.gst.ewaybill import cancel as cancel_ewb
    from apps.gst.models import EInvoice, EwayBill

    invoice = SalesInvoice.objects.select_for_update().get(pk=invoice.pk)
    # Lock the queued IRN too, so the worker (or a Retry) can't send it while the bill is being opened, and the
    # bill's open items, so a receipt can't be adjusted against them half-way.
    einv = EInvoice.objects.select_for_update().filter(invoice=invoice).first()
    list(OpenItem.objects.select_for_update().filter(source_model=invoice._meta.label, source_id=invoice.pk))
    preview = edit_preview(invoice)
    if preview is None:
        raise ValidationError("Only a posted bill can be opened for correction.")
    if not preview["allowed"]:
        raise ValidationError(preview["why"])
    # The books first, the portal last: if the portal refuses, everything here rolls back and the ERP still
    # matches the portal. (A bill has at most one live stand-alone e-way bill.)
    if einv is not None:
        einv.delete()  # never made (queued, or refused by the IRP): it is queued again when the bill is posted again
    cancel_open_items(invoice)
    cancel_voucher(invoice.voucher)
    _return_stock(invoice, f"Invoice {invoice.number} opened for correction")
    JobWorkReturn.objects.filter(invoice=invoice).delete()
    refresh_job_work_drafts(invoice.company, invoice.party_id)
    orders = {l.order_line.order for l in invoice.lines.select_related("order_line__order") if l.order_line_id}
    if invoice.order_id:
        orders.add(invoice.order)
    for order in orders:
        _reopen_order(order)
    for ewb in EwayBill.objects.select_for_update().filter(invoice=invoice, status=EwayBill.Status.GENERATED):
        cancel_ewb(ewb, reason_code=3, remarks=f"Invoice {invoice.number} being corrected", user=user)
    invoice.status = DocStatus.DRAFT
    invoice.voucher = None
    invoice.posted_at = None
    invoice.posted_by = None
    invoice.save()
    audit.record("REOPEN", invoice, user=user, request=request, changes={"number": invoice.number,
                 "e_way_bills_cancelled": [e["no"] for e in preview["ewbs"]]})
    return invoice


def _gives_parts_back(note):
    """A rejection or wrong-bill credit note on a job work invoice: the parts count as with us again, on the customer's
    challans (gate.services._less_credited)."""
    return (note.puts_parts_back and note.against_invoice_id is not None
            and JobWorkReturn.objects.filter(invoice_id=note.against_invoice_id).exists())


QTY_REASONS = (SalesNote.Reason.REJECTION, SalesNote.Reason.WRONG, SalesNote.Reason.SHORT)


def _link_bill_lines(note, inv):
    """Point each note line at the bill line it corrects (CMC REF_BILLDATAID) when the bill has just one line of
    that item; with several, the user picks it on the screen."""
    if inv is None:
        return
    by_item = defaultdict(list)
    for line in inv.lines.all():
        by_item[line.item_id].append(line)
    for line in note.lines.filter(against_line__isnull=True):
        if len(by_item[line.item_id]) == 1:
            line.against_line = by_item[line.item_id][0]
            line.save(update_fields=["against_line"])


def _check_credit_note(note, inv):
    """A credit note can't give back more than the invoice: in value, and for returns / short supply in quantity per item."""
    if inv is None:
        if note.reason in QTY_REASONS:
            raise ValidationError({"against_invoice": "Pick the invoice the goods were billed on."})
        return
    earlier = inv.notes.filter(status=DocStatus.POSTED, note_type=SalesNote.NoteType.CREDIT).exclude(pk=note.pk)
    credited = earlier.aggregate(t=Sum("grand_total"))["t"] or ZERO
    if credited + note.grand_total > inv.grand_total:
        left = max(inv.grand_total - credited, ZERO)
        raise ValidationError(f"Credit notes would exceed invoice {inv.number}: only {left} of {inv.grand_total} is left to credit.")
    if note.reason not in QTY_REASONS:
        return
    billed = defaultdict(lambda: ZERO)
    for row in inv.lines.values("item_id").annotate(q=Sum("qty")):
        billed[row["item_id"]] = row["q"] or ZERO
    taken = defaultdict(lambda: ZERO)
    for row in SalesNoteLine.objects.filter(note__in=earlier.filter(reason__in=QTY_REASONS)).values("item_id").annotate(q=Sum("qty")):
        taken[row["item_id"]] = row["q"] or ZERO
    mine = defaultdict(lambda: ZERO)
    codes = {}
    for line in note.lines.select_related("item"):
        mine[line.item_id] += line.qty
        codes[line.item_id] = line.item.code
    for item_id, qty in mine.items():
        if item_id not in billed:
            raise ValidationError(f"{codes[item_id]} is not on invoice {inv.number}.")
        room = billed[item_id] - taken[item_id]
        if qty > room:
            raise ValidationError(f"{codes[item_id]}: invoice {inv.number} had {billed[item_id].normalize():f}, and "
                                  f"{taken[item_id].normalize():f} is already credited; only "
                                  f"{max(room, ZERO).normalize():f} can come back.")
    # And per bill line, for lines that say which one they correct.
    asked = defaultdict(lambda: ZERO)
    for line in note.lines.filter(against_line__isnull=False).select_related("against_line"):
        if line.against_line.invoice_id != inv.pk or line.against_line.item_id != line.item_id:
            raise ValidationError(f"Line {line.line_no}: the bill line is not this item on invoice {inv.number}.")
        asked[line.against_line] += line.qty
    for bill_line, qty in asked.items():
        before = SalesNoteLine.objects.filter(
            note__in=earlier.filter(reason__in=QTY_REASONS), against_line=bill_line,
        ).aggregate(q=Sum("qty"))["q"] or ZERO
        if before + qty > bill_line.qty:
            raise ValidationError(f"Bill line {bill_line.line_no}: {bill_line.qty} billed and {before} already credited; "
                                  f"only {max(bill_line.qty - before, ZERO)} can be credited.")


@transaction.atomic
def post_note(note, *, user=None, request=None):
    note = SalesNote.objects.select_for_update().select_related("company__state", "party", "series").get(pk=note.pk)
    doc_type = DocType.CREDIT_NOTE if note.note_type == SalesNote.NoteType.CREDIT else DocType.DEBIT_NOTE
    _validate_common(note, doc_type)
    inv = note.against_invoice
    if inv is not None:
        if inv.status != DocStatus.POSTED or inv.party_id != note.party_id:
            raise ValidationError({"against_invoice": "Pick a posted invoice of the same party."})
        note.invoice_type = inv.invoice_type
        note.place_of_supply = inv.place_of_supply
    if note.returns_stock and note.location is None:
        raise ValidationError({"location": "Choose the location that receives the returned goods."})
    recalculate(note)
    _check_einvoice_rates(note)
    _link_bill_lines(note, inv)
    if note.lines.filter(against_line__isnull=False).exclude(against_line__invoice=inv).exists():
        raise ValidationError({"lines": "A line points at a bill line of another invoice: pick it again."})
    if note.note_type == SalesNote.NoteType.CREDIT:
        _check_credit_note(note, inv)
    note.gst_reason = note.get_gst_reason()

    company, party = note.company, note.party
    note.number = NumberSeries.allocate(note.series_id, note.date)
    is_credit = note.note_type == SalesNote.NoteType.CREDIT
    sign = -1 if is_credit else +1

    if note.returns_stock:
        # parts returned against a job work bill are the customer's again; anything else comes back as own stock
        owner = party if (inv is not None and inv.job_work) else None
        for line in note.lines.select_related("item"):
            if line.item.is_stocked:
                StockMovement.objects.create(
                    company=company, item=line.item, location=note.location, date=note.date, qty_in=line.qty,
                    rate=line.rate, reference=f"Credit note {note.number}", source_model=note._meta.label, source_id=note.pk,
                    owner=owner,
                )

    income = LedgerAccount.system(company, K.SALES_RETURN if is_credit else K.SALES)
    if is_credit:
        lines = [(party.ledger, 0, note.grand_total, f"Credit note {note.number}"), (income, note.taxable_value, 0, "")]
    else:
        lines = [(party.ledger, note.grand_total, 0, f"Debit note {note.number}"), (income, 0, note.taxable_value, "")]
    lines += _tax_lines(note, sign=sign)
    lines += _round_line(company, note.round_off, sign=sign)
    note.voucher = create_voucher(
        company=company, financial_year=note.financial_year,
        voucher_type=Voucher.VoucherType.CREDIT_NOTE if is_credit else Voucher.VoucherType.DEBIT_NOTE,
        number=note.number, date=note.date, narration=f"{note.get_note_type_display()} {note.number} - {party.name}",
        lines=lines, source=note,
    )
    # A debit note is billed like an invoice: due after the customer's credit days. A credit note counts from its date.
    due = note.date if is_credit else note.date + timedelta(days=party.credit_days)
    open_item_for(
        note, company=company, party=party, doc_type=note.note_type, doc_number=note.number, doc_date=note.date,
        due_date=due, amount=note.grand_total * (-1 if is_credit else 1),
    )
    # The company's choice at posting stays with the note, so changing the setting later doesn't rewrite old challans.
    note.reopens_challans = note.reason != SalesNote.Reason.REJECTION or note.company.rejection_note_reopens_challans
    note.status = DocStatus.POSTED
    note.posted_by = user
    note.posted_at = timezone.now()
    note.save()
    _maybe_queue_einvoice(note, note=note)
    if _gives_parts_back(note):
        refresh_job_work_drafts(company, party.pk)
    audit.record("POST", note, user=user, request=request, changes={"number": note.number, "total": str(note.grand_total)})
    return note


@transaction.atomic
def cancel_note(note, *, reason, user=None, request=None):
    note = SalesNote.objects.select_for_update().get(pk=note.pk)
    if note.status != DocStatus.POSTED:
        raise ValidationError("Only posted notes can be cancelled.")
    if not reason:
        raise ValidationError({"reason": "Give a reason for cancelling."})
    note.financial_year.check_date(note.date)
    if _gives_parts_back(note):
        rebilled = JobWorkReturn.objects.filter(
            invoice__status=DocStatus.POSTED, invoice__date__gte=note.date, invoice__party_id=note.party_id,
            receipt_line__in=note.against_invoice.job_work_returns.values("receipt_line"),
        ).exclude(invoice_id=note.against_invoice_id).select_related("invoice").first()
        if rebilled:
            raise ValidationError(f"The returned parts are already billed again on invoice {rebilled.invoice.number}. Cancel that first.")
    _cancel_einvoice(note, reason)
    cancel_open_items(note)
    cancel_voucher(note.voucher)
    for movement in StockMovement.objects.filter(source_model=note._meta.label, source_id=note.pk, qty_in__gt=0):
        if not movement.company.allow_negative_stock and stock_on_hand(movement.item, movement.location, lock=True, owner=movement.owner) < movement.qty_in:
            raise ValidationError(f"{movement.item.code} returned on this note has already been used or sent out again.")
        StockMovement.objects.create(
            company=movement.company, item=movement.item, location=movement.location, date=movement.date,
            qty_out=movement.qty_in, rate=movement.rate, reference=f"Cancelled note {note.number}",
            source_model=movement.source_model, source_id=movement.source_id, owner_id=movement.owner_id,
        )
    note.status = DocStatus.CANCELLED
    note.cancelled_at = timezone.now()
    note.cancel_reason = reason[:200]
    note.save()
    if _gives_parts_back(note):
        refresh_job_work_drafts(note.company, note.party_id)
    audit.record("CANCEL", note, user=user, request=request, changes={"reason": reason})
    return note
