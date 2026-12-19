from decimal import Decimal

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from rest_framework import serializers

from apps.core.base import CompanyScopedSerializer

from .models import Department, Hsn, HsnCatalog, HsnRate, Item, ItemGroup, Location, Rack, Party, Plant, Transporter, Vehicle, PartyAddress, PartyCategory, PartyDocument, PartyItem, SupplierGroup, Uom


class UomSerializer(CompanyScopedSerializer):
    class Meta:
        model = Uom
        fields = ["id", "code", "name", "gst_uqc", "decimals"]

    def validate_gst_uqc(self, value):
        from .models import GST_UQC

        value = (value or "").strip().upper()
        if value not in GST_UQC:
            raise serializers.ValidationError(
                "Not a GST unit code. Common ones: NOS (numbers), PCS (pieces), KGS (kilograms), LTR (litres), "
                "MTR (metres), SET (sets), BOX (boxes), OTH (others).")
        return value


class HsnRateSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(required=False)

    class Meta:
        model = HsnRate
        fields = ["id", "effective_from", "gst_rate", "cess_rate"]

    def validate(self, attrs):
        HsnRate(**{k: v for k, v in attrs.items() if k != "id"}).clean()
        return attrs


class HsnCatalogSerializer(serializers.ModelSerializer):
    is_service = serializers.BooleanField(read_only=True)

    class Meta:
        model = HsnCatalog
        fields = ["id", "code", "description", "is_service"]


class HsnSerializer(CompanyScopedSerializer):
    rates = HsnRateSerializer(many=True)
    current_rate = serializers.SerializerMethodField()

    class Meta:
        model = Hsn
        fields = ["id", "code", "description", "is_service", "rates", "current_rate"]
        extra_kwargs = {"description": {"required": False, "allow_blank": True}}

    def validate(self, attrs):
        """A new code without a description takes the official one (HSN catalogue), cut to fit."""
        code = (attrs.get("code") or getattr(self.instance, "code", "") or "").strip()
        if "code" in attrs:
            attrs["code"] = code
        if not (attrs.get("description", getattr(self.instance, "description", "")) or "").strip():
            official = HsnCatalog.objects.filter(code=code).values_list("description", flat=True).first()
            if not official:
                raise serializers.ValidationError({"description": "Give a description: this code is not in the official HSN / SAC list."})
            attrs["description"] = official[:Hsn._meta.get_field("description").max_length]
        return super().validate(attrs)

    def get_current_rate(self, obj):
        from django.utils import timezone

        rate = obj.rates.filter(effective_from__lte=timezone.localdate()).order_by("-effective_from").first()
        return str(rate.gst_rate) if rate else None

    def validate_rates(self, rates):
        if not rates:
            raise serializers.ValidationError("Add at least one GST rate.")
        dates = [r["effective_from"] for r in rates]
        if len(dates) != len(set(dates)):
            raise serializers.ValidationError("Two rates have the same effective date.")
        return rates

    @transaction.atomic
    def create(self, validated):
        rates = validated.pop("rates")
        hsn = Hsn.objects.create(**validated)
        HsnRate.objects.bulk_create(HsnRate(hsn=hsn, **{k: v for k, v in r.items() if k != "id"}) for r in rates)
        return hsn

    @transaction.atomic
    def update(self, instance, validated):
        rates = validated.pop("rates", None)
        if rates is not None:
            self._check_history(instance, rates)
        instance = super().update(instance, validated)
        if rates is not None:
            wanted = {r["effective_from"]: r for r in rates}
            instance.rates.exclude(effective_from__in=list(wanted)).delete()
            for when, r in wanted.items():
                HsnRate.objects.update_or_create(
                    hsn=instance, effective_from=when,
                    defaults={"gst_rate": r["gst_rate"], "cess_rate": r.get("cess_rate", 0)},
                )
        return instance

    @staticmethod
    def _check_history(hsn, rates):
        """Rates already used by a posted document are history: they cannot be changed, removed or back-dated into."""
        used_until = hsn_used_until(hsn)
        if used_until is None:
            return
        fmt = used_until.strftime("%d-%m-%Y")
        sent = {r["effective_from"]: r for r in rates}
        for old in hsn.rates.filter(effective_from__lte=used_until):
            new = sent.get(old.effective_from)
            if new is None or Decimal(new["gst_rate"]) != old.gst_rate or Decimal(new.get("cess_rate", 0) or 0) != old.cess_rate:
                raise serializers.ValidationError({"rates": (
                    f"The {old.gst_rate}% rate from {old.effective_from:%d-%m-%Y} is already used on posted documents "
                    f"(up to {fmt}). Keep it, and add a new rate from a later date instead.")})
        old_dates = set(hsn.rates.values_list("effective_from", flat=True))
        for when in sent:
            if when not in old_dates and when <= used_until:
                raise serializers.ValidationError({"rates": (
                    f"A new rate must start after {fmt}: documents up to that date are already posted with the old rate.")})


