"""Sales and billing.

Legacy mapping: POMAST/PORDER -> CustomerOrder/Line, BILLMAS/BILLDATA ->
SalesInvoice/Line (legacy screen S5052 "SB_GST"), BILLMAS_DC/BILLDATA_DC ->
SalesNote/Line (debit and credit notes, legacy S7055 "DC_GST").
"""

from decimal import Decimal

from django.conf import settings
from django.db import models
from django.db.models import Q, Sum

from apps.core.models import Company, FinancialYear, NumberSeries, State


class DocStatus(models.TextChoices):
    DRAFT = "D", "Draft"
    POSTED = "P", "Posted"
    CANCELLED = "X", "Cancelled"


class InvoiceType(models.TextChoices):
    B2B = "B2B", "Regular (B2B)"
    B2C = "B2C", "Unregistered (B2C)"
    SEZ_WITH_PAY = "SEZWP", "SEZ with payment"
    SEZ_WITHOUT_PAY = "SEZWOP", "SEZ without payment"
    EXPORT_WITH_PAY = "EXPWP", "Export with payment"
    EXPORT_WITHOUT_PAY = "EXPWOP", "Export under LUT"
    DEEMED_EXPORT = "DEXP", "Deemed export"


class CustomerOrder(models.Model):
    class Status(models.TextChoices):
        OPEN = "O", "Open"
        CLOSED = "C", "Closed"
        CANCELLED = "X", "Cancelled"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    financial_year = models.ForeignKey(FinancialYear, on_delete=models.PROTECT)
    series = models.ForeignKey(NumberSeries, on_delete=models.PROTECT)
    number = models.CharField(max_length=16)
    date = models.DateField()
    party = models.ForeignKey("masters.Party", on_delete=models.PROTECT, related_name="orders")
    ship_to = models.ForeignKey("masters.PartyAddress", null=True, blank=True, on_delete=models.PROTECT)
    customer_po_no = models.CharField(max_length=40, blank=True)
    customer_po_date = models.DateField(null=True, blank=True)
    status = models.CharField(max_length=1, choices=Status.choices, default=Status.OPEN)
    remarks = models.CharField(max_length=300, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-date", "-id"]
        unique_together = [("company", "financial_year", "number")]

    def __str__(self):
        return f"Order {self.number}"


class CustomerOrderLine(models.Model):
    """One item on a customer order. qty 0 means an open order: no quantity limit (legacy PO_QTY = 0)."""

    order = models.ForeignKey(CustomerOrder, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT)
    qty = models.DecimalField(max_digits=14, decimal_places=3)
    rate = models.DecimalField(max_digits=14, decimal_places=4)
    discount_pct = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    delivery_date = models.DateField(null=True, blank=True)
    pack_qty = models.DecimalField(max_digits=12, decimal_places=3, default=0,
                                   help_text="Quantity per packet for this customer (legacy AVG_QTY); 0 = item standard")
    remarks = models.CharField(max_length=200, blank=True)

    class Meta:
        ordering = ["line_no"]

    def __str__(self):
        return f"{self.order.number}/{self.line_no}"

    def invoiced_qty(self, exclude_invoice=None):
        qs = self.invoice_lines.filter(invoice__status=DocStatus.POSTED)
        if exclude_invoice is not None:
            qs = qs.exclude(invoice=exclude_invoice)
        return qs.aggregate(q=Sum("qty"))["q"] or Decimal(0)

    @property
    def is_open_ended(self):
        return self.qty == 0


class TaxDocument(models.Model):
    """Fields shared by invoices and debit/credit notes."""

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    financial_year = models.ForeignKey(FinancialYear, on_delete=models.PROTECT)
    series = models.ForeignKey(NumberSeries, on_delete=models.PROTECT)
    number = models.CharField(max_length=16, blank=True, help_text="Allocated when the document is posted")
    date = models.DateField()
    status = models.CharField(max_length=1, choices=DocStatus.choices, default=DocStatus.DRAFT)
    party = models.ForeignKey("masters.Party", on_delete=models.PROTECT)
    # Buyer details as printed, frozen at posting time.
    bill_name = models.CharField(max_length=200, blank=True)
    bill_gstin = models.CharField(max_length=15, blank=True)
    bill_address = models.CharField(max_length=300, blank=True)
    bill_state = models.ForeignKey(State, null=True, blank=True, on_delete=models.PROTECT, related_name="+")
    # The GSTIN the document is issued under (the plant's own, or the company's), frozen at posting time.
    seller_gstin = models.CharField(max_length=15, blank=True)
    place_of_supply = models.ForeignKey(State, null=True, blank=True, on_delete=models.PROTECT, related_name="+")
    invoice_type = models.CharField(max_length=6, choices=InvoiceType.choices, default=InvoiceType.B2B)
    reverse_charge = models.BooleanField(default=False)
    taxable_value = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    cgst_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    sgst_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    igst_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    cess_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    round_off = models.DecimalField(max_digits=8, decimal_places=2, default=0)
    grand_total = models.DecimalField(max_digits=16, decimal_places=2, default=0)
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
        abstract = True
        ordering = ["-date", "-id"]

    @property
    def tax_amount(self):
        return self.cgst_amount + self.sgst_amount + self.igst_amount + self.cess_amount


class TaxLine(models.Model):
    line_no = models.PositiveSmallIntegerField()
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    description = models.CharField(max_length=300, blank=True)
    hsn_code = models.CharField(max_length=8, blank=True)
    uqc = models.CharField(max_length=3, blank=True)
    qty = models.DecimalField(max_digits=14, decimal_places=3)
    rate = models.DecimalField(max_digits=14, decimal_places=4)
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
        ordering = ["line_no"]


class SalesInvoice(TaxDocument):
    class TransportMode(models.TextChoices):
        ROAD = "1", "Road"
        RAIL = "2", "Rail"
        AIR = "3", "Air"
        SHIP = "4", "Ship"

    ship_to = models.ForeignKey("masters.PartyAddress", null=True, blank=True, on_delete=models.PROTECT)
    location = models.ForeignKey("masters.Location", on_delete=models.PROTECT, help_text="Dispatch from")
    dispatch_plant = models.ForeignKey(
        "masters.Plant", null=True, blank=True, on_delete=models.PROTECT, related_name="+",
        help_text="Goods physically leave from this plant's address (same GSTIN); empty = the store's own address",
    )
    order = models.ForeignKey(CustomerOrder, null=True, blank=True, on_delete=models.PROTECT, related_name="invoices")
    customer_po_no = models.CharField(max_length=40, blank=True)
    customer_po_date = models.DateField(null=True, blank=True)
    freight_amount = models.DecimalField(
        max_digits=14, decimal_places=2, default=0, help_text="Freight & cartage, taxed at the highest line rate"
    )
    freight_tax = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    tcs_rate = models.DecimalField(max_digits=5, decimal_places=3, default=0)
    tcs_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    transporter_name = models.CharField(max_length=100, blank=True)
    transporter_gstin = models.CharField(max_length=15, blank=True)
    transport_mode = models.CharField(max_length=1, choices=TransportMode.choices, default=TransportMode.ROAD)
    vehicle_no = models.CharField(max_length=15, blank=True)
    distance_km = models.PositiveIntegerField(default=0)
    lr_no = models.CharField(max_length=20, blank=True)
    lr_date = models.DateField(null=True, blank=True)
    removal_at = models.DateTimeField(null=True, blank=True, help_text="Date and time of removal of goods")
    packages = models.PositiveIntegerField(default=0)
    gross_weight_kg = models.DecimalField(max_digits=12, decimal_places=3, default=0)
    due_date = models.DateField(null=True, blank=True)
    emailed_at = models.DateTimeField(null=True, blank=True)
    job_work = models.BooleanField(
        default=False, help_text="Job work invoice: returns the customer's own parts and bills the process charge"
    )
    driver_name = models.CharField(max_length=60, blank=True)
    driver_mobile = models.CharField(max_length=10, blank=True)
    vehicle_type = models.CharField(max_length=1, default="R", choices=[("R", "Regular"), ("O", "Over dimensional cargo")])
    distance_auto = models.BooleanField(default=False, help_text="Let the portal work out the distance from the PIN codes")

    class Meta(TaxDocument.Meta):
        constraints = [
            models.UniqueConstraint(
                fields=["company", "financial_year", "number"], condition=~Q(number=""), name="uniq_invoice_number"
            )
        ]
        permissions = [("post_salesinvoice", "Can post sales invoice"), ("cancel_salesinvoice", "Can cancel sales invoice")]

    def __str__(self):
        return f"Invoice {self.number or '(draft #%s)' % self.pk}"

    # --- e-way bill route -------------------------------------------------------------------------------------------
    def dispatch_from(self):
        """Where the goods physically leave from, when that is not the seller's own address: the store's address,
        else its plant's (a plant under the company's GSTIN). None when they leave from the seller's address."""
        from apps.core.seller import seller_of

        loc = self.location
        if loc is None:
            return None
        plant = loc.plant
        chosen = getattr(self, "dispatch_plant", None)
        if chosen is not None and chosen.address1 and chosen.pincode and chosen.state_id:
            # Picked on the transport page: another address of ours under the same GSTIN.
            place = {"address": ", ".join(p for p in [chosen.address1, chosen.address2] if p), "place": chosen.city,
                     "pincode": chosen.pincode, "state": chosen.state}
        elif loc.address1 and loc.pincode and loc.state_id:
            place = {"address": loc.address1, "place": loc.city, "pincode": loc.pincode, "state": loc.state}
        elif plant is not None and plant.address1 and plant.pincode and plant.state_id:
            place = {"address": ", ".join(p for p in [plant.address1, plant.address2] if p), "place": plant.city,
                     "pincode": plant.pincode, "state": plant.state}
        else:
            return None
        seller = seller_of(self)
        if place["pincode"] == seller.pincode and place["address"].strip().lower() == seller.address.strip().lower():
            return None
        return {"name": seller.legal_name[:100], "address": place["address"][:100], "place": (place["place"] or "")[:50],
                "pincode": place["pincode"], "state": place["state"]}

    def destination(self):
        """Where the goods go: the ship-to address, or the buyer's own address."""
        ship, party = self.ship_to, self.party
        if ship is not None:
            return {"name": ship.name[:100], "address": ship.address1[:100], "place": ship.city[:50],
                    "pincode": ship.pincode, "state": ship.state}
        return {"name": (self.bill_name or party.name)[:100], "address": (party.address1 or "")[:100],
                "place": (party.city or "")[:50], "pincode": party.pincode or "", "state": party.state}

    def ewb_transaction_type(self):
        """1 regular, 2 bill-to ship-to, 3 bill-from dispatch-from, 4 both (NIC e-way bill transaction types)."""
        ship = 2 if self.ship_to_id else 0
        disp = 3 if self.dispatch_from() else 0
        return {0: 1, 2: 2, 3: 3, 5: 4}[ship + disp]


class SalesInvoiceLine(TaxLine):
    invoice = models.ForeignKey(SalesInvoice, on_delete=models.CASCADE, related_name="lines")
    customer_item_code = models.CharField(max_length=40, blank=True)
    order_line = models.ForeignKey(
        CustomerOrderLine, null=True, blank=True, on_delete=models.PROTECT, related_name="invoice_lines"
    )


class JobWorkReturn(models.Model):
    """Which customer challan (job work receipt line) the parts on a job work invoice line came in on.

    Filled oldest challan first when the invoice is saved; printed as the invoice's
    "Job work only" annexure and used for the pending challan balance."""

    invoice = models.ForeignKey(SalesInvoice, on_delete=models.CASCADE, related_name="job_work_returns")
    invoice_line = models.ForeignKey(SalesInvoiceLine, on_delete=models.CASCADE, related_name="job_work_returns")
    receipt_line = models.ForeignKey("gate.JobWorkReceiptLine", on_delete=models.PROTECT, related_name="returns")
    qty = models.DecimalField(max_digits=14, decimal_places=3)
    rate = models.DecimalField(max_digits=14, decimal_places=4, default=0, help_text="Value per unit on the customer's challan")
    value = models.DecimalField(max_digits=16, decimal_places=2, default=0)

    class Meta:
        ordering = ["invoice_line__line_no", "id"]


class SalesNote(TaxDocument):
    class NoteType(models.TextChoices):
        CREDIT = "CN", "Credit note"
        DEBIT = "DN", "Debit note"

    class Reason(models.TextChoices):
        RATE = "RATE", "Rate difference"
        REJECTION = "REJ", "Rejection / return"
        WRONG = "WRONG", "Wrong bill / correction"
        SHORT = "SHORT", "Short supply"
        OTHER = "OTHER", "Other"

    class GstReason(models.TextChoices):
        """The reason the GST return asks for (CMC BILLMAS_DC.REASON_FOR)."""
        SALES_RETURN = "01", "01 Sales return"
        DISCOUNT = "02", "02 Post sale discount"
        DEFICIENCY = "03", "03 Deficiency in service"
        CORRECTION = "04", "04 Correction in invoice"
        POS_CHANGE = "05", "05 Change in place of supply"
        FINALIZATION = "06", "06 Finalization of provisional assessment"
        OTHERS = "07", "07 Others"

    note_type = models.CharField(max_length=2, choices=NoteType.choices)
    against_invoice = models.ForeignKey(SalesInvoice, null=True, blank=True, on_delete=models.PROTECT, related_name="notes")
    reason = models.CharField(max_length=5, choices=Reason.choices, default=Reason.RATE)
    gst_reason = models.CharField(max_length=2, choices=GstReason.choices, blank=True)
    customer_ref_no = models.CharField(max_length=30, blank=True,
                                       help_text="The customer's own debit note number this note answers (CMC DNCN_NO)")
    customer_ref_date = models.DateField(null=True, blank=True, help_text="Date of the customer's debit note (CMC DNCN_DT)")
    location = models.ForeignKey(
        "masters.Location", null=True, blank=True, on_delete=models.PROTECT, help_text="Receive returned goods into"
    )

    class Meta(TaxDocument.Meta):
        constraints = [
            models.UniqueConstraint(
                fields=["company", "financial_year", "number"], condition=~Q(number=""), name="uniq_note_number"
            )
        ]
        permissions = [("post_salesnote", "Can post debit/credit note"), ("cancel_salesnote", "Can cancel debit/credit note")]

    def __str__(self):
        return f"{self.get_note_type_display()} {self.number or '(draft #%s)' % self.pk}"

    @property
    def returns_stock(self):
        return self.note_type == self.NoteType.CREDIT and self.reason == self.Reason.REJECTION

    @property
    def puts_parts_back(self):
        """On a job work bill, the parts it credits count as still with us, on the challans the bill took them from.
        CMC does this for wrong-bill notes (D_TYPE S: 96 knock-off rows, 87,751 parts) without any stock entry; the
        app also does it for rejection returns, whose parts come back into stock."""
        return self.note_type == self.NoteType.CREDIT and self.reason in (self.Reason.REJECTION, self.Reason.WRONG)

    def get_gst_reason(self):
        """The GST reason, or the usual one for the note's reason when none was picked."""
        if self.gst_reason:
            return self.gst_reason
        if self.reason == self.Reason.REJECTION:
            return self.GstReason.SALES_RETURN
        if self.reason == self.Reason.WRONG:
            return self.GstReason.CORRECTION
        return self.GstReason.OTHERS


class SalesNoteLine(TaxLine):
    note = models.ForeignKey(SalesNote, on_delete=models.CASCADE, related_name="lines")
    against_line = models.ForeignKey(
        SalesInvoiceLine, null=True, blank=True, on_delete=models.PROTECT, related_name="note_lines",
        help_text="The bill line this line corrects (CMC REF_BILLDATAID)",
    )
