from django.utils import timezone
from rest_framework import mixins, serializers, viewsets
from rest_framework.decorators import action, api_view
from rest_framework.response import Response

from apps.core.context import get_company
from apps.core.permissions import require_perm

from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework.exceptions import ValidationError

from apps.core.base import CompanyScopedViewSet
from apps.masters.models import Party
from apps.sales.models import SalesInvoice

from . import ewaybill, gstr1, services
from .models import EInvoice, EwayBill
from .serializers import EInvoiceSerializer, EwayBillSerializer


MODES = [("1", "Road"), ("2", "Rail"), ("3", "Air"), ("4", "Ship")]


class EwbGenerateInput(serializers.Serializer):
    distance = serializers.IntegerField(min_value=0, max_value=4000)
    trans_mode = serializers.ChoiceField(choices=MODES, default="1")
    vehicle_no = serializers.CharField(required=False, allow_blank=True, max_length=20, default="")
    transporter_gstin = serializers.CharField(required=False, allow_blank=True, max_length=15, default="")
    transporter_name = serializers.CharField(required=False, allow_blank=True, max_length=100, default="")
    trans_doc_no = serializers.CharField(required=False, allow_blank=True, max_length=15, default="")
    trans_doc_date = serializers.DateField(required=False, allow_null=True, default=None)


class EwbCancelInput(serializers.Serializer):
    reason_code = serializers.ChoiceField(choices=list(services.EWB_CANCEL_REASONS.items()))
    remarks = serializers.CharField(required=False, allow_blank=True, max_length=50, default="")


class EwbVehicleInput(serializers.Serializer):
    vehicle_no = serializers.CharField(max_length=20)
    from_place = serializers.CharField(max_length=50)
    reason_code = serializers.ChoiceField(choices=list(services.VEHICLE_REASONS.items()), default="1")
    reason_remarks = serializers.CharField(required=False, allow_blank=True, max_length=50, default="")
    trans_mode = serializers.ChoiceField(choices=MODES, default="1")
    trans_doc_no = serializers.CharField(required=False, allow_blank=True, max_length=15, default="")
    trans_doc_date = serializers.DateField(required=False, allow_null=True, default=None)


class EInvoiceViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """E-invoice queue: what is pending, generated or failed."""

    queryset = EInvoice.objects.select_related("invoice", "note")
    serializer_class = EInvoiceSerializer
    filterset_fields = ["status"]
    search_fields = ["irn", "ewb_no", "invoice__number", "note__number", "invoice__bill_name"]

    def get_queryset(self):
        company = get_company(self.request)
        if self.request.query_params.get("ends_today") and self.action == "list":
            return services.ewb_ending_today(company)[0].select_related("invoice", "note")
        return super().get_queryset().filter(company=company)

    @action(detail=True, methods=["post"])
    def retry(self, request, pk=None):
        require_perm(request, "gst.retry_einvoice")
        einv = services.retry(self.get_object(), user=request.user)
        return Response(self.get_serializer(einv).data)

    def _ewb(self, request, input_cls, fn):
        require_perm(request, "gst.manage_ewaybill")
        data = input_cls(data=request.data)
        data.is_valid(raise_exception=True)
        einv = fn(self.get_object(), user=request.user, **data.validated_data)
        return Response(self.get_serializer(einv).data)

    @action(detail=True, methods=["post"], url_path="e-way-bill")
    def e_way_bill(self, request, pk=None):
        """Generate the e-way bill for an invoice that has an IRN."""
        return self._ewb(request, EwbGenerateInput, services.generate_ewb)

    @action(detail=True, methods=["post"], url_path="cancel-e-way-bill")
    def cancel_e_way_bill(self, request, pk=None):
        return self._ewb(request, EwbCancelInput, services.cancel_ewb)

    @action(detail=True, methods=["post"])
    def vehicle(self, request, pk=None):
        """Update Part B (vehicle) of the active e-way bill."""
        return self._ewb(request, EwbVehicleInput, services.update_vehicle)

    @action(detail=False, methods=["post"], url_path="process-now")
    def process_now(self, request):
        """Run the generation step immediately instead of waiting for the worker."""
        require_perm(request, "gst.retry_einvoice")
        return Response({"processed": services.process_due(company=get_company(request))})