def hsn_used_until(hsn):
    """Latest date of a posted sales or purchase document with an item of this HSN. Cancelled ones don't count: each
    line keeps its own rate, and cancelling a bill posted at an out-of-date rate is how it is put right (High Tech
    P3 28-Apr-2026 at 18% before HSN 2807/2808 got their 5% from 22-Sep-2025)."""
    from django.db.models import Max

    from apps.purchase.models import BillStatus, PurchaseBillLine, PurchaseReturnLine
    from apps.sales.models import DocStatus, SalesInvoiceLine, SalesNoteLine

    dates = [
        SalesInvoiceLine.objects.filter(item__hsn=hsn).filter(invoice__status=DocStatus.POSTED).aggregate(d=Max("invoice__date"))["d"],
        SalesNoteLine.objects.filter(item__hsn=hsn).filter(note__status=DocStatus.POSTED).aggregate(d=Max("note__date"))["d"],
        PurchaseReturnLine.objects.filter(item__hsn=hsn).filter(ret__status=BillStatus.POSTED).aggregate(d=Max("ret__date"))["d"],
    ]
    bills = PurchaseBillLine.objects.filter(item__hsn=hsn, bill__status=BillStatus.POSTED)
    agg = bills.aggregate(a=Max("bill__date"), b=Max("bill__bill_date"))
    dates += [agg["a"], agg["b"]]
    dates = [d for d in dates if d]
    return max(dates) if dates else None


class PlantSerializer(CompanyScopedSerializer):
    state_name = serializers.CharField(source="state.name", read_only=True)
    # The GSTIN bills from this plant go out under: its own, or the company's.
    seller_gstin = serializers.SerializerMethodField()
    pincode_warning = serializers.SerializerMethodField()

    class Meta:
        model = Plant
        fields = ["id", "code", "name", "gstin", "legal_name", "address1", "address2", "city", "state", "state_name",
                  "pincode", "phone", "is_active", "seller_gstin", "pincode_warning"]

    def get_pincode_warning(self, obj):
        from apps.core.pincodes import warning_for

        return warning_for(obj)

    def validate_gstin(self, value):
        return (value or "").strip().upper()

    def validate(self, attrs):
        attrs = super().validate(attrs)
        # The customer's plan limits how many active plants there are, across all its companies.
        active = attrs.get("is_active", True if self.instance is None else self.instance.is_active)
        if active and (self.instance is None or not self.instance.is_active):
            from django.core.exceptions import ValidationError as ModelError

            from apps.core import platform

            try:
                platform.check_room("plants", "is_active" if self.instance is not None else "code")
            except ModelError as exc:
                raise serializers.ValidationError(exc.message_dict)
        return attrs

    def get_seller_gstin(self, obj):
        return obj.gstin or obj.company.gstin


