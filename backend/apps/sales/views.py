from decimal import Decimal

import django_filters
from django.core.exceptions import ValidationError
from django.core.mail import EmailMessage
from django.db import transaction
from django.db.models import Count, F, Sum
from django.http import HttpResponse
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework import serializers
from rest_framework.decorators import action, api_view
from rest_framework.response import Response

from apps.core import audit
from apps.core.base import CompanyScopedViewSet, LastDocThroughMixin
from apps.core.context import get_companies, get_company
from apps.core.grid import BOOL, CHOICE, DATE, NUMBER, Col, auto_col
from apps.core.models import State
from apps.core.permissions import require_perm
from apps.masters.models import Item, Party, PartyAddress, PartyItem

from . import pdf, services, tax
from .models import CustomerOrder, CustomerOrderLine, DocStatus, SalesInvoice, SalesNote
from .serializers import CustomerOrderSerializer, SalesInvoiceSerializer, SalesNoteSerializer


class DocumentFilter(django_filters.FilterSet):
    date_from = django_filters.DateFilter(field_name="date", lookup_expr="gte")
    date_to = django_filters.DateFilter(field_name="date", lookup_expr="lte")


class InvoiceFilter(DocumentFilter):
    ewb = django_filters.CharFilter(method="filter_ewb", help_text="missing = posted invoices without a live e-way bill")

    class Meta:
        model = SalesInvoice
        fields = ["status", "party", "invoice_type", "series", "order", "job_work"]

    def filter_ewb(self, qs, name, value):
        return services.without_eway_bill(qs) if value == "missing" else qs

    stage = django_filters.CharFilter(method="filter_stage", help_text="waiting_ewb, waiting_irn or done")

    def filter_stage(self, qs, name, value):
        return services.filter_stage(qs, value)


class NoteFilter(DocumentFilter):
    class Meta:
        model = SalesNote
        fields = ["status", "party", "note_type", "series", "against_invoice"]

    stage = django_filters.CharFilter(method="filter_stage", help_text="waiting_irn or done")

    def filter_stage(self, qs, name, value):
        return services.filter_stage(qs, value, notes=True)


class OrderFilter(DocumentFilter):
    class Meta:
        model = CustomerOrder
        fields = ["status", "party", "series", "approval_status", "is_job_work"]


# The invoice and note lists' columns (Excel-style filters and heading sort, apps/core/grid.py).
DOCUMENT_GRID = {
    "number": Col("number"),
    "date": Col("date", DATE),
    "party": Col("party__name"),
    "gstin": Col("bill_gstin"),
    "taxable": Col("taxable_value", NUMBER),
    "tax": Col("grid_tax", NUMBER, annotate=F("cgst_amount") + F("sgst_amount") + F("igst_amount") + F("cess_amount")),
    "total": Col("grand_total", NUMBER),
    "status": Col("status", CHOICE),
    "irn": Col("einvoice__ack_no"),
}


class DraftOnlyMixin:
    """Posted documents are immutable; only drafts can be edited or deleted."""

    def perform_destroy(self, instance):
        if instance.status != DocStatus.DRAFT:
            raise ValidationError("Only drafts can be deleted. Cancel posted documents instead.")
        if getattr(instance, "number", "") and isinstance(instance, SalesInvoice):
            raise ValidationError(f"{instance.number} was posted before and keeps its number: post it again, then cancel it if it isn't wanted.")
        super().perform_destroy(instance)

    def perform_create(self, serializer):
        serializer.save(company=self.get_company(), created_by=self.request.user)
        audit.record("CREATE", serializer.instance, request=self.request)

    def _pdf_response(self, doc, filename):
        copies = self.request.query_params.get("copies")
        copy_list = None
        if copies == "1":
            copy_list = ["ORIGINAL FOR RECIPIENT"] if isinstance(doc, SalesInvoice) else ["ORIGINAL"]
        response = HttpResponse(pdf.render(doc, copy_list), content_type="application/pdf")
        response["Content-Disposition"] = f'inline; filename="{filename}.pdf"'
        return response