class EwayBillViewSet(CompanyScopedViewSet):
    """Stand-alone e-way bills (no IRN): job work invoices, challans, goods sent for job work."""

    queryset = EwayBill.objects.select_related("invoice", "party", "from_state", "to_state").prefetch_related("lines")
    serializer_class = EwayBillSerializer
    filterset_fields = ["status", "invoice", "party", "doc_type"]
    search_fields = ["ewb_no", "doc_no", "to_name", "to_gstin", "vehicle_no"]

    def get_queryset(self):
        queryset = super().get_queryset()
        if self.request.query_params.get("ends_today") and self.action == "list":
            return queryset.filter(pk__in=services.ewb_ending_today(self.get_company())[1].values("pk"))
        return queryset

    def perform_create(self, serializer):
        require_perm(self.request, "gst.manage_ewaybill")
        serializer.save(company=self.get_company(), created_by=self.request.user)

    def perform_destroy(self, instance):
        if instance.status != EwayBill.Status.DRAFT:
            raise ValidationError("Only drafts can be deleted. Cancel a generated e-way bill instead.")
        super().perform_destroy(instance)

    @action(detail=False)
    def prefill(self, request):
        """Part A filled in from a posted invoice (?invoice=), purchase return (?purchase_return=) or a party (?party=)."""
        company = self.get_company()
        p = request.query_params
        if p.get("invoice"):
            invoice = SalesInvoice.objects.filter(company=company, pk=p["invoice"]).first()
            if invoice is None:
                raise ValidationError({"invoice": "Unknown invoice."})
            data = ewaybill.prefill_from_invoice(invoice)
        elif p.get("purchase_return"):
            from apps.purchase.models import PurchaseReturn

            ret = PurchaseReturn.objects.filter(company=company, pk=p["purchase_return"], status="P").first()
            if ret is None:
                raise ValidationError({"purchase_return": "Unknown or unposted purchase return."})
            data = ewaybill.prefill_from_purchase_return(ret)
        else:
            party = Party.objects.filter(company=company, pk=p.get("party")).first() if p.get("party") else None
            data = ewaybill.prefill_from_party(company, party)
        return Response(data)

    def _act(self, request, fn, input_cls=None):
        require_perm(request, "gst.manage_ewaybill")
        kwargs = {}
        if input_cls is not None:
            data = input_cls(data=request.data)
            data.is_valid(raise_exception=True)
            kwargs = data.validated_data
        try:
            ewb = fn(self.get_object(), user=request.user, **kwargs)
        except DjangoValidationError as exc:
            raise ValidationError(exc.message_dict if hasattr(exc, "error_dict") else exc.messages)
        return Response(self.get_serializer(self.get_queryset().get(pk=ewb.pk)).data)

    @action(detail=True, methods=["post"])
    def generate(self, request, pk=None):
        return self._act(request, ewaybill.generate)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        return self._act(request, ewaybill.cancel, EwbCancelInput)

    @action(detail=True, methods=["post"])
    def vehicle(self, request, pk=None):
        return self._act(request, ewaybill.update_vehicle, EwbVehicleInput)


@api_view(["GET"])
def gstr1_view(request):
    require_perm(request, "sales.view_salesinvoice")
    company = get_company(request)
    today = timezone.localdate()
    try:
        year = int(request.query_params.get("year", today.year))
        month = int(request.query_params.get("month", today.month))
        if not (1 <= month <= 12 and 2000 <= year <= 2100):
            raise ValueError
    except ValueError:
        raise ValidationError("Give the year and month as numbers.")
    try:
        data = gstr1.build(company, year, month, request.query_params.get("gstin") or None)
    except ValueError as exc:
        raise ValidationError(str(exc))
    from apps.core.seller import gstins_of

    return Response({**data, "gstins": gstins_of(company)})
