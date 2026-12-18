from decimal import ROUND_HALF_UP, Decimal

from django.db import transaction
from django.utils import timezone
from rest_framework import serializers

from apps.core.base import CompanyScopedSerializer
from apps.core.models import DocType, FinancialYear, NumberSeries

from .models import EWAY_BILL_LIMIT, GateEntry, GateEntryLine, JobWorkReceipt, JobWorkReceiptLine, NrgpChallan, NrgpLine


def _allocate(validated, doc_type, when):
    series = validated["series"]
    if series.doc_type != doc_type:
        raise serializers.ValidationError({"series": f"Choose a {DocType(doc_type).label.lower()} series."})
    fy = FinancialYear.for_date(validated["company"], when)
    fy.check_date(when)
    series = validated["series"] = NumberSeries.in_year(series, fy)
    validated["financial_year"] = fy
    validated["number"] = NumberSeries.allocate(series.pk, when)


class GateEntryLineSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(required=False)
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)
    uom = serializers.CharField(source="item.uom.code", read_only=True)
    order_number = serializers.SerializerMethodField()
    order_date = serializers.SerializerMethodField()
    received_qty = serializers.SerializerMethodField()
    # Where the item is put away by default, so a receipt can start from it.
    store_location = serializers.IntegerField(source="item.store_location_id", read_only=True, default=None)
    store_rack = serializers.CharField(source="item.store_rack.code", read_only=True, default="")

    class Meta:
        model = GateEntryLine
        fields = ["id", "line_no", "item", "item_code", "item_name", "uom", "order_line", "order_number", "order_date",
                  "po_line", "description", "challan_qty", "rate", "assessable_rate", "alt_qty", "alt_uom", "remarks",
                  "received_qty", "store_location", "store_rack"]
        read_only_fields = ["line_no"]

    def get_order_number(self, obj):
        if not obj.order_line_id:
            return ""
        order = obj.order_line.order
        return order.customer_po_no or order.number

    def get_order_date(self, obj):
        return obj.order_line.order.date if obj.order_line_id else None

    def get_received_qty(self, obj):
        total = sum(
            (l.received_qty for l in obj.receipt_lines.all() if l.receipt.status != JobWorkReceipt.Status.CANCELLED),
            start=0,
        )
        return str(total)

    def validate_challan_qty(self, value):
        if value <= 0:
            raise serializers.ValidationError("Challan quantity must be more than zero.")
        return value


