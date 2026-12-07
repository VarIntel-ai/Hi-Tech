"""Purchase: orders, material receipts and purchase bills.

Legacy mapping (CMC ERP V5):
- S2029 "Purchase/ Job Order (GST)" (POMAS/PODATA, series e.g. PO-) -> PurchaseOrder / Line
- S2021 "P. O. Approval" and S2008 "Order Amendment" -> authorise / amend on PurchaseOrder
- S3003 "Material Receipt Entry" (CMMAS/CMDATA, series e.g. M3-) and its
  authorisation (ppMRAuthorise) -> MaterialReceipt / Line
- S7051 "Pending MRN for Bill Pass" -> services.pending_mrn_lines
- S7048 "Purchase Bill Entry (GST)" (MBMAS/MBDATA) -> PurchaseBill / Line

Flow: purchase order -> approval -> supplier delivers (gate entry) -> material
receipt against the order -> authorisation brings accepted quantity into
stock -> the supplier's bill is entered against the receipt -> posting books
input GST, purchase and the amount payable to the supplier.
"""

from decimal import Decimal

from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models
from django.db.models import Q

from apps.core.models import Company, FinancialYear, NumberSeries

ZERO = Decimal(0)


class Amounts(models.Model):
    """GST totals shared by orders and bills."""

    taxable_value = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    cgst_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    sgst_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    igst_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    cess_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    grand_total = models.DecimalField(max_digits=16, decimal_places=2, default=0)

    class Meta:
        abstract = True

    @property
    def tax_amount(self):
        return self.cgst_amount + self.sgst_amount + self.igst_amount + self.cess_amount


class LineAmounts(models.Model):
    hsn_code = models.CharField(max_length=8, blank=True)
    uqc = models.CharField(max_length=3, blank=True)
    qty = models.DecimalField(max_digits=14, decimal_places=3, validators=[MinValueValidator(0)])
    rate = models.DecimalField(max_digits=14, decimal_places=4, default=0, validators=[MinValueValidator(0)])
    discount_pct = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    discount_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    taxable_value = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    gst_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    cgst_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    sgst_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    igst_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    cess_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    cess_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    line_total = models.DecimalField(max_digits=16, decimal_places=2, default=0)

    class Meta:
        abstract = True

    @property
    def net_rate(self):
        """Rate after the line discount (used for stock value and bill passing)."""
        return (self.rate * (1 - self.discount_pct / 100)).quantize(Decimal("0.0001"))


# ---------------------------------------------------------------- purchase order


class PurchaseOrder(Amounts):
    class PoType(models.TextChoices):
        PURCHASE = "P", "Purchase order"
        JOB = "J", "Job work order"
        SERVICE = "S", "Service order"

    class Status(models.TextChoices):
        DRAFT = "D", "Awaiting approval"
        AUTHORISED = "A", "Authorised"
        CLOSED = "C", "Closed"
        CANCELLED = "X", "Cancelled"

    company = models.ForeignKey(Company, on_delete=models.CASCADE)
    financial_year = models.ForeignKey(FinancialYear, on_delete=models.PROTECT)
    series = models.ForeignKey(NumberSeries, on_delete=models.PROTECT)
    number = models.CharField(max_length=16)
    date = models.DateField()
    po_type = models.CharField(max_length=1, choices=PoType.choices, default=PoType.PURCHASE)
    party = models.ForeignKey("masters.Party", on_delete=models.PROTECT, related_name="purchase_orders")
    revision_no = models.PositiveSmallIntegerField(default=0)
    revision_date = models.DateField(null=True, blank=True)
    quotation_ref = models.CharField(max_length=40, blank=True)
    quotation_date = models.DateField(null=True, blank=True)
    valid_from = models.DateField(null=True, blank=True)
    valid_upto = models.DateField(null=True, blank=True)
    shipping_at = models.CharField(max_length=300, blank=True, help_text="Delivery address, if not our own")
    payment_terms = models.CharField(max_length=200, blank=True)
    terms = models.TextField(blank=True, help_text="Terms and conditions printed on the order")
    special_instructions = models.TextField(blank=True)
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
            ("authorise_purchaseorder", "Can authorise purchase order"),
            ("cancel_purchaseorder", "Can cancel or close purchase order"),
        ]

    def __str__(self):
        return f"PO {self.number}"