class CustomerOrderViewSet(CompanyScopedViewSet):
    queryset = CustomerOrder.objects.select_related("party").prefetch_related("lines__item")
    serializer_class = CustomerOrderSerializer
    filterset_class = OrderFilter
    search_fields = ["number", "party__name", "customer_po_no"]
    # The order list's columns (Excel-style filters and heading sort, apps/core/grid.py).
    grid_columns = {
        "number": Col("number"), "date": Col("date", DATE), "party": Col("party__name"), "po": Col("customer_po_no"),
        "lines": Col("grid_lines", NUMBER, annotate=Count("lines", distinct=True)), "status": Col("status", CHOICE),
        "approval": Col("approval_status", CHOICE), "job_work": Col("is_job_work", BOOL),
    }

    def perform_create(self, serializer):
        company = self.get_company()
        # With order authorisation on (legacy S5018), a new order waits for someone who may authorise it.
        extra = {"approval_status": "P"} if company.order_authorisation else {}
        serializer.save(company=company, created_by=self.request.user, **extra)
        audit.record("CREATE", serializer.instance, request=self.request)

    @action(detail=True, methods=["post"])
    def authorise(self, request, pk=None):
        """Authorise an order waiting for it (legacy S5018 Customer Order Authorization: POMAST.A_YN / AUTH_USER)."""
        require_perm(request, "sales.authorise_customerorder")
        order = self.get_object()
        if order.approval_status != "P":
            raise ValidationError("This order is already authorised.")
        order.series.check_approver(request.user)
        order.approval_status, order.authorised_by, order.authorised_at = "A", request.user, timezone.now()
        order.save(update_fields=["approval_status", "authorised_by", "authorised_at", "updated_at"])
        audit.record("AUTHORISE", order, request=request, changes={"authorised": True, "screen": "Customer order authorisation"})
        return Response(self.get_serializer(order).data)

    def perform_destroy(self, instance):
        if any(line.invoiced_qty() for line in instance.lines.all()):
            raise ValidationError("This order has invoices against it. Close or cancel it instead.")
        super().perform_destroy(instance)

    @action(detail=True, methods=["post"])
    def close(self, request, pk=None):
        require_perm(request, "sales.change_customerorder")
        order = self.get_object()
        order.status = CustomerOrder.Status.CLOSED
        order.save(update_fields=["status"])
        audit.record("UPDATE", order, request=request, changes={"status": "closed"})
        return Response(self.get_serializer(order).data)

    @action(detail=True, methods=["post"])
    def amend(self, request, pk=None):
        """Amend the order in place (legacy REV_NO / REV_DT): keep how it was, apply the changes, bump the revision.

        Body: revision_date, reason, and any order fields to change (lines as on an ordinary save)."""
        require_perm(request, "sales.change_customerorder")
        order = self.get_object()
        rev_date = parse_date(str(request.data.get("revision_date") or "")) or timezone.localdate()
        payload = {k: v for k, v in request.data.items() if k not in ("revision_date", "reason")}
        # CMC: the amended order is effective from the amendment date unless another date is typed.
        payload.setdefault("valid_from", rev_date.isoformat())
        with transaction.atomic():
            order = CustomerOrder.objects.select_for_update().get(pk=order.pk)
            revision = services.start_amendment(order, revision_date=rev_date, reason=request.data.get("reason", ""),
                                                user=request.user)
            serializer = self.get_serializer(order, data=payload, partial=True)
            serializer.is_valid(raise_exception=True)
            serializer.save()
            services.apply_amendment(revision, request=request)
        order.refresh_from_db()
        return Response(self.get_serializer(order).data)

    def _order_line(self, request):
        order = self.get_object()
        try:
            return order.lines.select_related("order", "item").get(pk=int(request.data.get("line") or 0))
        except (ValueError, CustomerOrderLine.DoesNotExist):
            raise ValidationError("Pick a line of this order.")

    @action(detail=True, methods=["post"], url_path="close-line")
    def close_line(self, request, pk=None):
        """Short-close one line (legacy PORDER.E_YN); the order stays open for its other lines."""
        require_perm(request, "sales.change_customerorder")
        with transaction.atomic():
            line = self._order_line(request)
            services.close_order_line(line, reason=request.data.get("reason", ""), user=request.user, request=request)
        return Response(self.get_serializer(self.get_object()).data)

    @action(detail=True, methods=["post"], url_path="reopen-line")
    def reopen_line(self, request, pk=None):
        require_perm(request, "sales.change_customerorder")
        with transaction.atomic():
            line = self._order_line(request)
            services.reopen_order_line(line, user=request.user, request=request)
        return Response(self.get_serializer(self.get_object()).data)

    @action(detail=False, url_path="pending-lines")
    def pending_lines(self, request):
        """Open order lines with a balance to invoice, plus open-ended lines (qty 0, no limit).

        Used by 'fill from order' on the invoice screen and by the gate entry.
        """
        # One unit only: picks order lines into an invoice or gate entry of the working unit.
        party = request.query_params.get("party")
        # The gate entry (?all=1) lists every line of an open order, invoiced out or not, as the legacy job-work
        # gate screen does: parts keep coming against an order until it is closed.
        every = request.query_params.get("all") == "1"
        lines = CustomerOrderLine.objects.filter(
            order__company=self.get_company(), order__status=CustomerOrder.Status.OPEN, closed=False
        ).select_related("order", "item")
        when = parse_date(request.query_params.get("date") or "") or timezone.localdate()
        if party:
            lines = lines.filter(order__party_id=party)
        rows = []
        for line in lines.order_by("order__date", "line_no"):
            open_ended = line.is_open_ended
            balance = Decimal(0) if open_ended else line.qty - line.invoiced_qty()
            if open_ended or balance > 0 or every:
                rows.append({
                    "order_line": line.pk, "order": line.order_id, "order_number": line.order.number,
                    "order_date": line.order.date, "customer_po_no": line.order.customer_po_no,
                    "customer_po_date": line.order.customer_po_date,
                    "item": line.item_id, "item_code": line.item.code, "item_name": line.item.name,
                    "ordered_qty": str(line.qty), "balance_qty": str(balance), "rate": str(line.rate),
                    "discount_pct": str(line.discount_pct), "delivery_date": line.delivery_date,
                    "open_ended": open_ended, "pack_qty": str(line.pack_qty or line.item.pack_qty),
                    "valid_upto": line.order.valid_upto, "expired": line.order.expired_on(when),
                })
        return Response(rows)