class GateEntrySerializer(CompanyScopedSerializer):
    lines = GateEntryLineSerializer(many=True)
    party_code = serializers.CharField(source="party.code", read_only=True)
    party_name = serializers.CharField(source="party.name", read_only=True)
    entry_type_display = serializers.CharField(source="get_entry_type_display", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    series_code = serializers.CharField(source="series.code", read_only=True)
    total_challan_qty = serializers.SerializerMethodField()
    has_bill_copy = serializers.SerializerMethodField()
    has_legacy_bill_copy = serializers.SerializerMethodField()
    receipt = serializers.SerializerMethodField()

    class Meta:
        model = GateEntry
        fields = [
            "id", "series", "series_code", "number", "entry_at", "entry_type", "entry_type_display", "party",
            "party_code", "party_name", "shipping_at", "bill_no", "bill_date", "challan_no", "challan_date",
            "invoice_value", "delivery_mode", "transporter_name", "vehicle_no", "lr_no", "delivery_person",
            "contact_no", "eway_bill_no", "eway_bill_date", "no_eway_bill", "no_eway_bill_reason",
            "consignee", "lr_date", "driver_licence_no", "vehicle_insurance_no", "is_service", "original_invoice",
            "original_invoice_no", "original_invoice_date", "pdir_received", "packets", "package_type", "remarks",
            "status", "status_display", "cancel_reason", "total_challan_qty", "has_bill_copy", "has_legacy_bill_copy", "receipt", "lines",
            "created_at",
        ]
        read_only_fields = ["number", "status", "cancel_reason"]
        extra_kwargs = {"entry_at": {"required": False}}

    def get_total_challan_qty(self, obj):
        return str(sum((l.challan_qty for l in obj.lines.all()), start=0))

    def get_has_bill_copy(self, obj):
        return bool(obj.bill_copy) or obj.copies.exists()

    def get_has_legacy_bill_copy(self, obj):
        """An older bill copy kept read-only on the entry (see gate migration 0005)."""
        return bool(obj.bill_copy)

    def get_receipt(self, obj):
        r = next((r for r in obj.receipts.all() if r.status != JobWorkReceipt.Status.CANCELLED), None)
        return {"id": r.pk, "number": r.number, "status": r.status} if r else None

    def _order_rules(self, attrs, lines):
        """The legacy gate screen's order rules (ppGetPOvsGE and its save check), for every company.

        Customer order lines (job work): the order must still be open (CMC: authorised, line not closed); no date or
        quantity limit, as in CMC's F4 mode. Purchase-order lines: the PO is authorised and not closed, dated on or
        before the gate entry, still valid on that date, and the challan qty is not above the PO balance (PO qty less
        what other gate entries brought against the line); an open line (qty 0) has no limit.
        """
        from apps.purchase.models import PurchaseOrder
        from apps.sales.models import CustomerOrder

        when = attrs.get("entry_at") or (self.instance and self.instance.entry_at)
        day = timezone.localtime(when).date() if when else timezone.localdate()
        per_po_line = {}
        for line in lines:
            ol, pl = line.get("order_line"), line.get("po_line")
            if ol is not None and ol.order.status != CustomerOrder.Status.OPEN:
                raise serializers.ValidationError({"lines": f"Order {ol.order.number} is closed: its lines can't be picked."})
            if pl is None:
                continue
            po = pl.order
            if po.status != PurchaseOrder.Status.AUTHORISED:
                raise serializers.ValidationError({"lines": f"PO {po.number} is not authorised, or is closed."})
            if po.date > day:
                raise serializers.ValidationError({"lines": f"PO {po.number} is dated {po.date:%d-%m-%Y}, after this gate entry ({day:%d-%m-%Y})."})
            if po.valid_upto and po.valid_upto < day:
                raise serializers.ValidationError({"lines": f"PO {po.number} was valid up to {po.valid_upto:%d-%m-%Y}."})
            per_po_line[pl] = per_po_line.get(pl, Decimal(0)) + line["challan_qty"]
        _check_po_balances(per_po_line, self.instance)

    def validate(self, attrs):
        if self.instance is not None and self.instance.status != GateEntry.Status.OPEN:
            raise serializers.ValidationError("Only gate entries awaiting receipt can be changed.")
        attrs = super().validate(attrs)
        company = self.context["company"]
        party = attrs.get("party") or (self.instance and self.instance.party)
        lines = attrs.get("lines")
        if lines is not None and not lines:
            raise serializers.ValidationError({"lines": "Tick or add at least one item."})
        for line in lines or []:
            if line["item"].company_id != company.pk:
                raise serializers.ValidationError({"lines": "An item belongs to another company."})
            ol = line.get("order_line")
            if ol is not None:
                if ol.order.company_id != company.pk or ol.order.party_id != party.pk:
                    raise serializers.ValidationError({"lines": "An order line belongs to another party."})
                if ol.item_id != line["item"].pk:
                    raise serializers.ValidationError({"lines": "An order line is for a different item."})
            pl = line.get("po_line")
            if pl is not None:
                if pl.order.company_id != company.pk or pl.order.party_id != party.pk:
                    raise serializers.ValidationError({"lines": "A purchase order line belongs to another party."})
                if pl.item_id != line["item"].pk:
                    raise serializers.ValidationError({"lines": "A purchase order line is for a different item."})
            uom = line.get("alt_uom")
            if uom is not None and uom.company_id != company.pk:
                raise serializers.ValidationError({"lines": "A unit belongs to another company."})
        # Only after the lines are known to be this company's and party's, so a refusal never shows another's order.
        if lines is None and self.instance is not None:
            # A header-only change (the date, say) is checked against the lines already on the entry.
            self._order_rules(attrs, [{"order_line": l.order_line, "po_line": l.po_line, "challan_qty": l.challan_qty}
                                      for l in self.instance.lines.select_related("order_line__order", "po_line__order")])
        else:
            self._order_rules(attrs, lines or [])
        consignee = attrs.get("consignee")
        if consignee is not None and consignee.company_id != company.pk:
            raise serializers.ValidationError({"consignee": "This party belongs to another company."})
        invoice = attrs.get("original_invoice")
        if invoice is not None:
            if invoice.company_id != company.pk or invoice.party_id != party.pk:
                raise serializers.ValidationError({"original_invoice": "Choose an invoice of this party."})
            attrs["original_invoice_no"], attrs["original_invoice_date"] = invoice.number, invoice.date
        if self.instance is not None and self.instance.receipts.exclude(status=JobWorkReceipt.Status.CANCELLED).exists():
            raise serializers.ValidationError("A material receipt exists against this gate entry; it can no longer be changed.")
        # The same customer challan entered twice would double the parts shown as pending.
        get = lambda k: attrs.get(k, getattr(self.instance, k, None) if self.instance is not None else None)  # noqa: E731
        self._check_eway_bill(attrs, get)
        if get("challan_no") and get("entry_type") in (None, GateEntry.EntryType.JOB_WORK):
            same = GateEntry.objects.filter(company=company, party=party, challan_no__iexact=get("challan_no"),
                                            challan_date=get("challan_date")).exclude(status=GateEntry.Status.CANCELLED)
            if self.instance is not None:
                same = same.exclude(pk=self.instance.pk)
            if same.exists():
                raise serializers.ValidationError({"challan_no": f"Challan {get('challan_no')} of this party is already entered as gate entry {same.first().number}."})
        self._check_repeats(company, party, get)
        return attrs

    def _others(self, company):
        others = GateEntry.objects.filter(company=company).exclude(status=GateEntry.Status.CANCELLED)
        return others.exclude(pk=self.instance.pk) if self.instance is not None else others

    def _check_repeats(self, company, party, get):
        """An e-way bill covers one document, so its number can never be on two gate entries. A party's bill
        number is used once a financial year (old CMC rule, S3002)."""
        ewb_no = (get("eway_bill_no") or "").strip()
        if ewb_no:
            same = self._others(company).filter(eway_bill_no=ewb_no).first()
            if same is not None:
                raise serializers.ValidationError({"eway_bill_no": f"E-way bill {ewb_no} is already on gate entry {same.number}. One e-way bill covers one challan or bill."})
        bill_no = (get("bill_no") or "").strip()
        if bill_no and party is not None:
            when = timezone.localtime(get("entry_at") or timezone.now()).date()
            fy = FinancialYear.objects.filter(company=company, start_date__lte=when, end_date__gte=when).first()
            same = self._others(company).filter(party=party, bill_no__iexact=bill_no)
            if fy is not None:
                same = same.filter(financial_year=fy)
            same = same.first()
            if same is not None:
                raise serializers.ValidationError({"bill_no": f"Bill {bill_no} of this party is already entered as gate entry {same.number}."})

    def _check_eway_bill(self, attrs, get):
        """Old CMC rule (S3002): at EWAY_BILL_LIMIT or more the gate entry needs an e-way bill number. Staff
        used to type "NA" to get past it; here they tick "No e-way bill" and say why instead."""
        ewb_no = (get("eway_bill_no") or "").strip()
        if ewb_no and (len(ewb_no) != 12 or not ewb_no.isdigit()):
            raise serializers.ValidationError({"eway_bill_no": "An e-way bill number has 12 digits."})
        if get("is_service") and not ewb_no:
            attrs["no_eway_bill"], attrs["no_eway_bill_reason"] = False, ""
            return
        if get("no_eway_bill"):
            if ewb_no:
                raise serializers.ValidationError({"no_eway_bill": "Untick \"No e-way bill\" or clear the e-way bill number."})
            if not (get("no_eway_bill_reason") or "").strip():
                raise serializers.ValidationError({"no_eway_bill_reason": "Say why there is no e-way bill."})
            attrs["eway_bill_date"] = None
        else:
            attrs["no_eway_bill_reason"] = ""
            if not ewb_no and (get("invoice_value") or 0) >= EWAY_BILL_LIMIT:
                raise serializers.ValidationError({"eway_bill_no": f"Invoice value is ₹{EWAY_BILL_LIMIT:,} or more: enter the e-way bill number, or tick \"No e-way bill\" and give the reason."})

    @transaction.atomic
    def create(self, validated):
        lines = validated.pop("lines")
        validated.setdefault("entry_at", timezone.now())
        _allocate(validated, DocType.GATE_ENTRY, timezone.localtime(validated["entry_at"]).date())
        _lock_po_balances(lines, None)
        entry = GateEntry.objects.create(**validated)
        _save_lines(entry, lines)
        return entry

    @transaction.atomic
    def update(self, instance, validated):
        lines = validated.pop("lines", None)
        validated.pop("series", None)
        for key, value in validated.items():
            setattr(instance, key, value)
        instance.save()
        if lines is not None:
            _lock_po_balances(lines, instance)
            instance.lines.all().delete()
            _save_lines(instance, lines)
        return instance


def _check_po_balances(per_po_line, instance):
    """Challan qty per PO line not above its balance: PO qty less what other (not cancelled) gate entries brought."""
    for pl, qty in per_po_line.items():
        if pl.is_open_ended:
            continue
        others = pl.gate_lines.exclude(gate_entry__status=GateEntry.Status.CANCELLED)
        if instance is not None:
            others = others.exclude(gate_entry=instance)
        balance = pl.qty - sum((l.challan_qty for l in others), Decimal(0))
        if qty > balance:
            raise serializers.ValidationError({"lines": f"{pl.item.code}: Challan Qty. may not be greater than {balance.normalize():f} (balance on PO {pl.order.number})."})


def _lock_po_balances(lines, instance):
    """Inside the save's transaction: lock the PO lines (in id order) and check the balance again, so two gate
    entries saved at the same moment cannot both take the last of a PO line."""
    from apps.purchase.models import PurchaseOrderLine

    per_po_line = {}
    for line in lines:
        if line.get("po_line") is not None:
            per_po_line[line["po_line"].pk] = per_po_line.get(line["po_line"].pk, Decimal(0)) + line["challan_qty"]
    if not per_po_line:
        return
    locked = {pl.pk: pl for pl in PurchaseOrderLine.objects.select_for_update().filter(pk__in=per_po_line).order_by("pk")}
    _check_po_balances({locked[pk]: qty for pk, qty in per_po_line.items()}, instance)


def _save_lines(entry, lines):
    GateEntryLine.objects.bulk_create(
        GateEntryLine(
            gate_entry=entry, line_no=n,
            description=data.get("description") or data["item"].name,
            **{k: v for k, v in data.items() if k not in ("id", "description")},
        )
        for n, data in enumerate(lines, start=1)
    )


class ReceiptLineSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(required=False)
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)
    uom = serializers.CharField(source="item.uom.code", read_only=True)
    location_code = serializers.CharField(source="location.code", read_only=True)
    receive_type_display = serializers.CharField(source="get_receive_type_display", read_only=True)
    inspection_display = serializers.CharField(source="get_inspection_display", read_only=True)

    class Meta:
        model = JobWorkReceiptLine
        fields = ["id", "line_no", "gate_line", "item", "item_code", "item_name", "uom", "challan_qty", "received_qty",
                  "rejected_qty", "accepted_qty", "rate", "value", "receive_type", "receive_type_display", "inspection",
                  "inspection_display", "location", "location_code", "rack"]
        read_only_fields = ["line_no", "item", "challan_qty", "accepted_qty", "inspection"]
        # Left out, the store and rack come from the item master. Value left out: received qty x rate.
        extra_kwargs = {"location": {"required": False, "allow_null": True}, "value": {"required": False}}


