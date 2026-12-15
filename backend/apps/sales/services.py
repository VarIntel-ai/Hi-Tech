"""Business operations on sales documents: recalculate, post, cancel.

Posting replaces the legacy stored procedures (ppIUSB_GST, ppIUDC_GST): it
allocates the document number and books stock, the accounting voucher and the
receivable in one transaction.
"""

from collections import defaultdict
from datetime import timedelta
from decimal import Decimal

from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Sum
from django.utils import timezone

from apps.accounts.models import LedgerAccount, OpenItem, Voucher
from apps.accounts.services import cancel_open_items, cancel_voucher, create_voucher, open_item_for
from apps.core import audit
from apps.core.models import DocType, FinancialYear, NumberSeries
from apps.inventory.models import StockMovement, stock_on_hand
from apps.masters.models import Party, PartyItem

from . import tax

ZERO = Decimal(0)
from .models import DocStatus, InvoiceType, JobWorkChoice, JobWorkReturn, SalesInvoice, SalesNote, SalesNoteLine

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


def allocate_job_work(invoice):
    """Match each line of a job work invoice to the customer's challans.

    Challans picked by hand (JobWorkChoice) are used first; the rest goes to the oldest open challans.
    Returns the shortfalls as [(line, missing_qty)]; empty when every part is covered."""
    from apps.gate.services import open_challan_lines

    JobWorkReturn.objects.filter(invoice=invoice).delete()
    if not invoice.job_work:
        return []
    picks = defaultdict(list)  # item id -> [[receipt line id, qty still to take]]
    for choice in invoice.job_work_choices.select_related("receipt_line__receipt").order_by(
        "receipt_line__receipt__date", "receipt_line_id"
    ):
        picks[choice.receipt_line.item_id].append([choice.receipt_line_id, choice.qty])
    short, used, open_by_item, taken = [], defaultdict(Decimal), {}, {}
    for line in invoice.lines.select_related("item").order_by("line_no"):
        if not line.item.is_stocked:
            continue  # a charge such as tooling or packing has no parts to send back
        if line.item_id not in open_by_item:
            open_by_item[line.item_id] = open_challan_lines(
                invoice.company, invoice.party, line.item, as_on=invoice.date, exclude_invoice=invoice
            )
        challans = open_by_item[line.item_id]
        by_id = {receipt_line.pk: (receipt_line, balance) for receipt_line, balance in challans}
        need = line.qty

        def take_from(receipt_line, balance, limit):
            nonlocal need
            qty = min(need, limit, balance - used[receipt_line.pk])
            if qty <= 0:
                return Decimal(0)
            key = (line.pk, receipt_line.pk)
            taken[key] = (line, receipt_line, taken.get(key, (None, None, Decimal(0)))[2] + qty)
            used[receipt_line.pk] += qty
            need -= qty
            return qty

        for pick in picks.get(line.item_id, []):
            if need <= 0:
                break
            if pick[0] in by_id:
                pick[1] -= take_from(*by_id[pick[0]], pick[1])
        for receipt_line, balance in challans:
            if need <= 0:
                break
            take_from(receipt_line, balance, need)
        if need > 0:
            short.append((line, need))
    JobWorkReturn.objects.bulk_create(
        JobWorkReturn(invoice=invoice, invoice_line=line, receipt_line=receipt_line, qty=qty, rate=receipt_line.rate,
                      value=(qty * receipt_line.rate).quantize(Decimal("0.01")))
        for line, receipt_line, qty in taken.values()
    )
    return short


def job_work_challan_options(invoice):
    """For the "Change challans" picker: per item on a job work invoice, its quantity and the customer's
    open challans, with how much this invoice takes from each now."""
    from apps.gate.services import open_challan_lines

    if not invoice.job_work:
        return []
    need = {}
    for line in invoice.lines.select_related("item__uom").order_by("line_no"):
        if line.item.is_stocked:
            item, qty = need.get(line.item_id, (line.item, Decimal(0)))
            need[line.item_id] = (item, qty + line.qty)
    taken = defaultdict(Decimal)
    for r in invoice.job_work_returns.all():
        taken[r.receipt_line_id] += r.qty
    chosen = set(invoice.job_work_choices.values_list("receipt_line__item_id", flat=True))
    out = []
    for item, qty in need.values():
        rows = open_challan_lines(invoice.company, invoice.party, item, as_on=invoice.date, exclude_invoice=invoice)
        out.append({
            "item": item.pk, "item_code": item.code, "item_name": item.name, "uom": item.uom.code if item.uom_id else "",
            "qty": str(qty), "chosen": item.pk in chosen,
            "challans": [{
                "receipt_line": rl.pk, "receipt_number": rl.receipt.number,
                "f57_no": rl.receipt.f57_no or rl.receipt.challan_no or rl.receipt.number,
                "f57_date": rl.receipt.f57_date or rl.receipt.challan_date or rl.receipt.date,
                "received_qty": str(rl.received_qty), "balance_qty": str(balance), "taken": str(taken[rl.pk]),
            } for rl, balance in rows],
        })
    return out