class TransportInput(serializers.ModelSerializer):
    driver_mobile = serializers.CharField(required=False, allow_blank=True, max_length=20)

    class Meta:
        model = SalesInvoice
        fields = [*services.TRANSPORT_FIELDS, "dispatch_plant", "ship_to"]
        extra_kwargs = {f: {"required": False} for f in [*services.TRANSPORT_FIELDS, "dispatch_plant", "ship_to"]}

    def validate_distance_km(self, value):
        if value > 4000:
            raise serializers.ValidationError("Distance must be between 0 and 4000 km.")
        return value

    def validate_transporter_gstin(self, value):
        return (value or "").strip().upper()

    def validate_vehicle_no(self, value):
        return "".join(ch for ch in (value or "").upper() if ch.isalnum())

    def validate_lr_no(self, value):
        return (value or "").strip()

    def validate_manual_ewb_no(self, value):
        value = "".join((value or "").split())
        if value and (len(value) != 12 or not value.isdigit()):
            raise serializers.ValidationError("An e-way bill no. is 12 digits.")
        return value

    def validate_driver_mobile(self, value):
        digits = "".join(ch for ch in (value or "") if ch.isdigit())
        return digits[-10:] if len(digits) > 10 and digits.startswith("91") else digits


class SalesInvoiceViewSet(LastDocThroughMixin, DraftOnlyMixin, CompanyScopedViewSet):
    queryset = SalesInvoice.objects.select_related(
        "party", "series", "location", "place_of_supply", "order", "einvoice"
    ).prefetch_related("lines__item", "eway_bills")
    serializer_class = SalesInvoiceSerializer
    filterset_class = InvoiceFilter

    def get_queryset(self):
        # Each row says how far it has got (stage dots on the list) without a query per row.
        return services.with_stage(super().get_queryset(), notes=False)
    search_fields = ["number", "bill_name", "bill_gstin", "customer_po_no", "vehicle_no"]
    ordering_fields = ["date", "number", "grand_total"]
    grid_columns = {
        **DOCUMENT_GRID,
        "ewb": auto_col(SalesInvoice, "eway_bills__ewb_no"),
    }

    @action(detail=True, methods=["post"], url_path="post")
    def post_invoice(self, request, pk=None):
        require_perm(request, "sales.post_salesinvoice")
        invoice = services.post_invoice(self.get_object(), user=request.user, request=request)
        return Response(self.get_serializer(self.get_queryset().get(pk=invoice.pk)).data)

    @action(detail=True, methods=["post"], url_path="eway-bill")
    def eway_bill(self, request, pk=None):
        """Generate the e-way bill from the saved transport details."""
        require_perm(request, "gst.manage_ewaybill")
        services.make_eway_bill(self.get_object(), user=request.user, request=request)
        return Response(self.get_serializer(self.get_queryset().get(pk=pk)).data)

    @action(detail=True, methods=["post"])
    def einvoice(self, request, pk=None):
        """Ask for the IRN of a posted bill that has none yet (e.g. e-invoicing was switched on later)."""
        require_perm(request, "gst.retry_einvoice")
        services.start_einvoice(self.get_object(), user=request.user, request=request)
        return Response(self.get_serializer(self.get_queryset().get(pk=pk)).data)

    @action(detail=True, methods=["post"])
    def transport(self, request, pk=None):
        """Step 2 after posting: transport details, used by the e-way bill made with the IRN."""
        require_perm(request, "sales.change_salesinvoice")
        data = TransportInput(data=request.data)
        data.is_valid(raise_exception=True)
        invoice = services.update_transport(self.get_object(), data.validated_data, user=request.user, request=request)
        return Response(self.get_serializer(self.get_queryset().get(pk=invoice.pk)).data)

    @action(detail=True, methods=["post"])
    def reopen(self, request, pk=None):
        """Opens a posted bill without an IRN again as a draft, keeping its number, to correct it."""
        # It reverses the bill's books and may cancel its e-way bill on the portal: a change right, plus the
        # e-way bill right when one is live (a POST alone would only ask for the add right).
        require_perm(request, "sales.change_salesinvoice")
        if (self.get_object().eway_bills.filter(status="GENERATED").exists()):
            require_perm(request, "gst.manage_ewaybill")
        invoice = services.reopen_invoice(self.get_object(), user=request.user, request=request)
        return Response(self.get_serializer(self.get_queryset().get(pk=invoice.pk)).data)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        require_perm(request, "sales.cancel_salesinvoice")
        invoice = services.cancel_invoice(self.get_object(), reason=request.data.get("reason", ""), user=request.user, request=request)
        return Response(self.get_serializer(self.get_queryset().get(pk=invoice.pk)).data)

    @action(detail=True, url_path="pdf")
    def pdf(self, request, pk=None):
        invoice = self.get_object()
        return self._pdf_response(invoice, f"invoice-{invoice.number or invoice.pk}")

    @action(detail=True, methods=["post"])
    def email(self, request, pk=None):
        require_perm(request, "sales.change_salesinvoice")
        invoice = self.get_object()
        to = request.data.get("to") or invoice.party.email
        if invoice.status != DocStatus.POSTED:
            raise ValidationError("Only posted invoices can be emailed.")
        if not to:
            raise ValidationError({"to": "The party has no email address. Enter one."})
        send_invoice_email(invoice, [to], user=request.user)
        return Response({"sent_to": to, "emailed_at": invoice.emailed_at})

    @action(detail=False, methods=["post"])
    def calculate(self, request):
        """Preview GST and totals for an unsaved invoice."""
        return Response(preview_totals(self.get_company(), request.data))


