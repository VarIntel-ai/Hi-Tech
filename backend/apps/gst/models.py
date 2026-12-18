"""E-invoice (IRN) and e-way bill tracking (legacy EINVOICING table).

Each posted B2B/SEZ/export invoice or note gets one EInvoice row. The
automation worker picks up PENDING rows, calls the GST provider and records
the IRN, acknowledgement and signed QR code.
"""

from django.conf import settings
from django.db import models
from django.utils import timezone

from apps.core.models import Company
from apps.core.tenancy import OrgStamped


class EInvoice(OrgStamped):
    class Status(models.TextChoices):
        PENDING = "PENDING", "Pending"
        GENERATED = "GENERATED", "Generated"
        FAILED = "FAILED", "Failed"
        CANCELLED = "CANCELLED", "Cancelled"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    invoice = models.OneToOneField(
        "sales.SalesInvoice", null=True, blank=True, on_delete=models.PROTECT, related_name="einvoice"
    )
    note = models.OneToOneField("sales.SalesNote", null=True, blank=True, on_delete=models.PROTECT, related_name="einvoice")
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.PENDING)
    irn = models.CharField(max_length=64, blank=True)
    ack_no = models.CharField(max_length=20, blank=True)
    ack_date = models.DateTimeField(null=True, blank=True)
    signed_qr = models.TextField(blank=True)
    ewb_no = models.CharField(max_length=12, blank=True)
    ewb_date = models.DateTimeField(null=True, blank=True)
    ewb_valid_until = models.DateTimeField(null=True, blank=True)
    ewb_vehicle_no = models.CharField(max_length=20, blank=True)
    ewb_cancelled_at = models.DateTimeField(null=True, blank=True)
    request_payload = models.JSONField(default=dict, blank=True)
    response = models.JSONField(default=dict, blank=True)
    error = models.TextField(blank=True)
    attempts = models.PositiveSmallIntegerField(default=0)
    next_attempt_at = models.DateTimeField(default=timezone.now)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    # Typed in by hand on the New e-invoice page: a document that is not in the ERP (its details live in request_payload).
    manual = models.BooleanField(default=False)
    # The IRN was made on the government IRP portal itself and entered here, not requested by the ERP.
    recorded = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["status", "next_attempt_at"])]
        permissions = [
            ("retry_einvoice", "Can retry e-invoice generation"),
            ("manage_ewaybill", "Can generate, cancel and update e-way bills"),
        ]

    def __str__(self):
        if self.document is None:
            return f"E-invoice for {(self.request_payload.get('DocDtls') or {}).get('No', '(typed)')}"
        return f"E-invoice for {self.document}"

    @property
    def document(self):
        return self.invoice or self.note

    @property
    def ewb_active(self):
        return bool(self.ewb_no) and self.ewb_cancelled_at is None