@transaction.atomic
def choose_job_work_challans(invoice, *, item_id, picks, user=None, request=None):
    """Set which challans a draft job work invoice sends one item's parts back against.

    picks is [{"receipt_line": id, "qty": n}, ...] adding up to the item's quantity on the invoice,
    or None to go back to oldest first."""
    from apps.gate.services import open_challan_lines

    invoice = SalesInvoice.objects.select_for_update().select_related("party", "company").get(pk=invoice.pk)
    if invoice.status != DocStatus.DRAFT:
        raise ValidationError("Challans can only be changed on a draft invoice.")
    if not invoice.job_work:
        raise ValidationError("This is not a job work invoice.")
    lines = [l for l in invoice.lines.select_related("item") if str(l.item_id) == str(item_id) and l.item.is_stocked]
    if not lines:
        raise ValidationError({"item": "This item is not on the invoice."})
    item = lines[0].item
    total = sum((l.qty for l in lines), start=Decimal(0))
    existing = JobWorkChoice.objects.filter(invoice=invoice, receipt_line__item=item)
    if picks is None:
        existing.delete()
        allocate_job_work(invoice)
        audit.record("UPDATE", invoice, user=user, request=request, changes={"job_work_challans": {item.code: "oldest first"}})
        return invoice
    if not isinstance(picks, list):
        raise ValidationError({"picks": "Send a list of challans and quantities."})
    open_lines = {rl.pk: (rl, balance) for rl, balance in
                  open_challan_lines(invoice.company, invoice.party, item, as_on=invoice.date, exclude_invoice=invoice)}
    wanted = {}
    for pick in picks:
        try:
            receipt_line_id = int(pick.get("receipt_line"))
            qty = Decimal(str(pick.get("qty") or 0))
        except (AttributeError, TypeError, ValueError, ArithmeticError):
            raise ValidationError({"picks": "Each pick needs a challan and a quantity."})
        if qty < 0:
            raise ValidationError({"picks": "A quantity cannot be negative."})
        if qty == 0:
            continue
        if receipt_line_id in wanted:
            raise ValidationError({"picks": "The same challan is listed twice."})
        if receipt_line_id not in open_lines:
            raise ValidationError({"picks": f"That challan has no {item.code} left to send back, or is not {invoice.party.name}'s."})
        receipt_line, balance = open_lines[receipt_line_id]
        if qty > balance:
            no = receipt_line.receipt.f57_no or receipt_line.receipt.challan_no or receipt_line.receipt.number
            raise ValidationError({"picks": f"Only {balance.normalize():f} {item.code} is left on challan {no}."})
        wanted[receipt_line_id] = qty
    picked = sum(wanted.values(), start=Decimal(0))
    if picked != total:
        raise ValidationError({"picks": f"Pick exactly {total.normalize():f} {item.code} (the quantity on this invoice); "
                                        f"you picked {picked.normalize():f}."})
    existing.delete()
    JobWorkChoice.objects.bulk_create(JobWorkChoice(invoice=invoice, receipt_line_id=k, qty=v) for k, v in wanted.items())
    allocate_job_work(invoice)
    audit.record("UPDATE", invoice, user=user, request=request, changes={"job_work_challans": {
        item.code: {open_lines[k][0].receipt.number: f"{v.normalize():f}" for k, v in wanted.items()}}})
    return invoice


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
    chosen = set(invoice.job_work_choices.values_list("receipt_line_id", flat=True))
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
            "chosen": rl.pk in chosen,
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