class LocationSerializer(CompanyScopedSerializer):
    plant_code = serializers.CharField(source="plant.code", read_only=True, default="")
    # The GSTIN bills sent from this store go out under, so the bill can offer the right series.
    seller_gstin = serializers.SerializerMethodField()
    pincode_warning = serializers.SerializerMethodField()

    class Meta:
        model = Location
        fields = ["id", "code", "name", "is_active", "plant", "plant_code", "address1", "city", "state", "pincode", "seller_gstin",
                  "pincode_warning"]

    def get_pincode_warning(self, obj):
        from apps.core.pincodes import warning_for

        return warning_for(obj)

    def get_seller_gstin(self, obj):
        from apps.core.seller import seller_for

        return seller_for(obj.company, obj).gstin


class RackSerializer(CompanyScopedSerializer):
    location_code = serializers.CharField(source="location.code", read_only=True)

    class Meta:
        model = Rack
        fields = ["id", "location", "location_code", "code", "name", "is_active"]

    def validate(self, attrs):
        attrs = super().validate(attrs)
        loc = attrs.get("location") or getattr(self.instance, "location", None)
        if loc is not None and loc.company_id != self.context["company"].pk:
            raise serializers.ValidationError({"location": "The store belongs to another company."})
        return attrs


class ItemGroupSerializer(CompanyScopedSerializer):
    parent_code = serializers.CharField(source="parent.code", read_only=True, default="")
    parent_name = serializers.CharField(source="parent.name", read_only=True, default="")
    item_count = serializers.IntegerField(read_only=True, default=None)
    next_code = serializers.SerializerMethodField()

    class Meta:
        model = ItemGroup
        fields = ["id", "code", "name", "parent", "parent_code", "parent_name", "code_prefix", "prefix_digits",
                  "prefix_name_letter", "needs_inspection", "is_stocked", "is_active", "item_count", "next_code"]

    def get_next_code(self, obj):
        """The next item code, for a group whose codes do not depend on the item's name ('' otherwise)."""
        return obj.next_code() if obj.code_prefix and not obj.prefix_name_letter else ""

    def validate(self, attrs):
        for key in ("code", "code_prefix"):
            if key in attrs:
                attrs[key] = (attrs[key] or "").strip().upper()
        return super().validate(attrs)


