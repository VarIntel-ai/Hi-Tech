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
from apps.core.tenancy import OrgStamped


# Invoice value at which a gate entry needs an e-way bill number or a "no e-way bill" reason (old CMC rule, S3002).
EWAY_BILL_LIMIT = 50000


class GateEntry(OrgStamped):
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
    # Material came without an e-way bill (for example on a job work challan). Asked for when the invoice value is at
    # or above EWAY_BILL_LIMIT and no e-way bill number is entered; the reason says why.
    no_eway_bill = models.BooleanField(default=False)
    no_eway_bill_reason = models.CharField(max_length=100, blank=True)
    # Fields other CMC clients fill in (S3002); High Tech leaves them empty.
    consignee = models.ForeignKey(
        "masters.Party", null=True, blank=True, on_delete=models.PROTECT, related_name="+",
        help_text="Party the goods are shipped for, when not the sender",
    )
    lr_date = models.DateField(null=True, blank=True, help_text="Date of the LR / docket")
    driver_licence_no = models.CharField(max_length=50, blank=True)
    vehicle_insurance_no = models.CharField(max_length=50, blank=True)
    is_service = models.BooleanField(default=False, help_text="Goods in for service: no e-way bill needed")
    original_invoice = models.ForeignKey(
        "sales.SalesInvoice", null=True, blank=True, on_delete=models.PROTECT, related_name="+",
        help_text="Our sales invoice a sale return comes back against",
    )
    original_invoice_no = models.CharField(max_length=50, blank=True)
    original_invoice_date = models.DateField(null=True, blank=True)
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