def fill_buyer(doc):
    party = doc.party
    doc.bill_name = party.name
    doc.bill_gstin = party.gstin
    doc.bill_address = _address(party)
    doc.bill_state = party.state
    if doc.place_of_supply_id is None:
        ship_to = getattr(doc, "ship_to", None)
        if doc.invoice_type in (InvoiceType.EXPORT_WITH_PAY, InvoiceType.EXPORT_WITHOUT_PAY):
            from apps.core.models import State

            doc.place_of_supply = State.objects.filter(code="96").first() or party.state
        elif getattr(doc, "job_work", False):
            # Job work is a service: the place of supply is where the customer is registered, not where the parts go.
            doc.place_of_supply = party.state
        else:
            doc.place_of_supply = ship_to.state if ship_to else party.state


def recalculate(doc):
    """Refresh buyer details, line tax rates and all amounts on a draft document."""
    if doc.status != DocStatus.DRAFT:
        raise ValidationError("Only draft documents can be recalculated.")
    doc.financial_year = FinancialYear.for_date(doc.company, doc.date)
    fill_buyer(doc)
    lines = list(doc.lines.select_related("item__hsn", "item__uom"))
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
        if isinstance(doc, SalesInvoice) and not line.customer_item_code:
            entry = PartyItem.current(doc.party, line.item, doc.date)
            if entry:
                line.customer_item_code = entry.customer_item_code
        inputs.append(tax.LineIn(line.qty, line.rate, line.gst_rate, line.discount_pct, line.cess_rate))

    kind = tax.supply_kind(doc.company.state.code, doc.place_of_supply.code, doc.invoice_type)
    is_invoice = isinstance(doc, SalesInvoice)
    totals = tax.compute_document(
        inputs,
        kind,
        freight=doc.freight_amount if is_invoice else 0,
        tcs_rate=doc.tcs_rate if is_invoice else 0,
        round_off=doc.company.round_off_invoice,
    )
    fields = ["discount_amount", "taxable_value", "cgst_amount", "sgst_amount", "igst_amount", "cess_amount", "line_total"]
    for line, out in zip(lines, totals.lines):
        for f in fields:
            setattr(line, f, getattr(out, f))
    if lines:
        type(lines[0]).objects.bulk_update(
            lines, fields + ["hsn_code", "uqc", "gst_rate", "cess_rate", "description"]
            + (["customer_item_code"] if is_invoice else [])
        )
    for f in ("taxable_value", "cgst_amount", "sgst_amount", "igst_amount", "cess_amount", "round_off", "grand_total"):
        setattr(doc, f, getattr(totals, f))
    if is_invoice:
        doc.freight_tax = totals.freight_tax
        doc.tcs_amount = totals.tcs_amount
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


