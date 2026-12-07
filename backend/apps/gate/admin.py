from django.contrib import admin

from .models import GateEntry, GateEntryLine, JobWorkReceipt, JobWorkReceiptLine


class GateLineInline(admin.TabularInline):
    model = GateEntryLine
    extra = 0


@admin.register(GateEntry)
class GateEntryAdmin(admin.ModelAdmin):
    list_display = ["company", "number", "entry_at", "entry_type", "party", "challan_no", "status"]
    list_filter = ["company", "entry_type", "status"]
    search_fields = ["number", "challan_no", "party__name"]
    inlines = [GateLineInline]


class ReceiptLineInline(admin.TabularInline):
    model = JobWorkReceiptLine
    extra = 0


@admin.register(JobWorkReceipt)
class JobWorkReceiptAdmin(admin.ModelAdmin):
    list_display = ["company", "number", "date", "party", "challan_no", "status"]
    list_filter = ["company", "status"]
    inlines = [ReceiptLineInline]