class PurchaseOrderLine(LineAmounts):
    class LineType(models.TextChoices):
        GOODS = "G", "Goods"
        FREE = "F", "Free of cost"
        SERVICE = "S", "Service"

    order = models.ForeignKey(PurchaseOrder, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    description = models.CharField(max_length=300, blank=True)
    line_type = models.CharField(max_length=1, choices=LineType.choices, default=LineType.GOODS)
    conv_qty = models.DecimalField(
        max_digits=14, decimal_places=3, default=0, help_text="Quantity in the supplier's unit, if different (for reference)"
    )
    delivery_days = models.PositiveSmallIntegerField(default=0)
    eta = models.DateField(null=True, blank=True, help_text="Expected arrival")
    ship_date = models.DateField(null=True, blank=True)
    remarks = models.CharField(max_length=200, blank=True)

    class Meta:
        ordering = ["line_no"]

    def __str__(self):
        return f"{self.order.number}/{self.line_no}"

    def received_qty(self, exclude_receipt=None):
        """Accepted quantity on receipts that are not cancelled (drafts count, to stop over-receiving)."""
        qs = self.receipt_lines.exclude(receipt__status=MaterialReceipt.Status.CANCELLED)
        if exclude_receipt is not None:
            qs = qs.exclude(receipt=exclude_receipt)
        total = ZERO
        for line in qs.only("received_qty", "rejected_qty"):
            total += line.received_qty - line.rejected_qty
        return total


# ---------------------------------------------------------------- material receipt


class MaterialReceipt(models.Model):
    class Status(models.TextChoices):
        DRAFT = "D", "Awaiting authorisation"
        AUTHORISED = "A", "Authorised"
        CANCELLED = "X", "Cancelled"

    company = models.ForeignKey(Company, on_delete=models.CASCADE)
    financial_year = models.ForeignKey(FinancialYear, on_delete=models.PROTECT)
    series = models.ForeignKey(NumberSeries, on_delete=models.PROTECT)
    number = models.CharField(max_length=16)
    date = models.DateField()
    party = models.ForeignKey("masters.Party", on_delete=models.PROTECT, related_name="material_receipts")
    gate_entry = models.ForeignKey(
        "gate.GateEntry", null=True, blank=True, on_delete=models.PROTECT, related_name="purchase_receipts"
    )
    challan_no = models.CharField(max_length=30, blank=True)
    challan_date = models.DateField(null=True, blank=True)
    bill_no = models.CharField(max_length=30, blank=True, help_text="Supplier's invoice number, if it came with the goods")
    bill_date = models.DateField(null=True, blank=True)
    eway_bill_no = models.CharField(max_length=12, blank=True)
    transporter = models.CharField(max_length=100, blank=True)
    vehicle_no = models.CharField(max_length=15, blank=True)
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
            ("authorise_materialreceipt", "Can authorise material receipt"),
            ("cancel_materialreceipt", "Can cancel material receipt"),
        ]

    def __str__(self):
        return f"MRN {self.number}"