class ItemSerializer(CompanyScopedSerializer):
    group_code = serializers.CharField(source="group.code", read_only=True, default="")
    group_name = serializers.CharField(source="group.name", read_only=True, default="")
    uom_code = serializers.CharField(source="uom.code", read_only=True)
    hsn_code = serializers.CharField(source="hsn.code", read_only=True)
    item_type_display = serializers.CharField(source="get_item_type_display", read_only=True)
    store_location_code = serializers.CharField(source="store_location.code", read_only=True, default="")
    store_rack_code = serializers.CharField(source="store_rack.code", read_only=True, default="")
    department_code = serializers.CharField(source="department.code", read_only=True, default="")
    # With a shared item list (STK-04): the units the item is ticked for. Read: filled in by the view for the rows
    # shown. Write: the ticks wanted; the view makes or removes the other units' rows after saving.
    units = serializers.ListField(child=serializers.IntegerField(), required=False)

    class Meta:
        model = Item
        fields = [
            "id", "code", "name", "item_type", "item_type_display", "group", "group_code", "group_name", "uom", "uom_code",
            "hsn", "hsn_code", "goods_hsn", "drawing_no", "model_no", "mrp", "is_fixed_asset", "remarks", "sale_rate", "weight_kg", "pack_qty", "is_stocked", "reorder_level",
            "needs_inspection", "store_location", "store_location_code", "store_rack", "store_rack_code", "department", "department_code", "is_active",
            "approval_status", "approved_at", "units", "plating_type", "colour",
        ]
        read_only_fields = ["approval_status", "approved_at"]
        extra_kwargs = {"code": {"required": False, "allow_blank": True}}

    def validate_goods_hsn(self, value):
        value = (value or "").strip()
        if value and (not value.isdigit() or len(value) not in (4, 6, 8) or value.startswith("99")):
            raise serializers.ValidationError("A goods HSN of 4, 6 or 8 digits (not a 99... service code).")
        return value

    def to_representation(self, instance):
        data = super().to_representation(instance)
        units = self.context.get("item_units")
        data["units"] = units.get(instance.code, [instance.company_id]) if units is not None else [instance.company_id]
        return data

    def create(self, validated):
        self._units = validated.pop("units", None)
        return super().create(validated)

    def update(self, instance, validated):
        self._units = validated.pop("units", None)
        return super().update(instance, validated)

    def _from_group(self, attrs):
        """A new item of a group: the code from the group's prefix when left blank, and the group's inspection and
        stock settings unless they were given."""
        group = attrs.get("group")
        if self.instance is not None or group is None:
            return
        sent = getattr(self, "initial_data", {}) or {}
        if not (attrs.get("code") or "").strip():
            code = group.next_code(attrs.get("name", ""))
            if not code:
                raise serializers.ValidationError({"code": (
                    "Give the item's name first: this group's codes start with the name's first letter."
                    if group.code_prefix else "Give the item code: this group has no code prefix.")})
            attrs["code"] = code
        if "needs_inspection" not in sent:
            attrs["needs_inspection"] = group.needs_inspection
        if "is_stocked" not in sent:
            attrs["is_stocked"] = group.is_stocked

    def validate(self, attrs):
        """A user limited to some item types may only make items of those types: otherwise the new item would
        vanish from their own lists the moment it is saved. Checked on the type the item will really have, so
        leaving the type out (the model's default) is no way around it."""
        from apps.core.limits import membership

        if "code" in attrs:
            attrs["code"] = (attrs["code"] or "").strip()
        self._from_group(attrs)
        if self.instance is None and not attrs.get("code"):
            raise serializers.ValidationError({"code": "Give the item code, or pick a group that numbers its items."})

        attrs = super().validate(attrs)
        request = self.context.get("request")
        m = membership(request) if request is not None and self.context.get("company") is not None else None
        if m and m.item_types and (self.instance is None or "item_type" in attrs):
            value = attrs.get("item_type", Item._meta.get_field("item_type").get_default())
            if value not in m.item_types:
                allowed = ", ".join(dict(Item.ItemType.choices).get(t, t) for t in m.item_types)
                raise serializers.ValidationError({"item_type": f"You can only add items of these types: {allowed}."})
        company = self.context.get("company")
        loc = attrs.get("store_location", getattr(self.instance, "store_location", None))
        rack = attrs.get("store_rack", getattr(self.instance, "store_rack", None))
        if company is not None and loc is not None and loc.company_id != company.pk:
            raise serializers.ValidationError({"store_location": "The store belongs to another company."})
        if company is not None and "code" in attrs:
            from .shared_items import check_code_free
            try:
                check_code_free(attrs["code"], company, self.instance)
            except DjangoValidationError as e:
                raise serializers.ValidationError(e.message_dict)
        dept = attrs.get("department")
        if company is not None and dept is not None and dept.company_id != company.pk:
            raise serializers.ValidationError({"department": "The department belongs to another company."})
        if rack is not None and rack.location_id != getattr(loc, "pk", None):
            raise serializers.ValidationError({"store_rack": "Pick a rack of the item's store."})
        return attrs


class PartyAddressSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(required=False)
    state_name = serializers.CharField(source="state.name", read_only=True)

    class Meta:
        model = PartyAddress
        fields = ["id", "name", "gstin", "address1", "address2", "city", "state", "state_name", "pincode"]


class DepartmentSerializer(CompanyScopedSerializer):
    class Meta:
        model = Department
        fields = ["id", "code", "name", "is_active"]

    def validate_code(self, value):
        value = value.strip().upper()
        if not value:
            raise serializers.ValidationError("Enter a code.")
        return value


class SupplierGroupSerializer(CompanyScopedSerializer):
    class Meta:
        model = SupplierGroup
        fields = ["id", "name", "is_active"]


class PartyCategorySerializer(CompanyScopedSerializer):
    class Meta:
        model = PartyCategory
        fields = ["id", "name", "is_active"]