class EwayBill(OrgStamped):
    """An e-way bill made directly on the e-way bill system, without an IRN: job work invoices
    (all lines are services), delivery challans, goods sent for job work and so on."""

    class Status(models.TextChoices):
        DRAFT = "DRAFT", "Draft"
        GENERATED = "GENERATED", "Generated"
        CANCELLED = "CANCELLED", "Cancelled"

    SUPPLY_TYPES = [("O", "Outward"), ("I", "Inward")]
    SUB_TYPES = [
        (1, "Supply"), (2, "Import"), (3, "Export"), (4, "Job work"), (5, "For own use"), (6, "Job work returns"),
        (7, "Sales return"), (8, "Others"), (9, "SKD/CKD/Lots"), (10, "Line sales"), (11, "Recipient not known"),
        (12, "Exhibition or fairs"),
    ]
    DOC_TYPES = [("INV", "Tax invoice"), ("BIL", "Bill of supply"), ("BOE", "Bill of entry"), ("CHL", "Delivery challan"),
                 ("OTH", "Others")]
    TRANSACTION_TYPES = [(1, "Regular"), (2, "Bill to - ship to"), (3, "Bill from - dispatch from"), (4, "Combination of 2 and 3")]
    MODES = [("1", "Road"), ("2", "Rail"), ("3", "Air"), ("4", "Ship")]

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    invoice = models.ForeignKey("sales.SalesInvoice", null=True, blank=True, on_delete=models.PROTECT, related_name="eway_bills")
    purchase_return = models.ForeignKey("purchase.PurchaseReturn", null=True, blank=True, on_delete=models.PROTECT,
                                        related_name="eway_bills", help_text="Goods going back to a supplier")
    party = models.ForeignKey("masters.Party", null=True, blank=True, on_delete=models.PROTECT, related_name="+")
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.DRAFT)

    supply_type = models.CharField(max_length=1, choices=SUPPLY_TYPES, default="O")
    sub_supply_type = models.PositiveSmallIntegerField(choices=SUB_TYPES, default=1)
    sub_supply_desc = models.CharField(max_length=20, blank=True, help_text="Needed when the sub type is Others")
    doc_type = models.CharField(max_length=3, choices=DOC_TYPES, default="INV")
    doc_no = models.CharField(max_length=16)
    doc_date = models.DateField()
    transaction_type = models.PositiveSmallIntegerField(choices=TRANSACTION_TYPES, default=1)

    from_gstin = models.CharField(max_length=15, help_text="The company's GSTIN for outward supplies")
    from_name = models.CharField(max_length=100, blank=True)
    from_address = models.CharField(max_length=120, blank=True)
    from_place = models.CharField(max_length=50, blank=True)
    from_pincode = models.CharField(max_length=6)
    from_state = models.ForeignKey("core.State", on_delete=models.PROTECT, related_name="+")
    to_gstin = models.CharField(max_length=15, help_text="URP for an unregistered recipient")
    to_name = models.CharField(max_length=100, blank=True)
    to_address = models.CharField(max_length=120, blank=True)
    to_place = models.CharField(max_length=50, blank=True)
    to_pincode = models.CharField(max_length=6)
    to_state = models.ForeignKey("core.State", on_delete=models.PROTECT, related_name="+", help_text="Bill-to state")
    ship_to_state = models.ForeignKey("core.State", null=True, blank=True, on_delete=models.PROTECT, related_name="+",
                                      help_text="Where the goods actually go, when not the bill-to state")

    total_value = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    cgst_value = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    sgst_value = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    igst_value = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    cess_value = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    other_value = models.DecimalField(max_digits=16, decimal_places=2, default=0, help_text="E.g. job work charges or round off")
    total_inv_value = models.DecimalField(max_digits=16, decimal_places=2, default=0)

    distance_km = models.PositiveIntegerField(default=0, help_text="0 = the portal works it out from the PIN codes")
    trans_mode = models.CharField(max_length=1, choices=MODES, default="1")
    vehicle_no = models.CharField(max_length=20, blank=True)
    vehicle_type = models.CharField(max_length=1, default="R", choices=[("R", "Regular"), ("O", "Over dimensional cargo")])
    transporter_id = models.CharField(max_length=15, blank=True)
    transporter_name = models.CharField(max_length=100, blank=True)
    trans_doc_no = models.CharField(max_length=15, blank=True)
    trans_doc_date = models.DateField(null=True, blank=True)

    ewb_no = models.CharField(max_length=12, blank=True)
    ewb_date = models.DateTimeField(null=True, blank=True)
    valid_until = models.DateTimeField(null=True, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancel_reason = models.CharField(max_length=60, blank=True)
    error = models.TextField(blank=True)
    request_payload = models.JSONField(default=dict, blank=True)
    response = models.JSONField(default=dict, blank=True)
    remarks = models.CharField(max_length=200, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-doc_date", "-id"]
        indexes = [models.Index(fields=["company", "status"]), models.Index(fields=["ewb_no"])]

    def __str__(self):
        return f"E-way bill {self.ewb_no or 'draft'} for {self.doc_no}"

    @property
    def number(self):
        return self.ewb_no or f"Draft #{self.pk}"


class EwayBillLine(OrgStamped):
    ewb = models.ForeignKey(EwayBill, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField(default=1)
    item = models.ForeignKey("masters.Item", null=True, blank=True, on_delete=models.PROTECT, related_name="+")
    product_name = models.CharField(max_length=100)
    product_desc = models.CharField(max_length=100, blank=True)
    hsn_code = models.CharField(max_length=8, help_text="HSN of the goods; at least one line must not be a service (99...)")
    qty = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    unit = models.CharField(max_length=3, default="NOS", help_text="GST unit code, e.g. NOS, KGS")
    taxable_value = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    cgst_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    sgst_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    igst_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    cess_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)

    class Meta:
        ordering = ["line_no", "id"]


class PortalLogin(OrgStamped):
    """An organisation's e-invoice / e-way bill portal API user for one of its GSTINs (made on the portal with
    Quicko/Sandbox as GSP). The password is kept encrypted (apps/core/crypto.py)."""

    gstin = models.CharField(max_length=15)
    username = models.CharField(max_length=100)
    password_encrypted = models.TextField()

    class Meta:
        constraints = [models.UniqueConstraint(fields=["organisation", "gstin"], name="portal_login_one_per_gstin")]

    def __str__(self):
        return f"{self.gstin}: {self.username}"

    def set_password(self, raw):
        from apps.core.crypto import encrypt

        self.password_encrypted = encrypt(raw)

    def get_password(self):
        from apps.core.crypto import decrypt

        return decrypt(self.password_encrypted)