def _maybe_queue_einvoice(doc, **link):
    from apps.gst.models import EInvoice

    if doc.company.einvoice_enabled and doc.invoice_type != InvoiceType.B2C and doc.company.gstin:
        EInvoice.objects.create(company=doc.company, **link)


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
        if not ol.is_open_ended and ol.invoiced_qty(exclude_invoice=invoice) + qty > ol.qty:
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
        short = allocate_job_work(invoice)
        if short:
            line, missing = short[0]
            raise ValidationError(
                f"Line {line.line_no}: {missing.normalize():f} {line.item.code} is more than is left on "
                f"{party.name}'s job work challans. Enter and authorise their material receipt first, "
                f"or untick 'Job work invoice'."
            )

    invoice.number = NumberSeries.allocate(invoice.series_id)

    # Stock issue; stock packed for other customers' packing lists is not free to bill
    for line in invoice.lines.select_related("item"):
        if not line.item.is_stocked:
            continue
        if not company.allow_negative_stock:
            from apps.despatch.models import reserved_stock

            on_hand = stock_on_hand(line.item, invoice.location, lock=True)
            held = reserved_stock(line.item, invoice.location, exclude_invoice=invoice)
            if on_hand - held < line.qty:
                packed = f" ({held} of it is packed for other invoices)" if held else ""
                raise ValidationError(
                    f"Not enough stock of {line.item.code} at {invoice.location.code}: {on_hand} on hand{packed}, "
                    f"{line.qty} needed."
                )
        StockMovement.objects.create(
            company=company, item=line.item, location=invoice.location, date=invoice.date, qty_out=line.qty,
            rate=line.rate, reference=f"Invoice {invoice.number}", source_model=invoice._meta.label, source_id=invoice.pk,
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
    invoice.save()

    orders = {l.order_line.order for l in invoice.lines.select_related("order_line__order") if l.order_line_id}
    if invoice.order_id:
        orders.add(invoice.order)
    for order in orders:
        _close_order_if_complete(order)
    refresh_job_work_drafts(company, party.pk, exclude=invoice)
    _maybe_queue_einvoice(invoice, invoice=invoice)
    audit.record("POST", invoice, user=user, request=request, changes={"number": invoice.number, "total": str(invoice.grand_total)})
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
    lines = list(order.lines.all())
    if any(line.is_open_ended for line in lines):
        return
    if all(line.invoiced_qty() >= line.qty for line in lines):
        order.status = order.Status.CLOSED
        order.save(update_fields=["status"])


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


def _cancel_einvoice(doc):
    from apps.gst.ewaybill import cancel_for_invoice
    from apps.gst.services import cancel_irn

    _check_cancel(doc)

    if isinstance(doc, SalesInvoice):
        cancel_for_invoice(doc)
    einv = getattr(doc, "einvoice", None)
    if einv is not None:
        cancel_irn(einv)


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
    _cancel_einvoice(invoice)
    cancel_open_items(invoice)
    cancel_voucher(invoice.voucher)
    for movement in StockMovement.objects.filter(source_model=invoice._meta.label, source_id=invoice.pk, qty_out__gt=0):
        StockMovement.objects.create(
            company=movement.company, item=movement.item, location=movement.location, date=movement.date,
            qty_in=movement.qty_out, rate=movement.rate, reference=f"Cancelled invoice {invoice.number}",
            source_model=movement.source_model, source_id=movement.source_id,
        )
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
        if order.status == order.Status.CLOSED:
            order.status = order.Status.OPEN
            order.save(update_fields=["status"])
    refresh_job_work_drafts(invoice.company, invoice.party_id)
    audit.record("CANCEL", invoice, user=user, request=request, changes={"reason": reason})
    return invoice


def _gives_parts_back(note):
    """A rejection credit note on a job work invoice: the customer's parts are with us again."""
    return (note.returns_stock and note.against_invoice_id is not None
            and JobWorkReturn.objects.filter(invoice_id=note.against_invoice_id).exists())


QTY_REASONS = (SalesNote.Reason.REJECTION, SalesNote.Reason.SHORT)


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
            raise ValidationError(f"{codes[item_id]}: invoice {inv.number} had {billed[item_id]}, and {taken[item_id]} is already "
                                  f"credited; only {max(room, ZERO)} can come back.")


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
    if note.note_type == SalesNote.NoteType.CREDIT:
        _check_credit_note(note, inv)

    company, party = note.company, note.party
    note.number = NumberSeries.allocate(note.series_id)
    is_credit = note.note_type == SalesNote.NoteType.CREDIT
    sign = -1 if is_credit else +1

    if note.returns_stock:
        for line in note.lines.select_related("item"):
            if line.item.is_stocked:
                StockMovement.objects.create(
                    company=company, item=line.item, location=note.location, date=note.date, qty_in=line.qty,
                    rate=line.rate, reference=f"Credit note {note.number}", source_model=note._meta.label, source_id=note.pk,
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
    open_item_for(
        note, company=company, party=party, doc_type=note.note_type, doc_number=note.number, doc_date=note.date,
        due_date=note.date, amount=note.grand_total * (-1 if is_credit else 1),
    )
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
    _cancel_einvoice(note)
    cancel_open_items(note)
    cancel_voucher(note.voucher)
    for movement in StockMovement.objects.filter(source_model=note._meta.label, source_id=note.pk, qty_in__gt=0):
        if not movement.company.allow_negative_stock and stock_on_hand(movement.item, movement.location, lock=True) < movement.qty_in:
            raise ValidationError(f"{movement.item.code} returned on this note has already been used or sent out again.")
        StockMovement.objects.create(
            company=movement.company, item=movement.item, location=movement.location, date=movement.date,
            qty_out=movement.qty_in, rate=movement.rate, reference=f"Cancelled note {note.number}",
            source_model=movement.source_model, source_id=movement.source_id,
        )
    note.status = DocStatus.CANCELLED
    note.cancelled_at = timezone.now()
    note.cancel_reason = reason[:200]
    note.save()
    if _gives_parts_back(note):
        refresh_job_work_drafts(note.company, note.party_id)
    audit.record("CANCEL", note, user=user, request=request, changes={"reason": reason})
    return note