class SalesNoteViewSet(LastDocThroughMixin, DraftOnlyMixin, CompanyScopedViewSet):
    queryset = SalesNote.objects.select_related(
        "party", "series", "place_of_supply", "against_invoice", "einvoice"
    ).prefetch_related("lines__item")
    serializer_class = SalesNoteSerializer
    filterset_class = NoteFilter

    def get_queryset(self):
        # Each row says how far it has got (stage dots on the list) without a query per row.
        return services.with_stage(super().get_queryset(), notes=True)
    search_fields = ["number", "bill_name", "bill_gstin", "customer_ref_no"]
    grid_columns = {**DOCUMENT_GRID, "type": Col("note_type", CHOICE)}

    @action(detail=True, methods=["post"], url_path="post")
    def post_note(self, request, pk=None):
        require_perm(request, "sales.post_salesnote")
        note = services.post_note(self.get_object(), user=request.user, request=request)
        return Response(self.get_serializer(self.get_queryset().get(pk=note.pk)).data)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        require_perm(request, "sales.cancel_salesnote")
        note = services.cancel_note(self.get_object(), reason=request.data.get("reason", ""), user=request.user, request=request)
        return Response(self.get_serializer(self.get_queryset().get(pk=note.pk)).data)

    @action(detail=True, url_path="pdf")
    def pdf(self, request, pk=None):
        note = self.get_object()
        return self._pdf_response(note, f"{note.note_type.lower()}-{note.number or note.pk}")


