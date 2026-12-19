import mimetypes

import django_filters
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.db.models import Count
from django.http import FileResponse, Http404, HttpResponse
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework import viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.parsers import JSONParser, MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.core import audit
from apps.core.base import CompanyScopedViewSet
from apps.core.context import user_companies
from apps.core.limits import limit_items, limit_parties
from apps.core.permissions import require_perm
from apps.inventory.models import stock_on_hand

from . import serializers as s
from . import shared_items
from . import vendor_form
from .models import Department, Hsn, HsnCatalog, Item, ItemGroup, Location, Rack, Party, Plant, Transporter, Vehicle, PartyCategory, PartyDocument, PartyItem, SupplierGroup, Uom

DOCUMENT_TYPES = {".pdf", ".jpg", ".jpeg", ".png", ".xlsx", ".xls", ".doc", ".docx"}
MAX_DOCUMENT = 10 * 1024 * 1024


class UomViewSet(CompanyScopedViewSet):
    queryset = Uom.objects.all()
    serializer_class = s.UomSerializer
    search_fields = ["code", "name"]
    grid_fields = {"code": "code", "name": "name", "uqc": "gst_uqc", "decimals": "decimals"}


class HsnViewSet(CompanyScopedViewSet):
    queryset = Hsn.objects.prefetch_related("rates")
    serializer_class = s.HsnSerializer
    search_fields = ["code", "description"]
    grid_fields = {"code": "code", "description": "description", "service": "is_service"}


class HsnCatalogViewSet(viewsets.ReadOnlyModelViewSet):
    """The official HSN / SAC list: `?search=` finds codes starting with the digits typed, or descriptions with all
    the words typed. Same for every company; anyone signed in may read it."""

    queryset = HsnCatalog.objects.all()
    serializer_class = s.HsnCatalogSerializer
    permission_classes = [IsAuthenticated]
    pagination_class = None
    filter_backends = []  # the search below is the only filter (and the list is cut to `limit`)

    def get_queryset(self):
        qs = super().get_queryset()
        text = (self.request.query_params.get("search") or "").strip()
        code = (self.request.query_params.get("code") or "").strip()
        if code:
            return qs.filter(code=code)
        if not text:
            return qs.none()
        if text.isdigit():
            qs = qs.filter(code__startswith=text)
        else:
            for word in text.split()[:6]:
                qs = qs.filter(description__icontains=word)
        try:
            limit = max(1, min(int(self.request.query_params.get("limit", 30)), 100))
        except ValueError:
            limit = 30
        return qs.order_by("code")[:limit]


class ItemGroupViewSet(CompanyScopedViewSet):
    queryset = ItemGroup.objects.select_related("parent").annotate(item_count=Count("items"))
    serializer_class = s.ItemGroupSerializer
    search_fields = ["code", "name", "code_prefix"]
    grid_fields = {"code": "code", "name": "name", "parent": "parent__code", "prefix": "code_prefix",
                   "inspection": "needs_inspection", "active": "is_active"}
    filterset_fields = ["parent", "is_active"]

    @action(detail=True, url_path="next-code")
    def next_code(self, request, pk=None):
        """The code a new item of this group gets (`?name=` for groups that put the name's first letter in it)."""
        group = self.get_object()
        return Response({"code": group.next_code(request.query_params.get("name", "")), "prefix": group.code_prefix,
                         "name_letter": group.prefix_name_letter, "needs_inspection": group.needs_inspection,
                         "is_stocked": group.is_stocked})