class JobWorkReceiptSerializer(CompanyScopedSerializer):
    lines = ReceiptLineSerializer(many=True)
    party_code = serializers.CharField(source="party.code", read_only=True)
    party_name = serializers.CharField(source="party.name", read_only=True)
    gate_entry_number = serializers.CharField(source="gate_entry.number", read_only=True)
    gate_entry_at = serializers.DateTimeField(source="gate_entry.entry_at", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    series_code = serializers.CharField(source="series.code", read_only=True)
    authorised_by_name = serializers.CharField(source="authorised_by.display_username", read_only=True, default="")
    total_value = serializers.SerializerMethodField()

    class Meta:
        model = JobWorkReceipt
        fields = [
            "id", "series", "series_code", "number", "date", "gate_entry", "gate_entry_number", "gate_entry_at",
            "party", "party_code", "party_name", "challan_no", "challan_date", "f57_no", "f57_date", "rrgr_no",
            "rrgr_date", "road_permit_no", "total_cases", "rel_no", "transporter", "vehicle_no", "job_work",
            "job_work_type", "remarks", "status", "status_display", "authorised_by_name", "authorised_at", "cancel_reason",
            "total_value", "lines", "created_at",
        ]
        read_only_fields = ["number", "party", "status", "authorised_at", "cancel_reason"]

    def get_total_value(self, obj):
        return str(sum((l.value for l in obj.lines.all()), start=0))

    def validate_job_work_type(self, value):
        """Not said = normal job work, as CMC stamps "Normal Jobwork" on every receipt (JW_TYPE)."""
        return value or JobWorkReceipt.JobWorkType.NORMAL

    def validate(self, attrs):
        if self.instance is None and not attrs.get("job_work_type"):
            attrs["job_work_type"] = JobWorkReceipt.JobWorkType.NORMAL
        if self.instance is not None and self.instance.status != JobWorkReceipt.Status.DRAFT:
            raise serializers.ValidationError("Only receipts awaiting authorisation can be changed.")
        attrs = super().validate(attrs)
        company = self.context["company"]
        entry = attrs.get("gate_entry") or self.instance.gate_entry
        if self.instance is not None and "gate_entry" in attrs and attrs["gate_entry"] != self.instance.gate_entry:
            raise serializers.ValidationError({"gate_entry": "The gate entry of a receipt cannot be changed."})
        if entry.status == GateEntry.Status.CANCELLED:
            raise serializers.ValidationError({"gate_entry": "This gate entry is cancelled."})
        others = entry.receipts.exclude(status=JobWorkReceipt.Status.CANCELLED)
        if self.instance is not None:
            others = others.exclude(pk=self.instance.pk)
        if others.exists():
            raise serializers.ValidationError({"gate_entry": f"Receipt {others.first().number} already exists for this gate entry."})
        if entry.purchase_receipts.exclude(status="X").exists():
            raise serializers.ValidationError({"gate_entry": "A purchase material receipt already exists for this gate entry."})
        if entry.entry_type != GateEntry.EntryType.JOB_WORK:
            raise serializers.ValidationError({"gate_entry": "This gate entry is not a job work challan."})
        gate_lines = {l.pk: l for l in entry.lines.all()}
        seen = set()
        for line in attrs.get("lines", []):
            gl = gate_lines.get(line["gate_line"].pk if line.get("gate_line") else None)
            if gl is None:
                raise serializers.ValidationError({"lines": "Every line must come from the gate entry."})
            if gl.pk in seen:
                raise serializers.ValidationError({"lines": f"{gl.item.code} is entered twice. Put the whole quantity on one line."})
            seen.add(gl.pk)
            if line.get("rejected_qty", 0) < 0 or Decimal(line.get("rate") or 0) < 0 or Decimal(line.get("value") or 0) < 0:
                raise serializers.ValidationError({"lines": f"{gl.item.code}: rejected quantity, rate and value cannot be negative."})
            # Legacy rule for every company (CMC "Define atleast one from Rate or Value"): a line that arrived must carry
            # a value, typed as a rate (value = received x rate) or as the value itself with the rate left at 0.
            if line["received_qty"] > 0 and Decimal(line.get("rate") or 0) <= 0 and Decimal(line.get("value") or 0) <= 0:
                raise serializers.ValidationError({"lines": f"{gl.item.code}: enter the rate or the value; the value can't be 0."})
            if line["received_qty"] > gl.challan_qty:
                raise serializers.ValidationError({"lines": f"{gl.item.code}: received quantity is more than the challan quantity."})
            if line.get("rejected_qty", 0) > line["received_qty"]:
                raise serializers.ValidationError({"lines": f"{gl.item.code}: rejected quantity is more than received."})
            # Store and rack: as given, else the item's own (legacy JITEM.L_CODE / RACK_CODE).
            item = gl.item
            if line.get("location") is None:
                line["location"] = item.store_location
                if not line.get("rack") and item.store_rack_id:
                    line["rack"] = item.store_rack.code
            if line["location"] is None:
                raise serializers.ValidationError({"lines": f"{item.code}: pick the store (or set one on the item)."})
            if line["location"].company_id != company.pk:
                raise serializers.ValidationError({"lines": "A location belongs to another company."})
            racks = {r.code for r in line["location"].racks.filter(is_active=True)}
            if racks and line.get("rack", "") not in racks:
                raise serializers.ValidationError(
                    {"lines": f"{item.code}: pick a rack of store {line['location'].code} ({', '.join(sorted(racks))})."}
                )
        # F57: where the company asks for it (legacy rule), the principal's own challan number is typed and is
        # digits only; otherwise a blank one is taken from the challan number on saving.
        if company.f57_mandatory:
            f57 = (attrs.get("f57_no", getattr(self.instance, "f57_no", "")) or "").strip()
            if not f57:
                raise serializers.ValidationError({"f57_no": "Enter the F57 no. from the principal's challan."})
            if not f57.isdigit():
                raise serializers.ValidationError({"f57_no": "The F57 no. is a number: digits only."})
            attrs["f57_no"] = f57
        # Series set to "no back date": a new receipt can't be dated before the latest one in it.
        series = attrs.get("series") if self.instance is None else self.instance.series
        when = attrs.get("date") or getattr(self.instance, "date", None)
        if series is not None and series.no_back_date and when:
            later = JobWorkReceipt.objects.filter(series=series, date__gt=when).exclude(status=JobWorkReceipt.Status.CANCELLED)
            if self.instance is not None:
                later = later.exclude(pk=self.instance.pk)
            last = later.order_by("-date").values_list("date", flat=True).first()
            if last:
                raise serializers.ValidationError(
                    {"date": f"Series {series.code} doesn't allow back dates: the latest receipt is dated {last:%d-%m-%Y}."}
                )
        return attrs

    @transaction.atomic
    def create(self, validated):
        lines = validated.pop("lines")
        entry = validated["gate_entry"]
        validated["party"] = entry.party
        for field in ("challan_no", "challan_date", "vehicle_no"):
            if not validated.get(field):
                validated[field] = getattr(entry, field)
        if not validated.get("transporter"):
            validated["transporter"] = entry.transporter_name
        if not validated.get("f57_no"):
            validated["f57_no"], validated["f57_date"] = entry.challan_no, entry.challan_date
        _allocate(validated, DocType.JOB_WORK_RECEIPT, validated["date"])
        receipt = JobWorkReceipt.objects.create(**validated)
        _save_receipt_lines(receipt, lines)
        return receipt

    @transaction.atomic
    def update(self, instance, validated):
        lines = validated.pop("lines", None)
        validated.pop("series", None)
        for key, value in validated.items():
            setattr(instance, key, value)
        instance.financial_year = FinancialYear.for_date(instance.company, instance.date)
        instance.financial_year.check_date(instance.date)
        instance.save()
        if lines is not None:
            instance.lines.all().delete()
            _save_receipt_lines(instance, lines)
        return instance


def receipt_line_rate_value(received_qty, challan_qty, rate, value):
    """Rate and value of a job work receipt line, as CMC works them out.

    CMC is value-first: the value is typed from the customer's challan and the rate is that value over the
    received quantity, rounded to paise (MRMAS RATE = round(A_VAL / R_QTY, 2) on every line since Apr-2025; the
    challan quantity when nothing was received). A typed value always stands. A typed rate with no value gives
    value = received x rate. Both typed: both kept."""
    rate = Decimal(rate or 0)
    value = Decimal(value or 0)
    if value > 0:
        if rate <= 0:
            qty = Decimal(received_qty or 0) or Decimal(challan_qty or 0)
            rate = (value / qty).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) if qty else Decimal(0)
    else:
        value = Decimal(received_qty or 0) * rate
    return rate, value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _save_receipt_lines(receipt, lines):
    rows = []
    for n, data in enumerate(lines, start=1):
        gl = data["gate_line"]
        rate, value = receipt_line_rate_value(data["received_qty"], gl.challan_qty, data.get("rate"), data.get("value"))
        rejected = data.get("rejected_qty") or 0
        needs_qc = gl.item.needs_inspection and data["received_qty"] > 0
        rows.append(JobWorkReceiptLine(
            receipt=receipt, line_no=n, gate_line=gl, item=gl.item, challan_qty=gl.challan_qty,
            received_qty=data["received_qty"], rejected_qty=rejected, accepted_qty=data["received_qty"] - rejected, rate=rate,
            value=value,
            receive_type=data.get("receive_type") or JobWorkReceiptLine.ReceiveType.NORMAL,
            inspection=JobWorkReceiptLine.Inspection.PENDING if needs_qc else JobWorkReceiptLine.Inspection.OK,
            location=data["location"], rack=data.get("rack", ""),
        ))
    JobWorkReceiptLine.objects.bulk_create(rows)