def send_invoice_email(invoice, recipients, user=None):
    company = invoice.company
    message = EmailMessage(
        subject=f"Invoice {invoice.number} from {company.name}",
        body=(
            f"Dear {invoice.party.contact_person or 'Sir/Madam'},\n\n"
            f"Please find attached invoice {invoice.number} dated {invoice.date:%d-%m-%Y} "
            f"for Rs. {invoice.grand_total:,.2f}.\n\nRegards,\n{company.name}"
        ),
        to=recipients,
    )
    message.attach(f"Invoice-{invoice.number.replace('/', '-')}.pdf", pdf.render(invoice, ["ORIGINAL FOR RECIPIENT"]), "application/pdf")
    message.send()
    invoice.emailed_at = timezone.now()
    invoice.save(update_fields=["emailed_at"])
    audit.record("EMAIL", invoice, user=user, changes={"to": recipients})


class PreviewLine(serializers.Serializer):
    item = serializers.IntegerField()
    qty = serializers.DecimalField(max_digits=14, decimal_places=3)
    rate = serializers.DecimalField(max_digits=14, decimal_places=4)
    discount_pct = serializers.DecimalField(max_digits=5, decimal_places=2, default=Decimal(0))


class PreviewInput(serializers.Serializer):
    date = serializers.DateField()
    party = serializers.IntegerField()
    ship_to = serializers.IntegerField(required=False, allow_null=True)
    place_of_supply = serializers.IntegerField(required=False, allow_null=True)
    invoice_type = serializers.CharField(required=False, allow_blank=True)
    job_work = serializers.BooleanField(required=False, default=False)
    location = serializers.IntegerField(required=False, allow_null=True)
    freight_amount = serializers.DecimalField(max_digits=14, decimal_places=2, default=Decimal(0))
    tcs_rate = serializers.DecimalField(max_digits=5, decimal_places=3, default=Decimal(0))
    lines = PreviewLine(many=True)


def preview_totals(company, data):
    data_in = PreviewInput(data=data)
    data_in.is_valid(raise_exception=True)
    d = data_in.validated_data
    party = Party.objects.select_related("state").get(company=company, pk=d["party"])
    invoice_type = d.get("invoice_type") or services.default_invoice_type(party)
    if d.get("place_of_supply"):
        pos = State.objects.get(pk=d["place_of_supply"])
    else:
        ship_to = PartyAddress.objects.get(company=company, pk=d["ship_to"]) if d.get("ship_to") else None
        pos = services.auto_place_of_supply(party, ship_to, invoice_type, d.get("job_work", False))
    items = {i.pk: i for i in Item.objects.filter(company=company, pk__in=[l["item"] for l in d["lines"]]).select_related("hsn", "uom")}
    inputs, info = [], []
    for line in d["lines"]:
        item = items.get(line["item"])
        if item is None:
            raise ValidationError({"lines": "Unknown item."})
        rate = item.hsn.rate_on(d["date"])
        inputs.append(tax.LineIn(line["qty"], line["rate"], rate.gst_rate, line["discount_pct"], rate.cess_rate))
        info.append({"hsn_code": item.hsn.code, "uqc": item.uom.gst_uqc, "gst_rate": str(rate.gst_rate), "cess_rate": str(rate.cess_rate)})
    from apps.core.seller import seller_for
    from apps.masters.models import Location

    location = Location.objects.select_related("plant__state").filter(company=company, pk=d.get("location")).first() if d.get("location") else None
    kind = tax.supply_kind(seller_for(company, location).state.code, pos.code, invoice_type)
    t = tax.compute_document(inputs, kind, freight=d["freight_amount"], tcs_rate=d["tcs_rate"], round_off=company.round_off_invoice,
                              tax_rounding=tax.BILL_TAX_ROUNDING)
    return {
        "invoice_type": invoice_type,
        "place_of_supply": pos.pk,
        "supply_kind": kind,
        "lines": [
            {**meta, **{k: str(getattr(out, k)) for k in out.__dataclass_fields__}} for meta, out in zip(info, t.lines)
        ],
        **{k: str(getattr(t, k)) for k in t.__dataclass_fields__ if k != "lines"},
    }


