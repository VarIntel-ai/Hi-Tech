"""Stock movements (legacy MIMAS/MIDATA issues and receipts)."""

from decimal import Decimal

from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models
from django.db.models import F, Sum

from apps.core.models import Company, FinancialYear, NumberSeries


class StockMovement(models.Model):
    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="stock_movements")
    location = models.ForeignKey("masters.Location", on_delete=models.PROTECT, related_name="stock_movements")
    date = models.DateField()
    qty_in = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    qty_out = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    rate = models.DecimalField(max_digits=14, decimal_places=4, default=0)
    reference = models.CharField(max_length=60, blank=True)
    source_model = models.CharField(max_length=60, blank=True)
    source_id = models.PositiveBigIntegerField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["date", "id"]
        indexes = [
            models.Index(fields=["company", "item", "location", "date"]),
            models.Index(fields=["source_model", "source_id"]),
        ]
        constraints = [
            models.CheckConstraint(condition=models.Q(qty_in__gte=0) & models.Q(qty_out__gte=0), name="stockmovement_qty_not_negative"),
        ]

    def __str__(self):
        return f"{self.date} {self.item_id} +{self.qty_in} -{self.qty_out}"


def lock_stock(item, location):
    """Make other transactions touching this item and store wait until this one finishes,
    so two documents can't both pass the "enough stock" check. Call inside transaction.atomic()."""
    from django.db import connection

    if connection.vendor == "postgresql":
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_advisory_xact_lock(%s, %s)", [item.pk % 2147483647, location.pk % 2147483647])


def stock_on_hand(item, location=None, upto=None, lock=False):
    if lock and location is not None:
        lock_stock(item, location)
    qs = StockMovement.objects.filter(item=item)
    if location is not None:
        qs = qs.filter(location=location)
    if upto is not None:
        qs = qs.filter(date__lte=upto)
    value = qs.aggregate(qty=Sum(F("qty_in") - F("qty_out")))["qty"]
    return value or Decimal(0)


class StockDocStatus(models.TextChoices):
    DRAFT = "D", "Draft"
    POSTED = "P", "Posted"
    CANCELLED = "X", "Cancelled"


class StockIssue(models.Model):
    """Non-returnable issue (legacy "Non Returnable Issue" / NRGP): material that leaves stock for good
    without a sale, e.g. scrap handed over, samples, consumables given out."""

    class Reason(models.TextChoices):
        SCRAP = "SCRAP", "Scrap / rejection"
        SAMPLE = "SAMPLE", "Sample"
        CONSUMED = "CONS", "Used in the plant"
        RETURN_AS_IS = "RET", "Sent back to the customer unprocessed"
        OTHER = "OTH", "Other"

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    financial_year = models.ForeignKey(FinancialYear, on_delete=models.PROTECT)
    series = models.ForeignKey(NumberSeries, on_delete=models.PROTECT)
    number = models.CharField(max_length=16)
    date = models.DateField()
    party = models.ForeignKey("masters.Party", null=True, blank=True, on_delete=models.PROTECT, related_name="stock_issues")
    issued_to = models.CharField(max_length=100, blank=True, help_text="Person or department the material was handed to")
    reason = models.CharField(max_length=6, choices=Reason.choices, default=Reason.OTHER)
    vehicle_no = models.CharField(max_length=15, blank=True)
    remarks = models.CharField(max_length=300, blank=True)
    status = models.CharField(max_length=1, choices=StockDocStatus.choices, default=StockDocStatus.DRAFT)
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
        permissions = [("post_stockissue", "Can post non-returnable issue"), ("cancel_stockissue", "Can cancel non-returnable issue")]

    def __str__(self):
        return f"Non-returnable issue {self.number}"


class StockIssueLine(models.Model):
    issue = models.ForeignKey(StockIssue, on_delete=models.CASCADE, related_name="lines")
    line_no = models.PositiveSmallIntegerField()
    item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="+")
    location = models.ForeignKey("masters.Location", on_delete=models.PROTECT, related_name="+")
    qty = models.DecimalField(max_digits=14, decimal_places=3, validators=[MinValueValidator(0)])
    rate = models.DecimalField(max_digits=14, decimal_places=4, default=0, validators=[MinValueValidator(0)])
    remarks = models.CharField(max_length=200, blank=True)

    class Meta:
        ordering = ["line_no"]
        constraints = [models.CheckConstraint(condition=models.Q(qty__gt=0), name="stockissueline_qty_positive")]


class ItemMerge(models.Model):
    """Item merging (legacy "Item Merging"): move stock from one item code to another,
    e.g. when the same part was opened twice under two codes."""

    company = models.ForeignKey(Company, on_delete=models.PROTECT)
    financial_year = models.ForeignKey(FinancialYear, on_delete=models.PROTECT)
    series = models.ForeignKey(NumberSeries, on_delete=models.PROTECT)
    number = models.CharField(max_length=16)
    date = models.DateField()
    from_item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="merged_out")
    to_item = models.ForeignKey("masters.Item", on_delete=models.PROTECT, related_name="merged_in")
    location = models.ForeignKey("masters.Location", on_delete=models.PROTECT, related_name="+")
    qty = models.DecimalField(max_digits=14, decimal_places=3)
    retire_from_item = models.BooleanField(default=False, help_text="Switch the old item code off after merging")
    remarks = models.CharField(max_length=300, blank=True)
    status = models.CharField(max_length=1, choices=StockDocStatus.choices, default=StockDocStatus.DRAFT)
    posted_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    posted_at = models.DateTimeField(null=True, blank=True)
    cancel_reason = models.CharField(max_length=200, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-date", "-id"]
        unique_together = [("company", "financial_year", "number")]
        constraints = [
            models.CheckConstraint(condition=models.Q(qty__gt=0), name="itemmerge_qty_positive"),
            models.CheckConstraint(condition=~models.Q(from_item=models.F("to_item")), name="itemmerge_different_items"),
        ]
        permissions = [("post_itemmerge", "Can post item merging"), ("cancel_itemmerge", "Can cancel item merging")]

    def __str__(self):
        return f"Item merging {self.number}"