class MaterialReceiptLine(models.Model):
    receipt = models.ForeignKey(MaterialReceipt, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    po_line = models.ForeignKey(
        PurchaseOrderLine, null=True, blank=True, on_delete=models.PROTECT, related_name="receipt_lines"
    )
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    received_qty = models.DecimalField(max_digits=14, decimal_places=3, validators=[MinValueValidator(0)])
    rejected_qty = models.DecimalField(max_digits=14, decimal_places=3, default=0, validators=[MinValueValidator(0)])
    rate = models.DecimalField(max_digits=14, decimal_places=4, default=0, help_text="Net rate per unit (from the order)")
    location = models.ForeignKey("masters.Location", on_delete=models.PROTECT)
    rack = models.CharField(max_length=20, blank=True)
    remarks = models.CharField(max_length=200, blank=True)

    class Meta:
        ordering = ["line_no"]

    @property
    def accepted_qty(self):
        return self.received_qty - self.rejected_qty

    def billed_qty(self, exclude_bill=None):
        qs = self.bill_lines.exclude(bill__status=BillStatus.CANCELLED)
        if exclude_bill is not None:
            qs = qs.exclude(bill=exclude_bill)
        return sum((l.qty for l in qs.only("qty")), ZERO)


# ---------------------------------------------------------------- purchase bill


class BillStatus(models.TextChoices):
    DRAFT = "D", "Draft"
    POSTED = "P", "Posted"
    CANCELLED = "X", "Cancelled"


class PurchaseBill(Amounts):
    """Supplier's invoice, passed against material receipts (legacy Purchase Bill Entry (GST))."""

    company = models.ForeignKey(Company, on_delete=models.CASCADE)
    financial_year = models.ForeignKey(FinancialYear, on_delete=models.PROTECT)
    series = models.ForeignKey(NumberSeries, on_delete=models.PROTECT)
    number = models.CharField(max_length=16, blank=True, help_text="Voucher number, allocated when posted")
    date = models.DateField(help_text="Voucher date")
    status = models.CharField(max_length=1, choices=BillStatus.choices, default=BillStatus.DRAFT)
    party = models.ForeignKey("masters.Party", on_delete=models.PROTECT, related_name="purchase_bills")
    bill_no = models.CharField(max_length=30, help_text="Supplier's invoice number")
    bill_date = models.DateField()
    rrgr_no = models.CharField(max_length=30, blank=True)
    rrgr_date = models.DateField(null=True, blank=True)
    transporter = models.CharField(max_length=100, blank=True)
    vehicle_no = models.CharField(max_length=15, blank=True)
    eway_bill_no = models.CharField(max_length=12, blank=True)
    itc_eligible = models.BooleanField(default=True, help_text="Claim input tax credit (legacy GST MODVAT)")
    packing_forwarding = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    freight = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    insurance = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    charges_tax = models.DecimalField(
        max_digits=14, decimal_places=2, default=0, help_text="GST on packing, freight and insurance (highest line rate)"
    )
    other_add = models.DecimalField(max_digits=14, decimal_places=2, default=0, help_text="Miscellaneous charges, no GST")
    other_less = models.DecimalField(max_digits=14, decimal_places=2, default=0, help_text="Less discount, no GST")
    tcs_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0, help_text="TCS charged by the supplier")
    round_off = models.DecimalField(max_digits=6, decimal_places=2, default=0)
    tds_rate = models.DecimalField(max_digits=5, decimal_places=3, default=0)
    tds_basic = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    tds_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    net_payable = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    rate_difference_ok = models.BooleanField(
        default=False, help_text="Accept bill rates higher than the purchase order rates"
    )
    due_date = models.DateField(null=True, blank=True)
    remarks = models.CharField(max_length=300, blank=True)
    voucher = models.ForeignKey("accounts.Voucher", null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    posted_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    posted_at = models.DateTimeField(null=True, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancel_reason = models.CharField(max_length=200, blank=True)

    class Meta:
        ordering = ["-date", "-id"]
        constraints = [
            models.UniqueConstraint(
                fields=["company", "financial_year", "number"], condition=~Q(number=""), name="uniq_purchase_bill_number"
            )
        ]
        permissions = [("post_purchasebill", "Can post purchase bill"), ("cancel_purchasebill", "Can cancel purchase bill")]

    def __str__(self):
        return f"Purchase bill {self.number or '(draft #%s)' % self.pk} / {self.bill_no}"

    @property
    def charges(self):
        return self.packing_forwarding + self.freight + self.insurance


class PurchaseBillLine(LineAmounts):
    bill = models.ForeignKey(PurchaseBill, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    mrn_line = models.ForeignKey(
        MaterialReceiptLine, null=True, blank=True, on_delete=models.PROTECT, related_name="bill_lines"
    )
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    description = models.CharField(max_length=300, blank=True)

    class Meta:
        ordering = ["line_no"]