@api_view(["GET"])
def sales_register(request):
    """Posted invoices and notes for a period, with tax break-up (legacy sales register)."""
    require_perm(request, "sales.view_salesinvoice")
    companies = get_companies(request)
    codes = {c.pk: c.code for c in companies} if len(companies) > 1 else None
    start = parse_date(request.query_params.get("from", "")) or timezone.localdate().replace(day=1)
    end = parse_date(request.query_params.get("to", "")) or timezone.localdate()
    rows = []
    fields = ["taxable_value", "cgst_amount", "sgst_amount", "igst_amount", "cess_amount", "grand_total"]
    for model, label, sign in ((SalesInvoice, "Invoice", 1), (SalesNote, None, None)):
        qs = model.objects.filter(company__in=companies, date__range=(start, end), status=DocStatus.POSTED).order_by("date", "number")
        for doc in qs:
            s = sign if sign is not None else (-1 if doc.note_type == "CN" else 1)
            rows.append({
                **({"_unit": doc.company_id, "_unit_code": codes[doc.company_id]} if codes else {}),
                "id": doc.pk, "kind": "invoice" if model is SalesInvoice else "note",
                "type": label or doc.get_note_type_display(), "number": doc.number, "date": doc.date,
                "party": doc.bill_name, "gstin": doc.bill_gstin, "invoice_type": doc.invoice_type,
                **{f: str(getattr(doc, f) * s) for f in fields},
            })
    totals = {f: str(sum(Decimal(r[f]) for r in rows)) for f in fields}
    return Response({"from": start, "to": end, "rows": rows, "totals": totals})


@api_view(["GET"])
def dashboard(request):
    """Headline numbers for the home screen (added up over every ticked unit)."""
    companies = get_companies(request)
    if not request.user.has_perm("sales.view_salesinvoice"):
        # Gate, stores and shop-floor users see the home screen without the money figures.
        return Response({"restricted": True, **{k: "0" for k in ("sales_today", "sales_month", "receivable", "overdue")},
                         **{k: 0 for k in ("invoices_month", "drafts", "einvoice_pending", "einvoice_failed", "open_orders")}})
    today = timezone.localdate()
    month_start = today.replace(day=1)
    posted = SalesInvoice.objects.filter(company__in=companies, status=DocStatus.POSTED)
    from apps.accounts.models import OpenItem
    from apps.gst.models import EInvoice

    receivables = OpenItem.objects.filter(company__in=companies, side=OpenItem.Side.RECEIVABLE, is_cancelled=False)
    open_items = receivables.aggregate(a=Sum("amount"), s=Sum("settled"))
    overdue = receivables.filter(due_date__lt=today)
    return Response({
        "sales_today": str(posted.filter(date=today).aggregate(t=Sum("grand_total"))["t"] or 0),
        "sales_month": str(posted.filter(date__gte=month_start).aggregate(t=Sum("grand_total"))["t"] or 0),
        "invoices_month": posted.filter(date__gte=month_start).count(),
        "drafts": SalesInvoice.objects.filter(company__in=companies, status=DocStatus.DRAFT).count(),
        "receivable": str((open_items["a"] or 0) - (open_items["s"] or 0)),
        "overdue": str(sum((i.outstanding for i in overdue), Decimal(0))),
        "einvoice_pending": EInvoice.objects.filter(company__in=companies, status=EInvoice.Status.PENDING).count(),
        "einvoice_failed": EInvoice.objects.filter(company__in=companies, status=EInvoice.Status.FAILED).count(),
        "open_orders": CustomerOrder.objects.filter(company__in=companies, status=CustomerOrder.Status.OPEN).count(),
    })