# ---------------------------------------------------------------------------------------------------- NRGP challan

class NrgpLineSerializer(serializers.ModelSerializer):
    item_code = serializers.CharField(source="item.code", read_only=True)
    item_name = serializers.CharField(source="item.name", read_only=True)
    uom = serializers.CharField(source="item.uom.code", read_only=True, default="")
    receipt = serializers.IntegerField(source="receipt_line.receipt_id", read_only=True, default=None)
    receipt_number = serializers.CharField(source="receipt_line.receipt.number", read_only=True, default="")
    receipt_date = serializers.DateField(source="receipt_line.receipt.date", read_only=True, default=None)
    challan_no = serializers.CharField(source="receipt_line.receipt.challan_no", read_only=True, default="")
    location_code = serializers.CharField(source="receipt_line.location.code", read_only=True, default="")
    rate = serializers.DecimalField(max_digits=16, decimal_places=5, required=False)
    gst_rate = serializers.DecimalField(max_digits=5, decimal_places=2, required=False, allow_null=True,
                                       help_text="Leave out to take the item's HSN rate on the challan date")
    # The rate starts as the receipt's; a line whose rate was changed by hand shows the receipt's rate beside it.
    receipt_rate = serializers.SerializerMethodField()

    def get_receipt_rate(self, obj):
        from .services import nrgp_unit_value

        return str(nrgp_unit_value(obj.receipt_line)) if obj.receipt_line_id else None

    class Meta:
        model = NrgpLine
        fields = ["id", "line_no", "receipt_line", "receipt", "receipt_number", "receipt_date", "challan_no", "source_challan_no",
                  "source_challan_date", "location_code", "item", "item_code", "item_name", "uom", "hsn_code", "qty", "rate",
                  "value", "gst_rate", "cgst_amount", "sgst_amount", "igst_amount", "order_line", "receipt_rate"]
        read_only_fields = ["id", "line_no", "item", "value", "order_line", "hsn_code", "cgst_amount", "sgst_amount",
                            "igst_amount", "source_challan_no", "source_challan_date"]
        # Lines made on the screen always come from one of the customer's challan lines.
        extra_kwargs = {"receipt_line": {"required": True, "allow_null": False}}

    def validate_qty(self, value):
        if value <= 0:
            raise serializers.ValidationError("Quantity must be more than zero.")
        return value

    def validate_rate(self, value):
        # 0 is allowed (a part sent back with no value given); a negative value is not.
        if value is not None and value < 0:
            raise serializers.ValidationError("Rate cannot be negative; give 0 if the part has no value.")
        return value

    def validate_gst_rate(self, value):
        from apps.masters.models import GST_RATES

        if value is not None and value not in GST_RATES:
            raise serializers.ValidationError(f"GST rate must be one of {', '.join(str(r) for r in GST_RATES)}.")
        return value


