from decimal import Decimal

import django_filters
from django.core.exceptions import ValidationError
from django.db.models import DecimalField, ExpressionWrapper, F, Sum
from django.http import HttpResponse
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework import mixins, serializers, viewsets
from rest_framework.decorators import action, api_view
from rest_framework.parsers import MultiPartParser
from rest_framework.response import Response

from apps.core import audit
from apps.core.base import CompanyScopedViewSet, with_units
from apps.core.context import get_companies, get_company
from apps.core.grid import BOOL, CHOICE, DATE, NUMBER, Col
from apps.core.permissions import require_perm
from apps.masters.models import Item, Party

from . import buying, pdf, services
from .models import BillStatus, IncomingInspection, Indent, MaterialReceipt, MaterialReceiptLine, PurchaseBill, PurchaseOrder, PurchaseReturn
from .serializers import (
    IncomingInspectionSerializer,
    IndentSerializer,
    InspectInput,
    MaterialReceiptSerializer,
    OrderFromIndentSerializer,
    PurchaseBillSerializer,
    PurchaseOrderSerializer,
    PurchaseReturnSerializer,
)

MAX_UPLOAD = 5 * 1024 * 1024

# The GST column of the order and bill lists: CGST + SGST + IGST + cess, so it can be filtered and sorted.
_GST = ExpressionWrapper(F("cgst_amount") + F("sgst_amount") + F("igst_amount") + F("cess_amount"),
                         output_field=DecimalField(max_digits=16, decimal_places=2))


class DateFilter(django_filters.FilterSet):
    date_from = django_filters.DateFilter(field_name="date", lookup_expr="gte")
    date_to = django_filters.DateFilter(field_name="date", lookup_expr="lte")


class OrderFilter(DateFilter):
    class Meta:
        model = PurchaseOrder
        fields = ["status", "party", "po_type", "series"]


class ReceiptFilter(DateFilter):
    class Meta:
        model = MaterialReceipt
        fields = ["status", "party", "gate_entry"]


class BillFilter(DateFilter):
    class Meta:
        model = PurchaseBill
        fields = ["status", "party", "series", "over_receipt_ok"]


class CreatedByMixin:
    def perform_create(self, serializer):
        serializer.save(company=self.get_company(), created_by=self.request.user)
        audit.record("CREATE", serializer.instance, request=self.request)

    def _fresh(self, obj):
        return Response(self.get_serializer(self.get_queryset().get(pk=obj.pk)).data)


