from decimal import Decimal

import django_filters
from django.core.exceptions import ValidationError
from django.http import HttpResponse
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework import serializers
from rest_framework.decorators import action, api_view
from rest_framework.parsers import MultiPartParser
from rest_framework.response import Response

from apps.core import audit
from apps.core.base import CompanyScopedViewSet
from apps.core.context import get_company
from apps.core.permissions import require_perm
from apps.masters.models import Item, Party

from . import pdf, services
from .models import BillStatus, MaterialReceipt, PurchaseBill, PurchaseOrder
from .serializers import MaterialReceiptSerializer, PurchaseBillSerializer, PurchaseOrderSerializer

MAX_UPLOAD = 5 * 1024 * 1024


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
        fields = ["status", "party", "series"]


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
        return Response(services.pending_po_lines(self.get_company(), party=request.query_params.get("party") or None))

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
    return Response(services.pending_mrn_lines(get_company(request), party=request.query_params.get("party") or None))


class CalcLine(serializers.Serializer):
    item = serializers.IntegerField()
    qty = serializers.DecimalField(max_digits=14, decimal_places=3)
    rate = serializers.DecimalField(max_digits=14, decimal_places=4, default=Decimal(0))
    discount_pct = serializers.DecimalField(max_digits=5, decimal_places=2, default=Decimal(0))
    line_type = serializers.CharField(required=False, allow_blank=True, default="G")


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
    kind, info, totals = services.compute(company, party, d["date"], lines, charges=charges)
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