class PartyDocumentSerializer(serializers.ModelSerializer):
    kind_display = serializers.CharField(source="get_kind_display", read_only=True)
    uploaded_by_name = serializers.CharField(source="uploaded_by.display_username", read_only=True, default="")

    class Meta:
        model = PartyDocument
        fields = ["id", "kind", "kind_display", "original_name", "remarks", "uploaded_by_name", "created_at"]


SUPPLIER_FIELDS = [
    "supplier_group", "supplier_group_name", "category", "category_name", "organisation_type", "organisation_other",
    "msme", "udyam_no", "landline", "website", "contact_designation", "contact2_name", "contact2_designation",
    "contact2_phone", "contact2_email", "factory_address1", "factory_address2", "factory_city", "factory_state",
    "factory_pincode", "quality_certification", "bank_account_name", "bank_account_no", "bank_name", "bank_branch",
    "bank_ifsc", "approval_status", "approval_status_display", "registration_no", "approved_items", "yearly_audit",
    "approval_remarks", "approved_by_name", "approved_at", "documents",
    "tds_applicable", "tds_section", "tds_section_code", "tds_rate", "tds_deductee", "tds_default_rate",
    "contact3_name", "contact3_phone", "contact3_email", "supplier_type", "lead_days",
]


class PartySerializer(CompanyScopedSerializer):
    addresses = PartyAddressSerializer(many=True, required=False)
    state_name = serializers.CharField(source="state.name", read_only=True)
    state_code = serializers.CharField(source="state.code", read_only=True)
    registration_display = serializers.CharField(source="get_registration_display", read_only=True)
    party_type_display = serializers.CharField(source="get_party_type_display", read_only=True)
    supplier_group_name = serializers.CharField(source="supplier_group.name", read_only=True, default="")
    category_name = serializers.CharField(source="category.name", read_only=True, default="")
    approval_status_display = serializers.CharField(source="get_approval_status_display", read_only=True)
    approved_by_name = serializers.CharField(source="approved_by.display_username", read_only=True, default="")
    documents = PartyDocumentSerializer(many=True, read_only=True)
    tds_section_code = serializers.CharField(source="tds_section.code", read_only=True, default="")
    tds_default_rate = serializers.SerializerMethodField()
    pincode_warning = serializers.SerializerMethodField()

    class Meta:
        model = Party
        fields = [
            "id", "code", "name", "party_type", "party_type_display", "registration", "registration_display",
            "gstin", "pan", "address1", "address2", "city", "state", "state_name", "state_code", "pincode",
            "contact_person", "phone", "email", "vendor_code", "credit_days", "credit_limit", "is_active",
            "ledger", "addresses", "district", "cin", "iec", "print_name", "pincode_warning",
            "fax", "bank_micr", "gst_registered_on", *SUPPLIER_FIELDS,
        ]
        # Approval is changed only through the approve action, by someone with the right.
        read_only_fields = ["ledger", "approval_status", "registration_no", "approved_by", "approved_at", "approval_remarks"]
        # A blank code on a new party is numbered from its account group (SYS-07, see create()).
        extra_kwargs = {"code": {"required": False, "allow_blank": True}}

    def get_tds_default_rate(self, obj):
        """The TDS rate a new bill of this supplier starts with ('' when no TDS is deducted)."""
        section, rate = obj.default_tds()
        return str(rate) if section is not None else ""

    def get_pincode_warning(self, obj):
        """PIN code of another state: a warning, not a block (the e-invoice is stopped instead)."""
        from apps.core.pincodes import warning_for

        return warning_for(obj)

    def validate(self, attrs):
        for key in ("bank_ifsc", "udyam_no", "pan", "gstin", "cin", "iec"):
            if attrs.get(key):
                attrs[key] = attrs[key].strip().upper()
        if "code" in attrs:
            attrs["code"] = (attrs["code"] or "").strip()
        if self.instance is not None and "code" in attrs and not attrs["code"]:
            raise serializers.ValidationError({"code": "Give the party a code."})
        if self.instance is None and not attrs.get("code"):
            from apps.accounts.setup import next_party_code

            if next_party_code(self.context["company"], attrs.get("party_type") or Party.PartyType.CUSTOMER) is None:
                raise serializers.ValidationError({"code": "Give the party a code (its account group does not number codes)."})
        return super().validate(attrs)

    def to_representation(self, instance):
        data = super().to_representation(instance)
        request = self.context.get("request")
        user = getattr(request, "user", None)
        if user is not None and not (user.has_perm("masters.change_party") or user.has_perm("masters.approve_party")):
            for key in ("bank_account_no", "bank_ifsc", "bank_name", "bank_account_name", "bank_branch"):
                if data.get(key):
                    data[key] = ""
        return data

    @transaction.atomic
    def create(self, validated):
        addresses = validated.pop("addresses", [])
        if validated.get("party_type") in (Party.PartyType.SUPPLIER, Party.PartyType.BOTH):
            validated["approval_status"] = Party.Approval.PENDING  # new suppliers wait for purchase approval
        if not validated.get("code"):
            from apps.accounts.setup import next_party_code

            # Numbered inside the lock on the account group: prefix + next free number (legacy PRE_CODE / PRE_NO).
            validated["code"] = next_party_code(validated["company"], validated.get("party_type") or Party.PartyType.CUSTOMER, lock=True)
        party = Party.objects.create(**validated)
        self._save_addresses(party, addresses)
        return party

    @transaction.atomic
    def update(self, instance, validated):
        addresses = validated.pop("addresses", None)
        # A supplier whose bank account changes, or a customer that becomes a supplier, goes back for approval.
        was_supplier = instance.party_type in (Party.PartyType.SUPPLIER, Party.PartyType.BOTH)
        now_supplier = validated.get("party_type", instance.party_type) in (Party.PartyType.SUPPLIER, Party.PartyType.BOTH)
        bank_changed = any(k in validated and validated[k] != getattr(instance, k)
                           for k in ("bank_account_no", "bank_ifsc", "bank_name"))
        if now_supplier and instance.approval_status == Party.Approval.APPROVED and (not was_supplier or (bank_changed and instance.bank_account_no)):
            validated["approval_status"] = Party.Approval.PENDING
            validated["approval_remarks"] = ("Bank details changed" if was_supplier else "Became a supplier") + "; approve again."
        instance = super().update(instance, validated)
        if addresses is not None:
            self._save_addresses(instance, addresses)
        return instance

    def _save_addresses(self, party, addresses):
        keep = []
        for data in addresses:
            pk = data.pop("id", None)
            obj = party.addresses.filter(pk=pk).first() if pk else None
            if obj is None:
                obj = PartyAddress(party=party, company=party.company)
            for k, v in data.items():
                setattr(obj, k, v)
            obj.full_clean(exclude=["party", "company"])
            obj.save()
            keep.append(obj.pk)
        party.addresses.exclude(pk__in=keep).delete()


class PartyItemSerializer(CompanyScopedSerializer):
    party_name = serializers.CharField(source="party.name", read_only=True)
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)

    class Meta:
        model = PartyItem
        fields = [
            "id", "party", "party_name", "item", "item_code", "item_name", "customer_item_code",
            "customer_item_name", "rate", "discount_pct", "valid_from",
        ]


class TransporterSerializer(CompanyScopedSerializer):
    class Meta:
        model = Transporter
        fields = ["id", "code", "name", "transporter_id", "phone", "is_active"]

    def validate_transporter_id(self, value):
        return (value or "").strip().upper()


class VehicleSerializer(CompanyScopedSerializer):
    transporter_name = serializers.CharField(source="transporter.name", read_only=True, default="")
    transporter_gstin = serializers.CharField(source="transporter.transporter_id", read_only=True, default="")

    class Meta:
        model = Vehicle
        fields = ["id", "vehicle_no", "vehicle_type", "transporter", "transporter_name", "transporter_gstin",
                  "driver_name", "driver_mobile", "is_active"]

    def validate_vehicle_no(self, value):
        from .models import clean_vehicle_no

        return clean_vehicle_no(value)