class PurchaseOrderViewSet(CreatedByMixin, CompanyScopedViewSet):
    """Purchase / job / service orders (legacy S2029), approval (S2021) and amendment (S2008)."""

    queryset = PurchaseOrder.objects.select_related("party", "series", "authorised_by").prefetch_related(
        "lines__item__uom", "lines__receipt_lines__receipt"
    )
    serializer_class = PurchaseOrderSerializer
    filterset_class = OrderFilter
    search_fields = ["number", "party__name", "party__code", "quotation_ref"]
    ordering_fields = ["date", "number", "grand_total"]
    # The list screen's grid: each column's filter box and heading sort (apps/core/grid.py).
    grid_columns = {
        "number": Col("number"),
        "date": Col("date", DATE),
        "type": Col("po_type", CHOICE),
        "party": Col("party__name"),
        "revision": Col("revision_no", NUMBER),
        "taxable": Col("taxable_value", NUMBER),
        "gst": Col("grid_gst", NUMBER, annotate=_GST),
        "total": Col("grand_total", NUMBER),
        "status": Col("status", CHOICE),
    }

    def perform_destroy(self, instance):
        if instance.status != PurchaseOrder.Status.DRAFT or instance.revision_no:
            raise ValidationError("Only new orders awaiting approval can be deleted. Cancel or close the others.")
        super().perform_destroy(instance)

    @action(detail=True, methods=["post"])
    def authorise(self, request, pk=None):
        require_perm(request, "purchase.authorise_purchaseorder")
        return self._fresh(services.authorise_order(self.get_object(), user=request.user, request=request))

    @action(detail=True, methods=["post"])
    def amend(self, request, pk=None):
        require_perm(request, "purchase.change_purchaseorder")
        return self._fresh(services.amend_order(self.get_object(), user=request.user, request=request))

    @action(detail=True, methods=["post"])
    def close(self, request, pk=None):
        require_perm(request, "purchase.cancel_purchaseorder")
        return self._fresh(services.close_order(self.get_object(), reason=request.data.get("reason", ""), user=request.user, request=request))

    def _order_line(self, request):
        order = self.get_object()
        line = order.lines.filter(pk=request.data.get("line") or 0).first()
        if line is None:
            raise ValidationError({"line": "Choose a line of this order."})
        return line

    @action(detail=True, methods=["post"], url_path="close-line")
    def close_line(self, request, pk=None):
        """Close one line short (legacy PODATA.E_YN); the rest of the order stays open."""
        require_perm(request, "purchase.cancel_purchaseorder")
        return self._fresh(services.close_order_line(self._order_line(request), reason=request.data.get("reason", ""),
                                                     user=request.user, request=request))

    @action(detail=True, methods=["post"], url_path="reopen-line")
    def reopen_line(self, request, pk=None):
        require_perm(request, "purchase.cancel_purchaseorder")
        return self._fresh(services.reopen_order_line(self._order_line(request), user=request.user, request=request))

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        require_perm(request, "purchase.cancel_purchaseorder")
        return self._fresh(services.cancel_order(self.get_object(), reason=request.data.get("reason", ""), user=request.user, request=request))

    @action(detail=True, url_path="pdf")
    def pdf(self, request, pk=None):
        order = self.get_object()
        response = HttpResponse(pdf.render_order(order), content_type="application/pdf")
        response["Content-Disposition"] = f'inline; filename="PO-{order.number.replace("/", "-")}.pdf"'
        return response

    @action(detail=False, url_path="pending-lines")
    def pending_lines(self, request):
        # One unit only: picks order lines into a material receipt of the working unit.
        try:
            on = parse_date(request.query_params.get("on") or "")
        except ValueError:  # well formed but not a real day (2026-02-31)
            raise ValidationError({"on": "Not a valid date."})
        return Response(services.pending_po_lines(self.get_company(), party=request.query_params.get("party") or None, on=on))

    @action(detail=False, methods=["post"], url_path="import", parser_classes=[MultiPartParser])
    def import_sheet(self, request):
        """Upload the legacy PURCHASE_DATA sheet (lines for one order) or PURCHASE_DATA_MULTI (several orders).

        mode=lines returns the parsed lines for the order on screen; mode=orders creates draft orders.
        """
        company = self.get_company()
        upload = request.FILES.get("file")
        if upload is None:
            raise ValidationError({"file": "Choose a file."})
        if upload.size > MAX_UPLOAD:
            raise ValidationError({"file": "The file is larger than 5 MB."})
        rows, errors = services.read_order_sheet(company, upload)
        mode = request.data.get("mode", "lines")
        if errors:
            return Response({"errors": errors}, status=400)
        if mode == "orders":
            require_perm(request, "purchase.add_purchaseorder")
            when = parse_date(request.data.get("date", "")) or timezone.localdate()
            orders, errors = services.create_orders_from_sheet(company, rows, when=when, user=request.user, request=request)
            if errors:
                return Response({"errors": errors}, status=400)
            return Response({"orders": [{"id": o.pk, "number": o.number, "party_name": o.party.name,
                                         "lines": o.lines.count(), "grand_total": str(o.grand_total)} for o in orders]})
        return Response({"lines": [
            {"item": r["item"].pk, "item_code": r["item"].code, "item_name": r["item"].name, "uom": r["item"].uom.code,
             **{k: (str(r[k]) if isinstance(r[k], Decimal) else r[k]) for k in
                ("line_type", "qty", "conv_qty", "rate", "discount_pct", "delivery_days", "eta", "ship_date")}}
            for r in rows
        ]})


