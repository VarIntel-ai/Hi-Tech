"""Gate inward entry and job work material receipt.

Legacy mapping (CMC ERP V5, Material Management → GATE / Job Work):
- "Gate Inward Entry" (GEMAS, series GE) → GateEntry / GateEntryLine
- "Material Receipt Job Work" (series JR) and its authorisation → JobWorkReceipt / Line
- "Pending Challan Report" (party and item wise F57 pending) → apps.gate.reports

Flow: material arrives at the gate → the guard records a gate entry against
the party's challan, ticking the open order lines it covers → stores records
the job work receipt against that gate entry with received quantities,
location and rack → an authorised user approves it, which brings the material
into stock → dispatches on sales invoices reduce the pending balance per challan.
"""

from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models

from apps.core.models import Company, FinancialYear, NumberSeries


class GateEntry(models.Model):
    class EntryType(models.TextChoices):
        PURCHASE = "PUR", "Purchase"
        RETURNABLE = "RET", "Returnable receipt"
        SALE_RETURN = "SRT", "Sale return"
        JOB_WORK = "JOB", "Job work challan"
        WARRANTY = "WAR", "Warranty"
        CONSUMABLE = "CON", "Consumable"
        WARRANTY_RETURN = "WRT", "Warranty return"
        NRGP = "NRG", "NRGP (non-returnable)"

    class DeliveryMode(models.TextChoices):
        BY_HAND = "HAND", "By hand"
        TRANSPORTER = "TRANS", "Transporter"
        COURIER = "COUR", "Courier"

    class Status(models.TextChoices):
        OPEN = "O", "Awaiting receipt"
        RECEIVED = "R", "Received"
        CANCELLED = "X", "Cancelled"

    class PackageType(models.TextChoices):
        BOX = "BOX", "Box"
        BAG = "BAG", "Bag"
        CRATE = "CRT", "Crate / bin"
        DRUM = "DRM", "Drum"
        PALLET = "PLT", "Pallet"
        BUNDLE = "BDL", "Bundle"
        LOOSE = "LSE", "Loose"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    financial_year = models.ForeignKey(FinancialYear, on_delete=models.PROTECT)
    series = models.ForeignKey(NumberSeries, on_delete=models.PROTECT)
    number = models.CharField(max_length=16)
    entry_at = models.DateTimeField(help_text="Date and time the material reached the gate")
    entry_type = models.CharField(max_length=3, choices=EntryType.choices, default=EntryType.JOB_WORK)
    party = models.ForeignKey("masters.Party", on_delete=models.PROTECT, related_name="gate_entries")
    shipping_at = models.CharField(max_length=100, blank=True)
    bill_no = models.CharField(max_length=30, blank=True)
    bill_date = models.DateField(null=True, blank=True)
    challan_no = models.CharField(max_length=30, blank=True)
    challan_date = models.DateField(null=True, blank=True)
    invoice_value = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    delivery_mode = models.CharField(max_length=5, choices=DeliveryMode.choices, default=DeliveryMode.BY_HAND)
    transporter_name = models.CharField(max_length=100, blank=True)
    vehicle_no = models.CharField(max_length=15, blank=True)
    lr_no = models.CharField(max_length=30, blank=True, help_text="LR / docket / courier no.")
    delivery_person = models.CharField(max_length=100, blank=True)
    contact_no = models.CharField(max_length=20, blank=True)
    eway_bill_no = models.CharField(max_length=12, blank=True)
    eway_bill_date = models.DateField(null=True, blank=True)
    pdir_received = models.BooleanField(default=False, help_text="Pre-dispatch inspection report received")
    packets = models.PositiveIntegerField(default=0)
    package_type = models.CharField(max_length=3, choices=PackageType.choices, blank=True)
    remarks = models.CharField(max_length=300, blank=True)
    bill_copy = models.FileField(upload_to="gate/bill-copies/%Y/%m/", blank=True)
    # Content fingerprint of an older bill copy kept on this entry because the same file is a GateCopy elsewhere
    # (gate migration 0005). Uploads check it too, so that file can never be held twice.
    bill_copy_sha256 = models.CharField(max_length=64, blank=True, db_index=True)
    status = models.CharField(max_length=1, choices=Status.choices, default=Status.OPEN)
    cancel_reason = models.CharField(max_length=200, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-entry_at", "-id"]
        unique_together = [("company", "financial_year", "number")]
        verbose_name_plural = "gate entries"
        permissions = [("cancel_gateentry", "Can cancel gate entry")]

    def __str__(self):
        return f"Gate entry {self.number}"


class GateEntryLine(models.Model):
    gate_entry = models.ForeignKey(GateEntry, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    order_line = models.ForeignKey(
        "sales.CustomerOrderLine", null=True, blank=True, on_delete=models.PROTECT, related_name="gate_lines",
        help_text="Customer job work order line this material is sent against",
    )
    description = models.CharField(max_length=300, blank=True)
    challan_qty = models.DecimalField(max_digits=14, decimal_places=3, validators=[MinValueValidator(0)])
    remarks = models.CharField(max_length=200, blank=True)

    class Meta:
        ordering = ["line_no"]


class JobWorkReceipt(models.Model):
    class Status(models.TextChoices):
        DRAFT = "D", "Awaiting authorisation"
        AUTHORISED = "A", "Authorised"
        CANCELLED = "X", "Cancelled"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    financial_year = models.ForeignKey(FinancialYear, on_delete=models.PROTECT)
    series = models.ForeignKey(NumberSeries, on_delete=models.PROTECT)
    number = models.CharField(max_length=16)
    date = models.DateField()
    gate_entry = models.ForeignKey(GateEntry, on_delete=models.PROTECT, related_name="receipts")
    party = models.ForeignKey("masters.Party", on_delete=models.PROTECT, related_name="job_work_receipts")
    challan_no = models.CharField(max_length=30, blank=True)
    challan_date = models.DateField(null=True, blank=True)
    f57_no = models.CharField(max_length=30, blank=True, help_text="Principal's job work challan (ITC-04) number")
    f57_date = models.DateField(null=True, blank=True)
    rrgr_no = models.CharField(max_length=30, blank=True)
    rrgr_date = models.DateField(null=True, blank=True)
    road_permit_no = models.CharField(max_length=30, blank=True)
    total_cases = models.PositiveIntegerField(default=0)
    rel_no = models.CharField(max_length=30, blank=True)
    transporter = models.CharField(max_length=100, blank=True)
    vehicle_no = models.CharField(max_length=15, blank=True)
    job_work = models.CharField(max_length=100, blank=True, help_text="Process, e.g. anodizing, powder coating")
    remarks = models.CharField(max_length=300, blank=True)
    status = models.CharField(max_length=1, choices=Status.choices, default=Status.DRAFT)
    authorised_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    authorised_at = models.DateTimeField(null=True, blank=True)
    cancel_reason = models.CharField(max_length=200, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-date", "-id"]
        unique_together = [("company", "financial_year", "number")]
        permissions = [
            ("authorise_jobworkreceipt", "Can authorise job work receipt"),
            ("cancel_jobworkreceipt", "Can cancel job work receipt"),
        ]

    def __str__(self):
        return f"Job work receipt {self.number}"


class JobWorkReceiptLine(models.Model):
    receipt = models.ForeignKey(JobWorkReceipt, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    gate_line = models.ForeignKey(GateEntryLine, null=True, blank=True, on_delete=models.PROTECT, related_name="receipt_lines")
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    challan_qty = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    received_qty = models.DecimalField(max_digits=14, decimal_places=3, validators=[MinValueValidator(0)])
    rejected_qty = models.DecimalField(
        max_digits=14, decimal_places=3, default=0, help_text="Rejected or scrapped against this challan"
    )
    rate = models.DecimalField(max_digits=14, decimal_places=4, default=0, help_text="Value per unit of the customer's parts, as on their challan")
    value = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    location = models.ForeignKey("masters.Location", on_delete=models.PROTECT)
    rack = models.CharField(max_length=20, blank=True)

    class Meta:
        ordering = ["line_no"]


class GateCopy(models.Model):
    """A scanned copy or photo of a challan or bill (PDF, JPG or PNG).

    Uploads wait in the company's photo tray (entry empty) until someone attaches them to a gate entry; once attached a
    copy never goes back to the tray, even if that entry is later cancelled. The same file (by its SHA-256) can be held
    only once per company, so one photo can never be attached to two challans.
    """

    company = models.ForeignKey(Company, on_delete=models.PROTECT, related_name="+")
    entry = models.ForeignKey(GateEntry, null=True, blank=True, on_delete=models.PROTECT, related_name="copies")
    file = models.FileField(upload_to="gate/copies/%Y/%m/")
    name = models.CharField(max_length=200)
    size = models.PositiveIntegerField(default=0)
    sha256 = models.CharField(max_length=64)
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    uploaded_at = models.DateTimeField(auto_now_add=True)
    attached_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-uploaded_at", "-id"]
        constraints = [models.UniqueConstraint(fields=["company", "sha256"], name="gate_copy_once_per_company")]

    def __str__(self):
        return self.name