class PlantViewSet(CompanyScopedViewSet):
    queryset = Plant.objects.select_related("state", "company")
    serializer_class = s.PlantSerializer
    search_fields = ["code", "name", "city", "gstin"]
    grid_fields = {"code": "code", "name": "name", "city": "city", "state": "state__name", "gstin": "gstin", "active": "is_active"}

    @action(detail=True, methods=["post"], url_path="make-series", permission_classes=[IsAuthenticated])
    def make_series(self, request, pk=None):
        """Number series of its own for a plant with its own GSTIN: the company's sales invoice and note series for
        this year, with the plant code in front, starting at 1 and tied to the plant's GSTIN. Makes series, not
        plants, so it needs the right to add series (and to see plants), not the right to add plants."""
        from apps.core.platform import plant_series

        require_perm(request, "masters.view_plant")
        require_perm(request, "core.add_numberseries")
        plant = self.get_object()
        if not plant.gstin or plant.gstin == plant.company.gstin:
            raise ValidationError("This plant bills under the company's GSTIN, so it uses the company's series.")
        return Response(plant_series(plant, user=request.user, request=request))

    @action(detail=False, url_path="einvoice-logins")
    def einvoice_logins(self, request):
        """Whether each GSTIN of the company (its own and its plants') has its e-invoice portal login set up."""
        from apps.gst.logins import irp_login_status, missing_message

        company = self.get_company()
        rows = [{"gstin": company.gstin, "name": company.name, "plant": None}] if company.gstin else []
        seen = {company.gstin}
        for p in self.get_queryset().filter(is_active=True).exclude(gstin="").order_by("code"):
            if p.gstin not in seen:
                seen.add(p.gstin)
                rows.append({"gstin": p.gstin, "name": p.name, "plant": p.code})
        for r in rows:
            r["status"] = irp_login_status(r["gstin"])
            r["message"] = missing_message(r["gstin"]) if r["status"] == "missing" else ""
        return Response({"einvoice_enabled": company.einvoice_enabled, "gstins": rows})


class LocationViewSet(CompanyScopedViewSet):
    queryset = Location.objects.select_related("plant", "company")
    serializer_class = s.LocationSerializer
    search_fields = ["code", "name"]
    grid_fields = {"code": "code", "name": "name", "plant": "plant__code", "active": "is_active"}


class DepartmentViewSet(CompanyScopedViewSet):
    """Department master (legacy DEPART)."""

    queryset = Department.objects.all()
    serializer_class = s.DepartmentSerializer
    search_fields = ["code", "name"]
    filterset_fields = ["is_active"]
    grid_fields = {"code": "code", "name": "name", "active": "is_active"}


class RackViewSet(CompanyScopedViewSet):
    queryset = Rack.objects.select_related("location")
    serializer_class = s.RackSerializer
    search_fields = ["code", "name", "location__code"]
    filterset_fields = ["location", "is_active"]


class ItemViewSet(CompanyScopedViewSet):
    queryset = Item.objects.select_related("uom", "hsn", "store_location", "store_rack", "group", "department")
    serializer_class = s.ItemSerializer
    search_fields = ["code", "name", "drawing_no"]
    grid_fields = {"code": "code", "name": "name", "type": "item_type", "group": "group__code", "unit": "uom__code",
                   "hsn": "hsn__code", "sale_rate": "sale_rate", "approval": "approval_status"}
    filterset_fields = ["item_type", "is_active", "is_stocked", "group", "department", "approval_status"]

    def get_queryset(self):
        qs = limit_items(super().get_queryset(), self.request)
        # Shared item list (STK-04): items ticked / not ticked for a unit (same code in that unit).
        params = getattr(self.request, "query_params", {})
        wanted = [("in_unit", params.get("in_unit"), True), ("not_in_unit", params.get("not_in_unit"), False)]
        for part in str(params.get("f_units") or "").split(","):  # the item list's Units column: "3" or "!3"
            part = part.strip()
            wanted.append(("f_units", part.lstrip("!"), not part.startswith("!")))
        for key, raw, keep in wanted:
            if raw and str(raw).isdigit():
                codes = Item.objects.filter(company_id=int(raw)).values("code")
                qs = qs.filter(code__in=codes) if keep else qs.exclude(code__in=codes)
        return qs

    def get_serializer_context(self):
        context = super().get_serializer_context()
        context["item_units"] = getattr(self, "_item_units", None)
        return context

    def _with_unit_ticks(self, objs):
        """Which units each shown item is ticked for (one query for the page)."""
        self._item_units = shared_items.units_of({o.code for o in objs}) if shared_items.is_shared() else None

    def paginate_queryset(self, queryset):
        page = super().paginate_queryset(queryset)
        self._with_unit_ticks(page if page is not None else queryset)
        return page

    def get_object(self):
        obj = super().get_object()
        self._with_unit_ticks([obj])
        return obj

    def _sync(self, serializer, instance, old_code=None):
        units = getattr(serializer, "_units", None)
        if not shared_items.is_shared():
            return
        may = list(user_companies(self.request.user).values_list("pk", flat=True))
        try:
            added, removed = shared_items.sync(instance, old_code=old_code, units=units, may_change=may)
        except DjangoValidationError as exc:
            raise ValidationError({"detail": " ".join(exc.messages)})
        if added or removed:
            audit.record("UPDATE", instance, request=self.request, changes={"units": {"added": added, "removed": removed}})
        serializer.context["item_units"] = shared_items.units_of([instance.code])

    @transaction.atomic
    def perform_create(self, serializer):
        company = self.get_company()
        # With item authorisation on (legacy S1061 Item Authorization), a new item waits for someone who may approve it.
        instance = serializer.save(company=company, **({"approval_status": "P"} if company.item_authorisation else {}))
        audit.record("CREATE", instance, request=self.request, changes=audit.snapshot(instance))
        self._sync(serializer, instance)

    @transaction.atomic
    def perform_update(self, serializer):
        old_code = serializer.instance.code
        super().perform_update(serializer)
        self._sync(serializer, serializer.instance, old_code=old_code)

    @action(detail=True, methods=["post"])
    def approve(self, request, pk=None):
        """Authorise an item waiting for it (legacy S1061 Item Authorization)."""
        require_perm(request, "masters.approve_item")
        item = self.get_object()
        if item.approval_status != "P":
            raise ValidationError("This item is already authorised.")
        item.approval_status, item.approved_by, item.approved_at = "A", request.user, timezone.now()
        item.save(update_fields=["approval_status", "approved_by", "approved_at"])
        audit.record("APPROVE", item, request=request, changes={"approval": ["Pending approval", "Approved"], "screen": "Item authorisation"})
        return Response(self.get_serializer(item).data)

    @action(detail=False, url_path="new-options")
    def new_options(self, request):
        """What the signed-in user may do when adding an item from another screen (the gate's "Add new item"):
        whether they may add items at all, and which item types they may pick."""
        from apps.core.limits import membership

        m = membership(request)
        types = [{"value": v, "label": l} for v, l in Item.ItemType.choices if not (m and m.item_types) or v in m.item_types]
        return Response({"can_add": request.user.has_perm("masters.add_item"), "item_types": types})

    @action(detail=True)
    def stock(self, request, pk=None):
        item = self.get_object()
        location = request.query_params.get("location")
        qty = stock_on_hand(item, location=location or None)
        return Response({"item": item.pk, "location": location, "qty": str(qty)})