class MaterialReceiptViewSet(CreatedByMixin, CompanyScopedViewSet):
    """Material receipt against purchase orders (legacy S3003) and its authorisation."""

    queryset = MaterialReceipt.objects.select_related("party", "series", "gate_entry", "authorised_by").prefetch_related(
        "lines__item__uom", "lines__location", "lines__po_line__order", "lines__bill_lines__bill"
    )
    serializer_class = MaterialReceiptSerializer
    filterset_class = ReceiptFilter
    search_fields = ["number", "party__name", "party__code", "challan_no", "bill_no", "gate_entry__number"]
    # The list screen's grid; "value" is the accepted quantity at the order rate, as the serializer's total_value.
    grid_columns = {
        "number": Col("number"),
        "date": Col("date", DATE),
        "party": Col("party__name"),
        "gate_entry": Col("gate_entry__number"),
        "challan": Col("challan_no"),
        "bill": Col("bill_no"),
        "value": Col("grid_value", NUMBER, annotate=Sum(ExpressionWrapper(
            (F("lines__received_qty") - F("lines__rejected_qty")) * F("lines__rate"),
            output_field=DecimalField(max_digits=20, decimal_places=4)))),
        "status": Col("status", CHOICE),
    }

    def perform_destroy(self, instance):
        if instance.status != MaterialReceipt.Status.DRAFT:
            raise ValidationError("Only receipts awaiting authorisation can be deleted. Cancel authorised receipts.")
        super().perform_destroy(instance)

    @action(detail=True, methods=["post"])
    def authorise(self, request, pk=None):
        require_perm(request, "purchase.authorise_materialreceipt")
        return self._fresh(services.authorise_receipt(self.get_object(), user=request.user, request=request))

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        require_perm(request, "purchase.cancel_materialreceipt")
        return self._fresh(services.cancel_receipt(self.get_object(), reason=request.data.get("reason", ""), user=request.user, request=request))


class PurchaseBillViewSet(CreatedByMixin, CompanyScopedViewSet):
    """Purchase bill entry (legacy S7048), passed against authorised material receipts."""

    queryset = PurchaseBill.objects.select_related("party__state", "series", "company__state", "voucher").prefetch_related(
        "lines__item", "lines__mrn_line__receipt", "lines__mrn_line__po_line__order"
    )
    serializer_class = PurchaseBillSerializer
    filterset_class = BillFilter
    search_fields = ["number", "bill_no", "party__name", "party__code"]
    ordering_fields = ["date", "number", "grand_total"]
    # The list screen's grid: each column's filter box and heading sort (apps/core/grid.py).
    grid_columns = {
        "number": Col("number"),
        "date": Col("date", DATE),
        "party": Col("party__name"),
        "bill": Col("bill_no"),
        "taxable": Col("taxable_value", NUMBER),
        "gst": Col("grid_gst", NUMBER, annotate=_GST),
        "total": Col("grand_total", NUMBER),
        "net": Col("net_payable", NUMBER),
        "status": Col("status", CHOICE),
        "over_receipt": Col("over_receipt_ok", BOOL),
    }

    def perform_destroy(self, instance):
        if instance.status != BillStatus.DRAFT:
            raise ValidationError("Only drafts can be deleted. Cancel posted bills instead.")
        super().perform_destroy(instance)

    @action(detail=True, methods=["post"])
    def post(self, request, pk=None):
        require_perm(request, "purchase.post_purchasebill")
        return self._fresh(services.post_bill(self.get_object(), user=request.user, request=request))

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        require_perm(request, "purchase.cancel_purchasebill")
        return self._fresh(services.cancel_bill(self.get_object(), reason=request.data.get("reason", ""), user=request.user, request=request))

    @action(detail=True, url_path="pdf")
    def pdf(self, request, pk=None):
        bill = self.get_object()
        response = HttpResponse(pdf.render_bill(bill), content_type="application/pdf")
        response["Content-Disposition"] = f'inline; filename="purchase-bill-{bill.number or bill.pk}.pdf"'
        return response


@api_view(["GET"])
def pending_mrn(request):
    """Authorised receipts not yet billed (legacy S7051 Pending MRN for Bill Pass)."""
    require_perm(request, "purchase.view_materialreceipt")
    return Response(services.pending_mrn_lines(get_companies(request), party=request.query_params.get("party") or None))


