from django.http import HttpResponse
from django.utils import timezone
from rest_framework import mixins, serializers, viewsets
from rest_framework.decorators import action, api_view
from rest_framework.response import Response

from apps.core.context import get_companies, get_company
from apps.core.permissions import require_perm

from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework.exceptions import ValidationError

from apps.core.base import CompanyScopedViewSet, with_units
from apps.core.grid import CHOICE, DATE, NUMBER, Col
from django.db.models import CharField, DecimalField
from django.db.models.fields.json import KT
from django.db.models.functions import Cast, Coalesce
from apps.masters.models import Party
from apps.sales.models import SalesInvoice

from . import ewaybill, gstr1, services
from .models import EInvoice, EwayBill
from .serializers import EInvoiceSerializer, EwayBillSerializer


def check_whole_invoice(request, invoice):
    """With `with_invoice`, an e-way bill is being cancelled as the first part of cancelling its bill: refuse
    unless the bill, its IRN and all its e-way bills can still be cancelled, so the run never stops half-way."""
    if not request.data.get("with_invoice") or invoice is None:
        return
    from apps.sales.services import check_whole_invoice_cancellable

    try:
        check_whole_invoice_cancellable(invoice)
    except DjangoValidationError as exc:
        raise ValidationError({"detail": " ".join(exc.messages) + " Nothing was cancelled."})


MODES = [("1", "Road"), ("2", "Rail"), ("3", "Air"), ("4", "Ship")]