class SupplierGroupViewSet(CompanyScopedViewSet):
    queryset = SupplierGroup.objects.all()
    serializer_class = s.SupplierGroupSerializer
    search_fields = ["name"]
    filterset_fields = ["is_active"]
    pagination_class = None


class PartyCategoryViewSet(CompanyScopedViewSet):
    queryset = PartyCategory.objects.all()
    serializer_class = s.PartyCategorySerializer
    search_fields = ["name"]
    filterset_fields = ["is_active"]
    pagination_class = None


class PartyFilter(django_filters.FilterSet):
    supplier = django_filters.BooleanFilter(method="filter_supplier", label="Suppliers (and parties that are both)")

    class Meta:
        model = Party
        fields = ["party_type", "registration", "is_active", "approval_status", "supplier_group", "category", "msme"]

    def filter_supplier(self, queryset, name, value):
        kinds = [Party.PartyType.SUPPLIER, Party.PartyType.BOTH]
        return queryset.filter(party_type__in=kinds) if value else queryset.exclude(party_type__in=kinds)


class ApproveInput(s.serializers.Serializer):
    approval_status = s.serializers.ChoiceField(choices=Party.Approval.choices)
    registration_no = s.serializers.CharField(max_length=30, required=False, allow_blank=True, default="")
    approved_items = s.serializers.CharField(required=False, allow_blank=True, default="")
    yearly_audit = s.serializers.BooleanField(required=False, default=False)
    approval_remarks = s.serializers.CharField(max_length=200, required=False, allow_blank=True, default="")