class CalcLine(serializers.Serializer):
    item = serializers.IntegerField()
    qty = serializers.DecimalField(max_digits=14, decimal_places=3)
    rate = serializers.DecimalField(max_digits=14, decimal_places=4, default=Decimal(0))
    discount_pct = serializers.DecimalField(max_digits=5, decimal_places=2, default=Decimal(0))
    line_type = serializers.CharField(required=False, allow_blank=True, default="G")
    gst_rate = serializers.DecimalField(max_digits=5, decimal_places=2, required=False, allow_null=True, default=None)


class CalcInput(serializers.Serializer):
    date = serializers.DateField()
    party = serializers.IntegerField()
    lines = CalcLine(many=True)
    packing_forwarding = serializers.DecimalField(max_digits=14, decimal_places=2, default=Decimal(0))
    freight = serializers.DecimalField(max_digits=14, decimal_places=2, default=Decimal(0))
    insurance = serializers.DecimalField(max_digits=14, decimal_places=2, default=Decimal(0))
    other_add = serializers.DecimalField(max_digits=14, decimal_places=2, default=Decimal(0))
    other_less = serializers.DecimalField(max_digits=14, decimal_places=2, default=Decimal(0))
    tcs_amount = serializers.DecimalField(max_digits=14, decimal_places=2, default=Decimal(0))
    round_off = serializers.DecimalField(max_digits=6, decimal_places=2, default=Decimal(0))
    tds_rate = serializers.DecimalField(max_digits=5, decimal_places=3, default=Decimal(0))
    tds_basic = serializers.DecimalField(max_digits=16, decimal_places=2, default=Decimal(0))
    non_gst = serializers.BooleanField(default=False)


@api_view(["POST"])
def calculate(request):
    """Preview GST and totals for an unsaved order or bill."""
    company = get_company(request)
    data = CalcInput(data=request.data)
    data.is_valid(raise_exception=True)
    d = data.validated_data
    party = Party.objects.select_related("state").filter(company=company, pk=d["party"]).first()
    if party is None:
        raise ValidationError({"party": "Unknown party."})
    items = {i.pk: i for i in Item.objects.filter(company=company, pk__in=[l["item"] for l in d["lines"]]).select_related("hsn", "uom")}
    lines = []
    for line in d["lines"]:
        if line["item"] not in items:
            raise ValidationError({"lines": "Unknown item."})
        lines.append({**line, "item": items[line["item"]]})
    charges = d["packing_forwarding"] + d["freight"] + d["insurance"]
    kind, info, totals = services.compute(company, party, d["date"], lines, charges=charges, non_gst=d["non_gst"])
    extra = services.bill_totals(d, totals)
    return Response({
        "supply_kind": kind,
        "lines": [{**{k: str(v) for k, v in meta.items()}, **{k: str(getattr(out, k)) for k in out.__dataclass_fields__}}
                  for meta, out in zip(info, totals.lines)],
        "taxable_value": str(totals.taxable_value), "cgst_amount": str(totals.cgst_amount),
        "sgst_amount": str(totals.sgst_amount), "igst_amount": str(totals.igst_amount),
        "cess_amount": str(totals.cess_amount), "order_total": str(totals.grand_total),
        **{k: str(v) for k, v in extra.items()},
    })


# ---------------------------------------------------------------- indent, incoming inspection, purchase return


class IndentFilter(DateFilter):
    class Meta:
        model = Indent
        fields = ["status", "priority", "department", "purpose"]