class GateEntryLine(OrgStamped):
    gate_entry = models.ForeignKey(GateEntry, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    order_line = models.ForeignKey(
        "sales.CustomerOrderLine", null=True, blank=True, on_delete=models.PROTECT, related_name="gate_lines",
        help_text="Customer job work order line this material is sent against",
    )
    po_line = models.ForeignKey(
        "purchase.PurchaseOrderLine", null=True, blank=True, on_delete=models.PROTECT, related_name="gate_lines",
        help_text="Our purchase order line this material is supplied against",
    )
    description = models.CharField(max_length=300, blank=True)
    challan_qty = models.DecimalField(max_digits=14, decimal_places=3, validators=[MinValueValidator(0)])
    rate = models.DecimalField(max_digits=14, decimal_places=4, default=0, validators=[MinValueValidator(0)])
    assessable_rate = models.DecimalField(max_digits=14, decimal_places=4, default=0, validators=[MinValueValidator(0)])
    alt_qty = models.DecimalField(max_digits=14, decimal_places=3, default=0, validators=[MinValueValidator(0)],
                                  help_text="Quantity in a second unit, e.g. kg next to pieces")
    alt_uom = models.ForeignKey("masters.Uom", null=True, blank=True, on_delete=models.PROTECT, related_name="+")
    remarks = models.CharField(max_length=200, blank=True)

    class Meta:
        ordering = ["line_no"]


class JobWorkReceipt(OrgStamped):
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
    class JobWorkType(models.TextChoices):
        NORMAL = "N", "Normal job work"
        CAPITAL = "C", "Capital job work"

    job_work = models.CharField(max_length=100, blank=True, help_text="Process, e.g. anodizing, powder coating")
    job_work_type = models.CharField(max_length=1, choices=JobWorkType.choices, blank=True,
                                     help_text="Legacy JW_TYPE: capital goods sent for job work are tracked apart")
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


class JobWorkReceiptLine(OrgStamped):
    class ReceiveType(models.TextChoices):
        NORMAL = "N", "Normal"
        REWORK = "R", "Rework"

    class Inspection(models.TextChoices):
        OK = "OK", "OK (no inspection needed)"
        PENDING = "P", "Awaiting inspection"

    receipt = models.ForeignKey(JobWorkReceipt, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    gate_line = models.ForeignKey(GateEntryLine, null=True, blank=True, on_delete=models.PROTECT, related_name="receipt_lines")
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    challan_qty = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    received_qty = models.DecimalField(max_digits=14, decimal_places=3, validators=[MinValueValidator(0)])
    rejected_qty = models.DecimalField(
        max_digits=14, decimal_places=3, default=0, help_text="Rejected or scrapped against this challan"
    )
    accepted_qty = models.DecimalField(max_digits=14, decimal_places=3, default=0, help_text="Received less rejected; this is what enters stock")
    rate = models.DecimalField(max_digits=14, decimal_places=4, default=0, help_text="Value per unit of the customer's parts, as on their challan")
    value = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    receive_type = models.CharField(max_length=1, choices=ReceiveType.choices, default=ReceiveType.NORMAL,
                                    help_text="Rework: parts the customer sent back to be redone (legacy P_TYPE)")
    inspection = models.CharField(max_length=2, choices=Inspection.choices, default=Inspection.OK,
                                  help_text="Set on saving from the item's 'needs inspection' (legacy QC_DONE / INS_STS)")
    location = models.ForeignKey("masters.Location", on_delete=models.PROTECT)
    rack = models.CharField(max_length=20, blank=True)

    class Meta:
        ordering = ["line_no"]


class GateCopy(OrgStamped):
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


class NrgpChallan(OrgStamped):
    """NRGP challan (legacy "Non Returnable Gate Pass", series NG, S5050): the customer's own goods going back
    without a bill, mostly empty bins and rework / rejected parts. Each line knocks a quantity off one job work
    receipt line, like a job work invoice does, so the pending challan balance falls. Most go out on the same
    truck as a job work bill (`invoice`). Value and GST are shown on the print but not charged."""

    class Reason(models.TextChoices):
        BINS = "BIN", "Empty bins return"
        REWORK = "RWK", "Re-work return"
        REJECTION = "REJ", "Rejection return"
        AS_IS = "ASIS", "As-is return"
        OTHER = "OTH", "Other"

    class Status(models.TextChoices):
        DRAFT = "D", "Draft"
        POSTED = "P", "Posted"
        CANCELLED = "X", "Cancelled"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    financial_year = models.ForeignKey(FinancialYear, on_delete=models.PROTECT)
    series = models.ForeignKey(NumberSeries, on_delete=models.PROTECT)
    number = models.CharField(max_length=16)
    date = models.DateField()
    party = models.ForeignKey("masters.Party", on_delete=models.PROTECT, related_name="nrgp_challans")
    consignee = models.ForeignKey("masters.PartyAddress", null=True, blank=True, on_delete=models.PROTECT, related_name="+",
                                  help_text="Another address of the customer the goods go to (legacy CONS_CODE)")
    invoice = models.ForeignKey("sales.SalesInvoice", null=True, blank=True, on_delete=models.PROTECT, related_name="nrgp_challans",
                                help_text="The job work bill these goods travel with")
    reason = models.CharField(max_length=4, choices=Reason.choices, default=Reason.BINS)
    vehicle_no = models.CharField(max_length=15, blank=True)
    driver_name = models.CharField(max_length=60, blank=True)
    packages = models.PositiveIntegerField(default=0)
    packing_note = models.CharField(max_length=40, blank=True, help_text="Packing as printed, e.g. '13 BIN' (legacy GPMAS.PACKING)")
    gross_weight_kg = models.DecimalField(max_digits=12, decimal_places=3, default=0, help_text="Legacy GPMAS.WEIGHT")
    removal_at = models.DateTimeField(null=True, blank=True, help_text="Date and time the goods leave")
    # Our vendor code in the customer's books (CMC GPMAS.V_CODE), kept as it was when the challan was posted.
    vendor_code = models.CharField(max_length=30, blank=True)
    doc_through = models.CharField(max_length=100, blank=True, help_text="Documents through, as typed (legacy DOCU_T); a new document starts with the last one's value")
    gst_rate = models.DecimalField(max_digits=5, decimal_places=2, default=18,
                                   help_text="GST rate for a line whose item's HSN has no rate on the challan date; each line "
                                             "carries its own rate (shown on the challan, not charged)")
    value = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    cgst_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    sgst_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    igst_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    remarks = models.CharField(max_length=300, blank=True)
    status = models.CharField(max_length=1, choices=Status.choices, default=Status.DRAFT)
    posted_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    posted_at = models.DateTimeField(null=True, blank=True)
    cancel_reason = models.CharField(max_length=200, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-date", "-id"]
        unique_together = [("company", "financial_year", "number")]
        indexes = [models.Index(fields=["company", "date"])]
        permissions = [("post_nrgpchallan", "Can post NRGP challan"), ("cancel_nrgpchallan", "Can cancel NRGP challan")]

    def __str__(self):
        return f"NRGP challan {self.number}"

    @property
    def total_with_tax(self):
        return self.value + self.cgst_amount + self.sgst_amount + self.igst_amount


class NrgpLine(OrgStamped):
    """One part going back. GST is worked out per line, as CMC does (GPDATA SED_AMT / SHE_AMT / BED_AMT): each part
    at its own rate, so one challan can carry 12% and 18% lines.

    `receipt_line` is the customer challan line the goods came in on. It is empty only for lines loaded from CMC whose
    receipt is older than the app's data (before Apr-2025); those keep the customer's challan number and date here."""

    challan = models.ForeignKey(NrgpChallan, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    receipt_line = models.ForeignKey(JobWorkReceiptLine, null=True, blank=True, on_delete=models.PROTECT, related_name="nrgp_lines",
                                     help_text="The customer challan line these goods came in on")
    source_challan_no = models.CharField(max_length=30, blank=True,
                                         help_text="Customer challan (F57) no. when the receipt is not in the app")
    source_challan_date = models.DateField(null=True, blank=True)
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    qty = models.DecimalField(max_digits=14, decimal_places=3, validators=[MinValueValidator(0)])
    rate = models.DecimalField(max_digits=16, decimal_places=5, default=0,
                               help_text="Value per unit from the customer's challan, to 5 decimals as CMC (GPDATA.O_RATE)")
    value = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    hsn_code = models.CharField(max_length=8, blank=True)
    gst_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    cgst_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    sgst_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    igst_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    order_line = models.ForeignKey("sales.CustomerOrderLine", null=True, blank=True, on_delete=models.PROTECT, related_name="+")

    class Meta:
        ordering = ["line_no"]
