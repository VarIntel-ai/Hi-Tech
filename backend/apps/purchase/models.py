"""Purchase: orders, material receipts and purchase bills.

Legacy mapping (CMC ERP V5):
- S2029 "Purchase/ Job Order (GST)" (POMAS/PODATA, series e.g. PO-) -> PurchaseOrder / Line
- S2021 "P. O. Approval" and S2008 "Order Amendment" -> authorise / amend on PurchaseOrder
- S3003 "Material Receipt Entry" (CMMAS/CMDATA, series e.g. M3-) and its
  authorisation (ppMRAuthorise) -> MaterialReceipt / Line
- S7051 "Pending MRN for Bill Pass" -> services.pending_mrn_lines
- S7048 "Purchase Bill Entry (GST)" (MBMAS/MBDATA) -> PurchaseBill / Line
- Indent (purchase requisition) -> Indent / IndentLine; purchase order lines point back to it
- Incoming inspection of purchased material -> IncomingInspection
- Purchase return / debit note to the supplier -> PurchaseReturn / Line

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
from apps.core.tenancy import OrgStamped

ZERO = Decimal(0)


class Amounts(OrgStamped):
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


class LineAmounts(OrgStamped):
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

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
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
    # Legacy POMAS.CR_DAYS: days of credit the supplier gives on this order (new orders start with the party's).
    credit_days = models.PositiveIntegerField(null=True, blank=True, help_text="Days of credit; empty = the supplier's credit days")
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
    indent_line = models.ForeignKey(
        "purchase.IndentLine", null=True, blank=True, on_delete=models.PROTECT, related_name="order_lines",
        help_text="Indent this line was ordered against",
    )
    eta = models.DateField(null=True, blank=True, help_text="Expected arrival")
    ship_date = models.DateField(null=True, blank=True)
    remarks = models.CharField(max_length=200, blank=True)
    # Legacy PODATA.E_YN: one line closed short while the rest of the order stays open. Nothing more is received on it.
    is_closed = models.BooleanField(default=False)
    closed_at = models.DateTimeField(null=True, blank=True)
    close_reason = models.CharField(max_length=200, blank=True)

    class Meta:
        ordering = ["line_no"]

    def __str__(self):
        return f"{self.order.number}/{self.line_no}"

    @property
    def is_open_ended(self):
        """Open order line (legacy PODATA.O_QTY 0): no quantity limit, received against until the order is closed."""
        return self.qty == 0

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


class MaterialReceipt(OrgStamped):
    class Status(models.TextChoices):
        DRAFT = "D", "Awaiting authorisation"
        AUTHORISED = "A", "Authorised"
        CANCELLED = "X", "Cancelled"

    class ReceiptType(models.TextChoices):
        # Legacy CMMAS.R_TYPE: N = goods bought, R = our goods coming back on a returnable issue (series JA).
        NORMAL = "N", "Normal (purchase)"
        RETURNABLE = "R", "Returnable (back from a returnable issue)"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    financial_year = models.ForeignKey(FinancialYear, on_delete=models.PROTECT)
    series = models.ForeignKey(NumberSeries, on_delete=models.PROTECT)
    number = models.CharField(max_length=16)
    date = models.DateField()
    party = models.ForeignKey("masters.Party", on_delete=models.PROTECT, related_name="material_receipts")
    receipt_type = models.CharField(max_length=1, choices=ReceiptType.choices, default=ReceiptType.NORMAL)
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


class MaterialReceiptLine(OrgStamped):
    receipt = models.ForeignKey(MaterialReceipt, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    po_line = models.ForeignKey(
        PurchaseOrderLine, null=True, blank=True, on_delete=models.PROTECT, related_name="receipt_lines"
    )
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    received_qty = models.DecimalField(max_digits=14, decimal_places=3, validators=[MinValueValidator(0)])
    rejected_qty = models.DecimalField(max_digits=14, decimal_places=3, default=0, validators=[MinValueValidator(0)])
    rate = models.DecimalField(max_digits=14, decimal_places=4, default=0, help_text="Net rate per unit (from the order)")
    # Legacy CMDATA.LD_RATE / ASS_RATE: what a free-supply line (rate 0) is worth, so its stock is not valued at 0.
    assessable_rate = models.DecimalField(max_digits=14, decimal_places=4, default=0, validators=[MinValueValidator(0)],
                                          help_text="Value per unit of free-supply material (rate 0); used for stock value")
    # Legacy CMDATA.MIID: on a returnable receipt, the returnable issue line these goods come back against.
    returnable_issue_line = models.ForeignKey(
        "inventory.ReturnableIssueLine", null=True, blank=True, on_delete=models.PROTECT, related_name="receipt_lines",
    )
    location = models.ForeignKey("masters.Location", on_delete=models.PROTECT)
    rack = models.CharField(max_length=20, blank=True)
    remarks = models.CharField(max_length=200, blank=True)
    qc_location = models.ForeignKey(
        "masters.Location", null=True, blank=True, on_delete=models.PROTECT, related_name="+",
        help_text="Set when the material was put in the QC hold store to wait for incoming inspection",
    )

    class Meta:
        ordering = ["line_no"]

    @property
    def accepted_qty(self):
        return self.received_qty - self.rejected_qty

    @property
    def stock_rate(self):
        """Rate the stock is valued at: the bought rate, else (free supply) the assessable rate (CMC GROSS_AMT)."""
        return self.rate if self.rate else self.assessable_rate

    @property
    def value(self):
        return (self.accepted_qty * self.stock_rate).quantize(Decimal("0.01"))

    def inspected(self):
        """(accepted, rejected) on incoming inspections that are not cancelled."""
        ok = bad = ZERO
        for insp in self.inspections.exclude(status=IncomingInspection.Status.CANCELLED).only("accepted_qty", "rejected_qty"):
            ok += insp.accepted_qty
            bad += insp.rejected_qty
        return ok, bad

    def inspection_pending(self):
        if not self.qc_location_id:
            return ZERO
        ok, bad = self.inspected()
        return self.accepted_qty - ok - bad

    def returned_qty(self, exclude_return=None, unbilled_only=False):
        """Quantity sent back on purchase returns that are not cancelled; unbilled_only = returns made before the bill."""
        qs = self.return_lines.exclude(ret__status=BillStatus.CANCELLED)
        if unbilled_only:
            qs = qs.filter(ret__bill__isnull=True)
        if exclude_return is not None:
            qs = qs.exclude(ret=exclude_return)
        return sum((l.qty for l in qs.only("qty")), ZERO)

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
    """Supplier's invoice, passed against material receipts (legacy Purchase Bill Entry (GST)).

    Legacy MBMAS.MB_TYPE: M = material bill against receipts, R = service / expense bill (72% of High Tech's bills).
    Service and expense bills have no receipts; each line names its ledger (MBDATA.SAC_CODE) and its own GST rate.
    """

    class BillType(models.TextChoices):
        MATERIAL = "M", "Material (against receipts)"
        SERVICE = "S", "Service"
        EXPENSE = "E", "Expense / fixed asset"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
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
    bill_type = models.CharField(max_length=1, choices=BillType.choices, default=BillType.MATERIAL)
    non_gst = models.BooleanField(default=False, help_text="Non-GST supply: no GST on the bill (GSTR-3B table 5, legacy IS_NONGST)")
    purchase_account = models.ForeignKey(
        "accounts.LedgerAccount", null=True, blank=True, on_delete=models.PROTECT, related_name="+",
        help_text="Ledger for lines that name none (legacy PAC_CODE); empty = Purchase within state / inter-state")
    tds_section = models.ForeignKey("accounts.TdsSection", null=True, blank=True, on_delete=models.PROTECT, related_name="+")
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
    over_receipt_ok = models.BooleanField(
        default=False, help_text="Accept billing more than was received on a receipt line (stock stays at the receipt)"
    )
    over_receipt_reason = models.CharField(max_length=200, blank=True, help_text="Why the bill is for more than was received")
    due_date = models.DateField(null=True, blank=True)
    remarks = models.CharField(max_length=300, blank=True)
    voucher = models.ForeignKey("accounts.Voucher", null=True, blank=True, on_delete=models.PROTECT, related_name="+")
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
        permissions = [
            ("post_purchasebill", "Can post purchase bill"), ("cancel_purchasebill", "Can cancel purchase bill"),
            ("bill_over_receipt", "Can bill more than was received"),
        ]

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
    gstr2_ref = models.CharField("GSTR-2A/2B ref.", max_length=40, blank=True,
                                 help_text="The supplier's invoice line in GSTR-2A/2B this line was matched with")
    account = models.ForeignKey("accounts.LedgerAccount", null=True, blank=True, on_delete=models.PROTECT, related_name="+",
                                help_text="Expense / asset / purchase ledger debited (legacy MBDATA.SAC_CODE); empty = the bill's")
    typed_gst_rate = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True,
                                         help_text="GST % typed on a service / expense line; empty = the item's HSN rate")

    class Meta:
        ordering = ["line_no"]


# ---------------------------------------------------------------- indent


class Indent(OrgStamped):
    """A department's request for material. Purpose PURCHASE (purchase requisition): purchase orders are made from
    approved indents. Purpose ISSUE (legacy REQMAS / REQMASRI, series RQ): material to be sent out from the store on a
    returnable issue (sandblasting, repair); approved ones are picked into a returnable issue."""

    class Purpose(models.TextChoices):
        PURCHASE = "P", "Purchase"
        ISSUE = "I", "Issue (returnable / repair)"

    class Status(models.TextChoices):
        DRAFT = "D", "Awaiting approval"
        APPROVED = "A", "Approved"
        CLOSED = "C", "Closed"
        CANCELLED = "X", "Cancelled"

    class Priority(models.TextChoices):
        NORMAL = "N", "Normal"
        URGENT = "U", "Urgent"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    financial_year = models.ForeignKey(FinancialYear, on_delete=models.PROTECT)
    series = models.ForeignKey(NumberSeries, on_delete=models.PROTECT)
    number = models.CharField(max_length=16)
    date = models.DateField()
    purpose = models.CharField(max_length=1, choices=Purpose.choices, default=Purpose.PURCHASE)
    department = models.ForeignKey("masters.Department", on_delete=models.PROTECT, related_name="indents")
    location = models.ForeignKey("masters.Location", null=True, blank=True, on_delete=models.PROTECT, related_name="+",
                                 help_text="Store the material is to be issued from (issue requisitions)")
    requested_by_name = models.CharField(max_length=100, blank=True, help_text="Person asking for the material")
    required_by = models.DateField(null=True, blank=True)
    priority = models.CharField(max_length=1, choices=Priority.choices, default=Priority.NORMAL)
    remarks = models.CharField(max_length=300, blank=True)
    status = models.CharField(max_length=1, choices=Status.choices, default=Status.DRAFT)
    approved_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    approved_at = models.DateTimeField(null=True, blank=True)
    cancel_reason = models.CharField(max_length=200, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-date", "-id"]
        unique_together = [("company", "financial_year", "number")]
        indexes = [models.Index(fields=["company", "status"])]
        permissions = [("approve_indent", "Can approve indent"), ("cancel_indent", "Can cancel or close indent")]

    def __str__(self):
        return f"Indent {self.number}"


class IndentLine(OrgStamped):
    indent = models.ForeignKey(Indent, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    qty = models.DecimalField(max_digits=14, decimal_places=3)
    rate = models.DecimalField(max_digits=14, decimal_places=4, default=0, validators=[MinValueValidator(0)],
                               help_text="Value per unit (issue requisitions, legacy REQDATARI.RATE)")
    required_by = models.DateField(null=True, blank=True)
    purpose = models.CharField(max_length=200, blank=True)

    class Meta:
        ordering = ["line_no"]
        constraints = [models.CheckConstraint(condition=Q(qty__gt=0), name="indentline_qty_positive")]

    def issued_qty(self, exclude_issue=None):
        """Quantity on returnable issues that are not cancelled (drafts count, so the same need isn't issued twice)."""
        qs = self.returnable_issue_lines.exclude(issue__status="X")
        if exclude_issue is not None:
            qs = qs.exclude(issue=exclude_issue)
        return sum((l.qty for l in qs.only("qty")), ZERO)

    def __str__(self):
        return f"{self.indent.number}/{self.line_no}"

    def ordered_qty(self, exclude_order=None):
        """Quantity on purchase orders that are not cancelled (drafts count, so the same need isn't ordered twice)."""
        qs = self.order_lines.exclude(order__status=PurchaseOrder.Status.CANCELLED)
        if exclude_order is not None:
            qs = qs.exclude(order=exclude_order)
        return sum((l.qty for l in qs.only("qty")), ZERO)


# ---------------------------------------------------------------- incoming inspection


class IncomingInspection(OrgStamped):
    """Quality check of purchased material held in the QC store: accepted goes to its store, rejected to the rejection store."""

    class Status(models.TextChoices):
        POSTED = "P", "Posted"
        CANCELLED = "X", "Cancelled"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    mrn_line = models.ForeignKey(MaterialReceiptLine, on_delete=models.PROTECT, related_name="inspections")
    date = models.DateField()
    accepted_qty = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    rejected_qty = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    reject_reason = models.ForeignKey("production.Reason", null=True, blank=True, on_delete=models.PROTECT, related_name="+")
    report_no = models.CharField(max_length=30, blank=True, help_text="Inspection report / form number")
    remarks = models.CharField(max_length=300, blank=True)
    status = models.CharField(max_length=1, choices=Status.choices, default=Status.POSTED)
    inspected_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-date", "-id"]
        constraints = [
            models.CheckConstraint(condition=Q(accepted_qty__gte=0) & Q(rejected_qty__gte=0), name="incominginspection_qty_not_negative"),
        ]
        permissions = [("cancel_incominginspection", "Can cancel incoming inspection")]

    def __str__(self):
        return f"Incoming inspection {self.pk} of {self.mrn_line}"


# ---------------------------------------------------------------- purchase return


class PurchaseReturn(Amounts):
    """Goods sent back to a supplier. Against a passed bill it is also a debit note that reduces what we owe."""

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    financial_year = models.ForeignKey(FinancialYear, on_delete=models.PROTECT)
    series = models.ForeignKey(NumberSeries, on_delete=models.PROTECT)
    number = models.CharField(max_length=16, blank=True, help_text="Allocated when posted")
    date = models.DateField()
    status = models.CharField(max_length=1, choices=BillStatus.choices, default=BillStatus.DRAFT)
    party = models.ForeignKey("masters.Party", on_delete=models.PROTECT, related_name="purchase_returns")
    bill = models.ForeignKey(PurchaseBill, null=True, blank=True, on_delete=models.PROTECT, related_name="returns",
                             help_text="The supplier's bill this return is against; makes it a debit note")
    reason = models.CharField(max_length=200)
    transporter = models.CharField(max_length=100, blank=True)
    vehicle_no = models.CharField(max_length=15, blank=True)
    remarks = models.CharField(max_length=300, blank=True)
    voucher = models.ForeignKey("accounts.Voucher", null=True, blank=True, on_delete=models.PROTECT, related_name="+")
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
            models.UniqueConstraint(fields=["company", "financial_year", "number"], condition=~Q(number=""), name="uniq_purchase_return_number")
        ]
        permissions = [("post_purchasereturn", "Can post purchase return"), ("cancel_purchasereturn", "Can cancel purchase return")]

    def __str__(self):
        return f"Purchase return {self.number or '(draft #%s)' % self.pk}"


class PurchaseReturnLine(LineAmounts):
    ret = models.ForeignKey(PurchaseReturn, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    mrn_line = models.ForeignKey(MaterialReceiptLine, null=True, blank=True, on_delete=models.PROTECT, related_name="return_lines")
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    location = models.ForeignKey("masters.Location", on_delete=models.PROTECT, related_name="+", help_text="Store the goods leave from")
    description = models.CharField(max_length=300, blank=True)

    class Meta:
        ordering = ["line_no"]
        constraints = [models.CheckConstraint(condition=Q(qty__gt=0), name="purchasereturnline_qty_positive")]
