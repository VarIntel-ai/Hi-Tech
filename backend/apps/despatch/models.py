"""Schedules, delivery instructions, packing lists and despatch.

Legacy mapping:
- MSCHMAS/MSCHDATA (S5033 Item Wise Schedule Entry) -> MonthlySchedule/Line
- DIMAS/DIDATA (S5004 DI Schedule Entry) -> DeliveryInstruction/Line
- PACKMAS/PACKDATA (S5016 Packing List Entry) -> PackingList/Line
- PACKDATA.BILLDATAID (set by Autopack, S5045) -> PackingLine.invoice
- PACKDATA E_YN (S5054 Packing List Expire) -> PackingLine.expired_at
"""

from decimal import Decimal

from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.db.models import Q, Sum

from apps.core.models import Company, FinancialYear, NumberSeries
from apps.sales.models import DocStatus
from apps.core.tenancy import OrgStamped

ZERO = Decimal(0)


def _active_packing(qs):
    """Packing lines that still count: list not cancelled, line not expired."""
    return qs.filter(packing_list__status=PackingList.Status.ACTIVE, expired_at__isnull=True)


class MonthlySchedule(OrgStamped):
    """A customer's monthly schedule: quantity per item per day, plus two months tentative."""

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    party = models.ForeignKey("masters.Party", on_delete=models.PROTECT, related_name="schedules")
    year = models.PositiveSmallIntegerField(validators=[MinValueValidator(2000), MaxValueValidator(2100)])
    month = models.PositiveSmallIntegerField(validators=[MinValueValidator(1), MaxValueValidator(12)])
    schedule_date = models.DateField(help_text="Date the customer issued or revised the schedule")
    remarks = models.CharField(max_length=300, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-year", "-month", "party__name"]
        constraints = [models.UniqueConstraint(fields=["company", "party", "year", "month"], name="uniq_monthly_schedule")]

    def __str__(self):
        return f"Schedule {self.month:02d}/{self.year} {self.party.code}"


class MonthlyScheduleLine(OrgStamped):
    schedule = models.ForeignKey(MonthlySchedule, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    days = models.JSONField(default=dict, help_text='Quantity per day of month, e.g. {"5": "200"}')
    tentative_1 = models.DecimalField(max_digits=14, decimal_places=3, default=0, help_text="Next month (tentative)")
    tentative_2 = models.DecimalField(max_digits=14, decimal_places=3, default=0, help_text="Month after (tentative)")
    remarks = models.CharField(max_length=200, blank=True)

    class Meta:
        ordering = ["line_no"]
        constraints = [models.UniqueConstraint(fields=["schedule", "item"], name="uniq_schedule_item")]

    @property
    def total(self):
        return sum((Decimal(str(v)) for v in self.days.values()), ZERO)


class DeliveryInstruction(OrgStamped):
    """The customer's delivery instructions (DI) for one day. Keyed by party and date, as in the old screen."""

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    party = models.ForeignKey("masters.Party", on_delete=models.PROTECT, related_name="delivery_instructions")
    date = models.DateField()
    remarks = models.CharField(max_length=300, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-date", "party__name"]
        constraints = [models.UniqueConstraint(fields=["company", "party", "date"], name="uniq_di_party_date")]

    def __str__(self):
        return f"DI {self.party.code} {self.date}"


class DeliveryInstructionLine(OrgStamped):
    di = models.ForeignKey(DeliveryInstruction, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    di_no = models.CharField(max_length=40, help_text="The customer's DI number")
    qty = models.DecimalField(max_digits=14, decimal_places=3)
    tentative_qty = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    unload_time = models.CharField(max_length=10, blank=True, help_text="Unloading time at the customer, e.g. 14:30")
    removal_at = models.DateTimeField(null=True, blank=True, help_text="When the goods must leave our plant")
    unload_location = models.CharField(max_length=40, blank=True, help_text="Customer's dock / location / remark")
    batch_no = models.CharField(max_length=30, blank=True)

    class Meta:
        ordering = ["line_no"]

    def __str__(self):
        return f"DI {self.di_no} / {self.item.code}"

    def packed_qty(self, exclude_packing=None):
        qs = _active_packing(self.packing_lines.all())
        if exclude_packing is not None:
            qs = qs.exclude(packing_list=exclude_packing)
        return qs.aggregate(q=Sum("qty"))["q"] or ZERO

    def invoiced_qty(self):
        return self.packing_lines.filter(invoice__status=DocStatus.POSTED).aggregate(q=Sum("qty"))["q"] or ZERO


class PackingList(OrgStamped):
    class Status(models.TextChoices):
        ACTIVE = "A", "Active"
        CANCELLED = "X", "Cancelled"

    class PackType(models.TextChoices):
        CARTON = "CARTON", "Carton box"
        WOODEN = "WOODEN", "Wooden box"
        PALLET = "PALLET", "Pallet"
        BAG = "BAG", "Bag"
        BUNDLE = "BUNDLE", "Bundle"
        REEL = "REEL", "Reel"
        LOOSE = "LOOSE", "Loose"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    financial_year = models.ForeignKey(FinancialYear, on_delete=models.PROTECT)
    series = models.ForeignKey(NumberSeries, on_delete=models.PROTECT)
    number = models.CharField(max_length=16)
    date = models.DateField()
    party = models.ForeignKey("masters.Party", on_delete=models.PROTECT, related_name="packing_lists")
    ship_to = models.ForeignKey("masters.PartyAddress", null=True, blank=True, on_delete=models.PROTECT, help_text="Consignee")
    location = models.ForeignKey("masters.Location", on_delete=models.PROTECT, help_text="Despatch from")
    rack = models.CharField(max_length=20, blank=True)
    pack_type = models.CharField(max_length=6, choices=PackType.choices, default=PackType.CARTON)
    removal_at = models.DateTimeField(null=True, blank=True, help_text="Planned date and time of despatch")
    transporter_name = models.CharField(max_length=100, blank=True)
    vehicle_no = models.CharField(max_length=15, blank=True)
    tare_weight_kg = models.DecimalField(max_digits=12, decimal_places=3, default=0, help_text="Packing material weight")
    net_weight_kg = models.DecimalField(max_digits=12, decimal_places=3, default=0)
    gross_weight_kg = models.DecimalField(max_digits=12, decimal_places=3, default=0)
    remarks = models.CharField(max_length=300, blank=True)
    status = models.CharField(max_length=1, choices=Status.choices, default=Status.ACTIVE)
    cancel_reason = models.CharField(max_length=200, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-date", "-id"]
        constraints = [models.UniqueConstraint(fields=["company", "financial_year", "number"], name="uniq_packing_number")]
        permissions = [("cancel_packinglist", "Can cancel packing list"), ("expire_packingline", "Can expire packing list lines")]

    def __str__(self):
        return f"Packing list {self.number}"

    @property
    def is_billed(self):
        return self.lines.filter(invoice__isnull=False).exclude(invoice__status=DocStatus.CANCELLED).exists()


class PackingLine(OrgStamped):
    packing_list = models.ForeignKey(PackingList, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    order_line = models.ForeignKey("sales.CustomerOrderLine", on_delete=models.PROTECT, related_name="packing_lines")
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    qty = models.DecimalField(max_digits=14, decimal_places=3)
    pack_qty = models.DecimalField(max_digits=12, decimal_places=3, default=0, help_text="Quantity per packet")
    packets = models.PositiveIntegerField(default=0)
    rate = models.DecimalField(max_digits=14, decimal_places=4, help_text="Order rate at the time of packing")
    net_weight_kg = models.DecimalField(max_digits=12, decimal_places=3, default=0)
    di_line = models.ForeignKey(DeliveryInstructionLine, null=True, blank=True, on_delete=models.PROTECT, related_name="packing_lines")
    invoice = models.ForeignKey("sales.SalesInvoice", null=True, blank=True, on_delete=models.SET_NULL, related_name="packing_lines")
    expired_at = models.DateTimeField(null=True, blank=True)
    expired_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    remarks = models.CharField(max_length=200, blank=True)

    class Meta:
        ordering = ["line_no"]
        indexes = [models.Index(fields=["invoice"]), models.Index(fields=["expired_at"])]

    def __str__(self):
        return f"{self.packing_list.number}/{self.line_no}"


def packed_unbilled_qty(order_line, exclude_packing=None):
    """Quantity packed against an order line but not yet on a posted invoice (it is reserved)."""
    qs = _active_packing(order_line.packing_lines.all()).exclude(invoice__status=DocStatus.POSTED)
    if exclude_packing is not None:
        qs = qs.exclude(packing_list=exclude_packing)
    return qs.aggregate(q=Sum("qty"))["q"] or ZERO


def order_line_balance(order_line, exclude_packing=None):
    """Quantity still to pack on an order line; None for an open-ended line (qty 0)."""
    if order_line.closed:
        return ZERO  # short-closed: nothing more to pack
    if order_line.is_open_ended:
        return None
    return order_line.qty - order_line.invoiced_qty() - packed_unbilled_qty(order_line, exclude_packing)


def reserved_stock(item, location, exclude_packing=None, exclude_invoice=None):
    """Stock held by packing lists that are not yet invoiced (the invoice issues the stock)."""
    qs = _active_packing(PackingLine.objects.filter(item=item, packing_list__location=location)).filter(
        Q(invoice__isnull=True) | Q(invoice__status=DocStatus.DRAFT))
    if exclude_packing is not None:
        qs = qs.exclude(packing_list=exclude_packing)
    if exclude_invoice is not None:
        qs = qs.exclude(invoice=exclude_invoice)
    return qs.aggregate(q=Sum("qty"))["q"] or ZERO