class IndentViewSet(CreatedByMixin, CompanyScopedViewSet):
    """Indent (purchase requisition): a department asks for material; purchase orders are made from approved indents."""

    queryset = Indent.objects.select_related("series", "approved_by", "created_by", "department", "location").prefetch_related("lines__item__uom")
    serializer_class = IndentSerializer
    filterset_class = IndentFilter
    search_fields = ["number", "department__name", "department__code", "requested_by_name", "lines__item__code", "lines__item__name"]
    grid_fields = {
        "number": "number", "date": "date", "purpose": "purpose", "department": "department__name", "asked_by": "requested_by_name",
        "items": "lines__item__code", "needed_by": "required_by", "priority": "priority", "status": "status",
    }

    def get_queryset(self):
        return super().get_queryset().distinct()

    def perform_destroy(self, instance):
        if instance.status != Indent.Status.DRAFT:
            raise ValidationError("Only indents awaiting approval can be deleted. Cancel or close the others.")
        super().perform_destroy(instance)

    @action(detail=True, methods=["post"])
    def approve(self, request, pk=None):
        require_perm(request, "purchase.approve_indent")
        return self._fresh(buying.approve_indent(self.get_object(), user=request.user, request=request))

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        require_perm(request, "purchase.cancel_indent")
        return self._fresh(buying.cancel_indent(self.get_object(), reason=request.data.get("reason", ""), user=request.user, request=request))

    @action(detail=True, methods=["post"])
    def close(self, request, pk=None):
        require_perm(request, "purchase.cancel_indent")
        return self._fresh(buying.cancel_indent(self.get_object(), reason=request.data.get("reason", ""), close=True,
                                                user=request.user, request=request))

    @action(detail=False, url_path="pending-lines")
    def pending_lines(self, request):
        p = request.query_params
        item = p.get("item")
        return Response(buying.pending_indent_lines(get_companies(request), item=int(item) if str(item or "").isdigit() else None,
                                                    department=p.get("department") or None))

    @action(detail=False, methods=["post"], url_path="make-order")
    def make_order(self, request):
        """Turn picked indent lines into a draft purchase order for one supplier."""
        require_perm(request, "purchase.add_purchaseorder")
        data = OrderFromIndentSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        company = self.get_company()
        from apps.core.models import NumberSeries

        party = Party.objects.filter(company=company, pk=data.validated_data["party"]).first()
        series = NumberSeries.objects.filter(company=company, pk=data.validated_data["series"]).first()
        if party is None or series is None:
            raise ValidationError("Unknown supplier or series.")
        if not party.is_active:
            raise ValidationError({"party": f"{party.name} is inactive."})
        order = buying.order_from_indent(company, party=party, series=series, date=data.validated_data["date"],
                                         lines=data.validated_data["lines"], user=request.user)
        return Response(PurchaseOrderSerializer(order, context=self.get_serializer_context()).data, status=201)


class IncomingInspectionViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """Incoming inspection of purchased material held in the QC store."""

    queryset = IncomingInspection.objects.select_related("mrn_line__receipt__party", "mrn_line__item", "reject_reason", "inspected_by")
    serializer_class = IncomingInspectionSerializer
    filterset_fields = ["status", "mrn_line", "mrn_line__receipt"]
    search_fields = ["mrn_line__receipt__number", "mrn_line__item__code", "mrn_line__receipt__party__name", "report_no"]
    grid_fields = {
        "date": "date", "receipt": "mrn_line__receipt__number", "party": "mrn_line__receipt__party__name",
        "item": "mrn_line__item__code", "accepted": "accepted_qty", "rejected": "rejected_qty",
        "reason": "reject_reason__name", "report": "report_no", "by": "inspected_by__username", "status": "status",
    }

    def get_queryset(self):
        # Reading may cover every ticked unit; inspecting and cancelling work in the one unit.
        if self.request.method in ("GET", "HEAD", "OPTIONS"):
            return super().get_queryset().filter(company__in=get_companies(self.request))
        return super().get_queryset().filter(company=get_company(self.request))

    def list(self, request, *args, **kwargs):
        return with_units(super().list(request, *args, **kwargs), request, IncomingInspection)

    def retrieve(self, request, *args, **kwargs):
        return with_units(super().retrieve(request, *args, **kwargs), request, IncomingInspection)

    @action(detail=False)
    def pending(self, request):
        party = request.query_params.get("party")
        return Response(buying.pending_incoming(get_companies(request), party=int(party) if str(party or "").isdigit() else None))

    @action(detail=False, methods=["post"])
    def inspect(self, request):
        require_perm(request, "purchase.add_incominginspection")
        company = get_company(request)
        data = InspectInput(data=request.data)
        data.is_valid(raise_exception=True)
        d = data.validated_data
        line = MaterialReceiptLine.objects.filter(pk=d["mrn_line"], receipt__company=company).first()
        if line is None:
            raise ValidationError({"mrn_line": "Unknown receipt line."})
        reason = None
        if d.get("reject_reason"):
            from apps.production.models import Reason

            reason = Reason.objects.filter(company=company, pk=d["reject_reason"], kind=Reason.Kind.REJECTION).first()
            if reason is None:
                raise ValidationError({"reject_reason": "Unknown rejection reason."})
        insp = buying.inspect(company, mrn_line=line, date=d["date"], accepted=d["accepted_qty"], rejected=d["rejected_qty"],
                              reject_reason=reason, report_no=d["report_no"], remarks=d["remarks"], user=request.user, request=request)
        return Response(self.get_serializer(insp).data, status=201)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        require_perm(request, "purchase.cancel_incominginspection")
        insp = buying.cancel_inspection(self.get_object(), user=request.user, request=request)
        return Response(self.get_serializer(insp).data)


