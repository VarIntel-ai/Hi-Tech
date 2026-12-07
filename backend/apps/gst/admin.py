from django.contrib import admin

from .models import EInvoice


@admin.register(EInvoice)
class EInvoiceAdmin(admin.ModelAdmin):
    list_display = ["company", "invoice", "note", "status", "irn", "ewb_no", "attempts", "updated_at"]
    list_filter = ["status", "company"]