class PartyViewSet(CompanyScopedViewSet):
    queryset = Party.objects.select_related("state", "supplier_group", "category", "approved_by").prefetch_related(
        "addresses__state", "documents__uploaded_by")
    serializer_class = s.PartySerializer
    search_fields = ["code", "name", "gstin", "city", "registration_no"]
    filterset_class = PartyFilter
    # The supplier list's grid (purchase/Suppliers.tsx): column filters and heading sort (apps/core/grid.py).
    grid_fields = {
        "code": "code", "name": "name", "group": "supplier_group__name", "category": "category__name", "gstin": "gstin",
        "msme": "msme", "credit_days": "credit_days", "approval": "approval_status", "city": "city", "state": "state__name",
    }

    def get_queryset(self):
        return limit_parties(super().get_queryset(), self.request)

    @action(detail=False, url_path="next-code")
    def next_code(self, request):
        """The code a new party of ?party_type= would get from its account group (empty when codes are typed)."""
        from apps.accounts.setup import next_party_code, party_group

        party_type = request.query_params.get("party_type") or Party.PartyType.CUSTOMER
        company = self.get_company()
        try:
            code = next_party_code(company, party_type)
        except ValueError as exc:
            raise ValidationError(str(exc))
        return Response({"code": code or "", "group": party_group(company, party_type).name})

    @action(detail=True, methods=["post"])
    def approve(self, request, pk=None):
        """Purchase approves (with a registration no.), rejects or blocks a supplier (form PUR-F-01, page 2)."""
        require_perm(request, "masters.approve_party")
        party = self.get_object()
        data = ApproveInput(data=request.data)
        data.is_valid(raise_exception=True)
        d = data.validated_data
        if d["approval_status"] == Party.Approval.APPROVED and not (d["registration_no"] or party.registration_no):
            raise ValidationError({"registration_no": "Give the supplier registration no."})
        if d["approval_status"] in (Party.Approval.REJECTED, Party.Approval.BLOCKED) and not d["approval_remarks"]:
            raise ValidationError({"approval_remarks": "Give the reason."})
        before = party.get_approval_status_display()
        party.approval_status = d["approval_status"]
        party.registration_no = d["registration_no"] or party.registration_no
        party.approved_items = d["approved_items"] or party.approved_items
        party.yearly_audit = d["yearly_audit"]
        party.approval_remarks = d["approval_remarks"]
        party.approved_by, party.approved_at = request.user, timezone.now()
        party.save()
        verb = {Party.Approval.APPROVED: "APPROVE", Party.Approval.REJECTED: "REJECT", Party.Approval.BLOCKED: "REJECT"}.get(party.approval_status, "UPDATE")
        audit.record(verb, party, request=request, changes={"approval": [before, party.get_approval_status_display()],
                                                            "remarks": party.approval_remarks, "screen": "Supplier approval"})
        return Response(self.get_serializer(self.get_queryset().get(pk=party.pk)).data)

    @action(detail=False, url_path="vendor-form")
    def vendor_form(self, request):
        """Vendor registration form PUR-F-01 (.xlsx): blank, or filled for ?party=."""
        company = self.get_company()
        party = None
        if request.query_params.get("party"):
            party = self.get_queryset().filter(pk=request.query_params["party"]).first()
            if party is None:
                raise Http404
        content = vendor_form.build(company, party)
        name = f"Vendor-registration-{party.code}" if party else "Vendor-registration-form"
        response = HttpResponse(content, content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        response["Content-Disposition"] = f'attachment; filename="{name}.xlsx"'
        return response

    @action(detail=False, methods=["post"], url_path="import-vendor-form", parser_classes=[MultiPartParser])
    def import_vendor_form(self, request):
        """Read a filled PUR-F-01. Returns the supplier fields to check and save; nothing is saved here."""
        require_perm(request, "masters.add_party")
        upload = request.FILES.get("file")
        if upload is None:
            raise ValidationError({"file": "Choose the filled form (.xlsx)."})
        if upload.size > MAX_DOCUMENT:
            raise ValidationError({"file": "The file is larger than 10 MB."})
        try:
            return Response(vendor_form.parse(self.get_company(), upload))
        except ValueError as exc:
            raise ValidationError({"file": str(exc)})

    @action(detail=True, methods=["get", "post"], parser_classes=[MultiPartParser, JSONParser])
    def documents(self, request, pk=None):
        party = self.get_object()
        if request.method == "GET":
            return Response(s.PartyDocumentSerializer(party.documents.all(), many=True).data)
        require_perm(request, "masters.change_party")
        upload = request.FILES.get("file")
        if upload is None:
            raise ValidationError({"file": "Choose a file."})
        ext = ("." + upload.name.rsplit(".", 1)[-1].lower()) if "." in upload.name else ""
        if ext not in DOCUMENT_TYPES:
            raise ValidationError({"file": "Upload a PDF, image, Excel or Word file."})
        if upload.size > MAX_DOCUMENT:
            raise ValidationError({"file": "The file is larger than 10 MB."})
        kind = request.data.get("kind") or PartyDocument.Kind.OTHER
        if kind not in PartyDocument.Kind.values:
            raise ValidationError({"kind": "Unknown document type."})
        doc = PartyDocument(company=party.company, party=party, kind=kind, original_name=upload.name[:200],
                            remarks=(request.data.get("remarks") or "")[:200], uploaded_by=request.user)
        doc.file.save(f"{party.company.code}-{party.code}-{kind}{ext}", upload, save=False)
        doc.save()
        audit.record("UPDATE", party, request=request, changes={"document": [doc.get_kind_display(), upload.name]})
        return Response(s.PartyDocumentSerializer(doc).data, status=201)

    @action(detail=True, methods=["get", "delete"], url_path=r"documents/(?P<doc_id>\d+)")
    def document(self, request, pk=None, doc_id=None):
        party = self.get_object()
        doc = party.documents.filter(pk=doc_id).first()
        if doc is None:
            raise Http404("No such document.")
        if request.method == "DELETE":
            require_perm(request, "masters.change_party")
            audit.record("UPDATE", party, request=request, changes={"document_removed": [doc.get_kind_display(), doc.original_name]})
            doc.file.delete(save=False)
            doc.delete()
            return Response(status=204)
        content_type = mimetypes.guess_type(doc.file.name)[0] or "application/octet-stream"
        response = FileResponse(doc.file.open("rb"), content_type=content_type)
        name = "".join(c for c in (doc.original_name or doc.file.name.rsplit("/", 1)[-1]) if c.isalnum() or c in " ._-()")[:100] or "document"
        kind = "inline" if content_type in ("application/pdf", "image/jpeg", "image/png") else "attachment"
        response["Content-Disposition"] = f'{kind}; filename="{name}"'
        return response

    @action(detail=True, url_path="item-rate")
    def item_rate(self, request, pk=None):
        """Customer-specific rate and part code for an item on a date (rate list lookup)."""
        party = self.get_object()
        item = Item.objects.get(company=party.company, pk=request.query_params.get("item"))
        date = parse_date(request.query_params.get("date", "")) or None
        from django.utils import timezone

        entry = PartyItem.current(party, item, date or timezone.localdate())
        if entry is None:
            return Response({"rate": str(item.sale_rate), "discount_pct": "0", "customer_item_code": "", "source": "item"})
        return Response(
            {
                "rate": str(entry.rate),
                "discount_pct": str(entry.discount_pct),
                "customer_item_code": entry.customer_item_code,
                "customer_item_name": entry.customer_item_name,
                "source": "rate_list",
            }
        )


class PartyItemViewSet(CompanyScopedViewSet):
    queryset = PartyItem.objects.select_related("party", "item")
    serializer_class = s.PartyItemSerializer
    search_fields = ["party__name", "item__code", "item__name", "customer_item_code"]
    grid_fields = {"customer": "party__name", "item": "item__code", "part_no": "customer_item_code", "rate": "rate",
                   "discount": "discount_pct", "valid_from": "valid_from"}
    filterset_fields = ["party", "item"]


class TransporterViewSet(CompanyScopedViewSet):
    queryset = Transporter.objects.all()
    serializer_class = s.TransporterSerializer
    search_fields = ["code", "name", "transporter_id"]
    grid_fields = {"code": "code", "name": "name", "transporter_id": "transporter_id", "phone": "phone", "active": "is_active"}


class VehicleViewSet(CompanyScopedViewSet):
    """Vehicles; `?digits=1234` finds a truck by the last digits of its number, as people say it."""

    queryset = Vehicle.objects.select_related("transporter")
    serializer_class = s.VehicleSerializer
    search_fields = ["vehicle_no", "transporter__name", "driver_name"]
    grid_fields = {"vehicle_no": "vehicle_no", "transporter": "transporter__name", "transporter_id": "transporter__transporter_id",
                   "driver": "driver_name", "type": "vehicle_type", "active": "is_active"}

    def get_queryset(self):
        qs = super().get_queryset()
        digits = "".join(ch for ch in self.request.query_params.get("digits", "").upper() if ch.isalnum())
        if digits:
            qs = qs.filter(vehicle_no__endswith=digits) if digits.isdigit() else qs.filter(vehicle_no__contains=digits)
        return qs