class NrgpChallanSerializer(CompanyScopedSerializer):
    lines = NrgpLineSerializer(many=True)
    party_code = serializers.CharField(source="party.code", read_only=True)
    party_name = serializers.CharField(source="party.name", read_only=True)
    party_gstin = serializers.CharField(source="party.gstin", read_only=True)
    invoice_number = serializers.CharField(source="invoice.number", read_only=True, default="")
    reason_display = serializers.CharField(source="get_reason_display", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    total_qty = serializers.SerializerMethodField()
    total_with_tax = serializers.DecimalField(max_digits=16, decimal_places=2, read_only=True)
    eway_bill_limit = serializers.SerializerMethodField()

    class Meta:
        model = NrgpChallan
        fields = ["id", "series", "number", "date", "party", "party_code", "party_name", "party_gstin", "consignee", "invoice",
                  "invoice_number", "reason", "reason_display", "vehicle_no", "driver_name", "packages", "packing_note", "gross_weight_kg", "removal_at", "doc_through", "gst_rate",
                  "value", "cgst_amount", "sgst_amount", "igst_amount", "total_with_tax", "remarks", "status", "status_display",
                  "posted_at", "cancel_reason", "total_qty", "eway_bill_limit", "vendor_code", "created_at", "lines"]
        read_only_fields = ["number", "value", "cgst_amount", "sgst_amount", "igst_amount", "status", "posted_at", "cancel_reason",
                            "vendor_code", "created_at"]

    def get_total_qty(self, obj):
        return str(sum((l.qty for l in obj.lines.all()), start=Decimal(0)))

    def get_eway_bill_limit(self, obj):
        return EWAY_BILL_LIMIT

    def validate(self, attrs):
        if self.instance is not None and self.instance.status != NrgpChallan.Status.DRAFT:
            raise serializers.ValidationError("Posted or cancelled challans cannot be changed.")
        attrs = super().validate(attrs)
        company = self.context["company"]
        party = attrs.get("party") or (self.instance.party if self.instance else None)
        if party is None or party.company_id != company.pk:
            raise serializers.ValidationError({"party": "Choose a customer of this company."})
        if self.instance is not None and "party" in attrs and attrs["party"].pk != self.instance.party_id:
            raise serializers.ValidationError({"party": "The customer can't be changed. Delete this draft and start again."})
        consignee = attrs.get("consignee")
        if consignee is not None and consignee.party_id != party.pk:
            raise serializers.ValidationError({"consignee": "Choose one of this customer's addresses."})
        invoice = attrs.get("invoice")
        if invoice is not None and (invoice.company_id != company.pk or invoice.party_id != party.pk):
            raise serializers.ValidationError({"invoice": "Choose a bill of this customer."})
        lines = attrs.get("lines")
        if lines is not None and not lines:
            raise serializers.ValidationError({"lines": "Add at least one line."})
        for n, line in enumerate(lines or [], start=1):
            rl = line["receipt_line"]
            if rl.receipt.company_id != company.pk or rl.receipt.party_id != party.pk:
                raise serializers.ValidationError({"lines": f"Line {n}: that challan line is not this customer's."})
            if rl.receipt.status != JobWorkReceipt.Status.AUTHORISED:
                raise serializers.ValidationError({"lines": f"Line {n}: receipt {rl.receipt.number} is not authorised yet."})
        return attrs

    def _lines(self, challan, lines):
        from .services import nrgp_line_tax, nrgp_unit_value

        challan.lines.all().delete()
        out = []
        for n, data in enumerate(lines, start=1):
            rl = data["receipt_line"]
            hsn_code, gst_rate = nrgp_line_tax(rl.item, challan.date, challan.gst_rate)
            if data.get("gst_rate") is not None:
                gst_rate = data["gst_rate"]
            out.append(NrgpLine(
                challan=challan, line_no=n, receipt_line=rl, item_id=rl.item_id, qty=data["qty"], rate=data.get("rate", nrgp_unit_value(rl)),
                hsn_code=hsn_code, gst_rate=gst_rate, order_line_id=rl.gate_line.order_line_id if rl.gate_line_id else None,
            ))
        NrgpLine.objects.bulk_create(out)

    @transaction.atomic
    def create(self, validated):
        from .services import recalculate_nrgp

        lines = validated.pop("lines")
        _allocate(validated, DocType.NRGP, validated["date"])
        challan = NrgpChallan.objects.create(**validated)
        self._lines(challan, lines)
        recalculate_nrgp(challan)
        return challan

    @transaction.atomic
    def update(self, instance, validated):
        from .services import recalculate_nrgp

        lines = validated.pop("lines", None)
        validated.pop("series", None)
        for key, value in validated.items():
            setattr(instance, key, value)
        fy = FinancialYear.for_date(instance.company, instance.date)
        if fy.pk != instance.financial_year_id:
            raise serializers.ValidationError({"date": f"Keep the date within financial year {instance.financial_year.name}."})
        instance.save()
        if lines is not None:
            self._lines(instance, lines)
        recalculate_nrgp(instance)
        return instance