class ReturnFilter(DateFilter):
    class Meta:
        model = PurchaseReturn
        fields = ["status", "party", "bill"]


class PurchaseReturnViewSet(CreatedByMixin, CompanyScopedViewSet):
    """Purchase return to the supplier; a debit note when made against a passed bill."""

    queryset = PurchaseReturn.objects.select_related("party", "series", "bill", "voucher").prefetch_related(
        "lines__item__uom", "lines__location", "lines__mrn_line__receipt")
    serializer_class = PurchaseReturnSerializer
    filterset_class = ReturnFilter
    search_fields = ["number", "party__name", "party__code", "bill__bill_no", "reason"]
    grid_fields = {
        "number": "number", "date": "date", "party": "party__name", "bill": "bill__bill_no", "reason": "reason",
        "value": "grand_total", "status": "status",
    }

    def perform_destroy(self, instance):
        if instance.status != BillStatus.DRAFT:
            raise ValidationError("Only drafts can be deleted. Cancel a posted return instead.")
        super().perform_destroy(instance)

    @action(detail=True, methods=["post"])
    def post(self, request, pk=None):
        require_perm(request, "purchase.post_purchasereturn")
        return self._fresh(buying.post_return(self.get_object(), user=request.user, request=request))

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        require_perm(request, "purchase.cancel_purchasereturn")
        return self._fresh(buying.cancel_return(self.get_object(), reason=request.data.get("reason", ""), user=request.user, request=request))

    @action(detail=True, url_path="pdf")
    def pdf(self, request, pk=None):
        ret = self.get_object()
        response = HttpResponse(pdf.render_return(ret), content_type="application/pdf")
        response["Content-Disposition"] = f'inline; filename="purchase-return-{(ret.number or str(ret.pk)).replace("/", "-")}.pdf"'
        return response

    @action(detail=False, url_path="returnable")
    def returnable(self, request):
        """Receipt lines of a supplier that can still be returned, with what is billed."""
        # One unit only: picks receipt lines into a purchase return of the working unit.
        company = self.get_company()
        party = request.query_params.get("party")
        if not str(party or "").isdigit():
            raise ValidationError({"party": "Choose the supplier."})
        lines = (MaterialReceiptLine.objects.filter(receipt__company=company, receipt__party_id=party, receipt__status="A")
                 .select_related("receipt", "item__uom", "location").order_by("-receipt__date", "-id")[:200])
        rows = []
        for l in lines:
            room = l.accepted_qty - l.returned_qty()
            if room <= 0:
                continue
            rows.append({"mrn_line": l.pk, "receipt_number": l.receipt.number, "receipt_date": l.receipt.date, "item": l.item_id,
                         "item_code": l.item.code, "item_name": l.item.name, "uom": l.item.uom.code, "rate": str(l.rate),
                         "location": l.location_id, "location_code": l.location.code, "returnable_qty": str(room),
                         "billed_qty": str(l.billed_qty())})
        return Response(rows)