def _qr_response(request, text: str):
    """A QR code as an SVG picture, or with ?text=1 what it holds."""
    from reportlab.graphics import renderSVG

    from apps.sales.pdf import _qr

    if request.query_params.get("text"):
        return HttpResponse(text, content_type="text/plain")
    return HttpResponse(renderSVG.drawToString(_qr(text, 300)), content_type="image/svg+xml")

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

    queryset = EInvoice.objects.select_related("invoice", "note").prefetch_related("invoice__eway_bills")
    serializer_class = EInvoiceSerializer
    filterset_fields = ["status"]
    search_fields = ["irn", "ewb_no", "invoice__number", "note__number", "invoice__bill_name"]
    # The list's columns (Excel-style filters and heading sort, apps/core/grid.py). A typed-in e-invoice has no
    # document in the ERP: its number, buyer and value are read from the JSON it was sent with.
    grid_columns = {
        "document": Col("grid_doc", annotate=Coalesce("invoice__number", "note__number", KT("request_payload__DocDtls__No"), output_field=CharField())),
        "date": Col("grid_date", DATE, annotate=Coalesce("invoice__date", "note__date")),
        "party": Col("grid_party", annotate=Coalesce("invoice__bill_name", "note__bill_name", KT("request_payload__BuyerDtls__LglNm"), output_field=CharField())),
        "amount": Col("grid_amount", NUMBER, annotate=Coalesce(
            "invoice__grand_total", "note__grand_total",
            Cast(KT("request_payload__ValDtls__TotInvVal"), DecimalField(max_digits=16, decimal_places=2)),
            output_field=DecimalField(max_digits=16, decimal_places=2))),
        "irn": Col("irn"),
        "ewb": Col("ewb_no"),
        "status": Col("status", CHOICE),
    }

    def get_queryset(self):
        # Reading may cover every ticked unit; retrying, e-way bills and cancelling work in the one unit.
        reading = self.request.method in ("GET", "HEAD", "OPTIONS")
        company = get_companies(self.request) if reading else get_company(self.request)
        if self.request.query_params.get("ends_today") and self.action == "list":
            return services.ewb_ending_today(company)[0].select_related("invoice", "note")
        return super().get_queryset().filter(**({"company__in": company} if reading else {"company": company}))

    def list(self, request, *args, **kwargs):
        return with_units(super().list(request, *args, **kwargs), request, EInvoice)

    def retrieve(self, request, *args, **kwargs):
        return with_units(super().retrieve(request, *args, **kwargs), request, EInvoice)

    @action(detail=True, methods=["post"])
    def retry(self, request, pk=None):
        require_perm(request, "gst.retry_einvoice")
        # Locked like the worker and Edit bill: a bill being opened for correction can't be sent half-way.
        from django.db import transaction

        with transaction.atomic():
            einv = self.get_object()
            doc = einv.invoice or einv.note
            if doc is not None:
                doc = type(doc).objects.select_for_update().get(pk=doc.pk)
                if doc.status != "P":
                    raise ValidationError("This bill isn't posted any more (it was opened for correction or cancelled).")
            einv = EInvoice.objects.select_for_update().filter(pk=einv.pk).first()
            if einv is None:
                raise ValidationError("This e-invoice was withdrawn: the bill was opened for correction.")
            einv = services.retry(einv, user=request.user)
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
        check_whole_invoice(request, self.get_object().invoice)
        return self._ewb(request, EwbCancelInput, services.cancel_ewb)

    @action(detail=True, methods=["post"])
    def vehicle(self, request, pk=None):
        """Update Part B (vehicle) of the active e-way bill."""
        return self._ewb(request, EwbVehicleInput, services.update_vehicle)

    @action(detail=True, url_path="ewb-pdf")
    def ewb_pdf(self, request, pk=None):
        """Print of the e-way bill made with this IRN."""
        from . import ewb_pdf

        einv = self.get_object()
        if not einv.ewb_no:
            raise ValidationError("This e-invoice has no e-way bill.")
        return _pdf(ewb_pdf.render(*ewb_pdf.from_einvoice(einv)), f"eway-bill-{einv.ewb_no}")

    @action(detail=True, url_path="ewb-qr")
    def ewb_qr(self, request, pk=None):
        """The QR of the e-way bill made with this IRN, as printed on it."""
        from . import ewb_pdf

        einv = self.get_object()
        if not einv.ewb_no:
            raise ValidationError("This e-invoice has no e-way bill.")
        return _qr_response(request, ewb_pdf.qr_text(ewb_pdf.from_einvoice(einv)[0]))

    @action(detail=True, url_path="qr")
    def qr(self, request, pk=None):
        """The signed QR code as an SVG picture, for the IRN page."""
        from reportlab.graphics import renderSVG

        from apps.sales.pdf import _qr

        einv = self.get_object()
        if not einv.signed_qr:
            raise ValidationError("This e-invoice has no signed QR code yet.")
        if request.query_params.get("text"):
            # The signed QR as text, to paste into the portal's "Verify signed invoice".
            return HttpResponse(einv.signed_qr, content_type="text/plain")
        return HttpResponse(renderSVG.drawToString(_qr(einv.signed_qr, 300)), content_type="image/svg+xml")

    # ---- New e-invoice: direct, recorded from the portal, typed in by hand ----

    @action(detail=False)
    def candidates(self, request):
        """Posted bills and notes without an IRN, for the direct and recorded routes."""
        # One unit only: picks a document to get an IRN for in the working unit (GSTIN-specific).
        from . import new_einvoice

        return Response(new_einvoice.candidates(get_company(request), request.query_params.get("search", "").strip()))

    @action(detail=False, methods=["post"])
    def start(self, request):
        """Direct: get the IRN of a posted ERP bill or note now."""
        from . import new_einvoice

        require_perm(request, "gst.retry_einvoice")
        d = request.data
        einv = new_einvoice.start_direct(get_company(request), d.get("document_type"), d.get("document_id"), user=request.user)
        return Response(self.get_serializer(einv).data)

    @action(detail=False, methods=["post"])
    def record(self, request):
        """Recorded: enter an IRN that was made on the IRP portal."""
        from django.utils.dateparse import parse_datetime

        from . import new_einvoice

        require_perm(request, "gst.retry_einvoice")
        d = request.data
        ack = parse_datetime(d.get("ack_date") or "")
        if ack is not None and timezone.is_naive(ack):
            ack = timezone.make_aware(ack)
        einv = new_einvoice.record_portal_irn(
            get_company(request), d.get("document_type"), d.get("document_id"),
            irn=d.get("irn"), ack_no=d.get("ack_no"), ack_date=ack, signed_qr=d.get("signed_qr", ""), user=request.user)
        return Response(self.get_serializer(einv).data)

    @action(detail=False, methods=["post"])
    def manual(self, request):
        """Manual: a document typed in by hand, sent to the IRP now."""
        from . import new_einvoice

        require_perm(request, "gst.retry_einvoice")
        einv = new_einvoice.create_manual(get_company(request), request.data, user=request.user)
        return Response(self.get_serializer(einv).data)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        """Cancel a typed-in e-invoice's IRN (ERP bills cancel theirs with the bill)."""
        require_perm(request, "gst.retry_einvoice")
        einv = self.get_object()
        if not einv.manual:
            raise ValidationError("Cancel the bill itself: its IRN is cancelled with it.")
        reason = str(request.data.get("reason_code") or "2")
        remarks = (request.data.get("remarks") or "Cancelled")[:100]
        einv = services.cancel_irn(einv, reason, remarks, user=request.user)
        return Response(self.get_serializer(einv).data)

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
    # The list's columns (Excel-style filters and heading sort, apps/core/grid.py).
    grid_fields = {
        "ewb": "ewb_no", "document": "doc_no", "doc_date": "doc_date", "route": "to_name", "vehicle": "vehicle_no",
        "value": "total_inv_value", "valid": "valid_until", "status": "status",
    }

    def get_queryset(self):
        queryset = super().get_queryset()
        if self.request.query_params.get("ends_today") and self.action == "list":
            return queryset.filter(pk__in=services.ewb_ending_today(get_companies(self.request))[1].values("pk"))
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
        # One unit only: fills a new e-way bill of the working unit.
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

    @action(detail=True, url_path="qr")
    def qr(self, request, pk=None):
        """The e-way bill's QR (number / GSTIN / generated), as printed on it."""
        from . import ewb_pdf

        ewb = self.get_object()
        if not ewb.ewb_no:
            raise ValidationError("Generate the e-way bill first.")
        return _qr_response(request, ewb_pdf.qr_text(ewb))

    @action(detail=True, url_path="pdf")
    def pdf(self, request, pk=None):
        """Print of the e-way bill, in the portal's layout."""
        from . import ewb_pdf

        ewb = self.get_object()
        if not ewb.ewb_no:
            raise ValidationError("Generate the e-way bill first.")
        return _pdf(ewb_pdf.render(ewb), f"eway-bill-{ewb.ewb_no}")

    @action(detail=True, methods=["post"])
    def generate(self, request, pk=None):
        return self._act(request, ewaybill.generate)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        check_whole_invoice(request, self.get_object().invoice)
        return self._act(request, ewaybill.cancel, EwbCancelInput)

    @action(detail=True, methods=["post"])
    def vehicle(self, request, pk=None):
        return self._act(request, ewaybill.update_vehicle, EwbVehicleInput)


@api_view(["GET"])
def gstr1_view(request):
    require_perm(request, "sales.view_salesinvoice")
    # One unit only: GSTR-1 is filed per GSTIN.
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


def _pdf(content, filename):
    response = HttpResponse(content, content_type="application/pdf")
    response["Content-Disposition"] = f'inline; filename="{filename}.pdf"'
    return response
