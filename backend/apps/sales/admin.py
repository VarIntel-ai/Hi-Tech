from django.contrib import admin

from .models import CustomerOrder, CustomerOrderLine, SalesInvoice, SalesInvoiceLine, SalesNote, SalesNoteLine


class InvoiceLineInline(admin.TabularInline):
    model = SalesInvoiceLine
    extra = 0


@admin.register(SalesInvoice)
class SalesInvoiceAdmin(admin.ModelAdmin):
    list_display = ["company", "number", "date", "bill_name", "grand_total", "status"]
    list_filter = ["company", "status", "invoice_type"]
    search_fields = ["number", "bill_name"]
    inlines = [InvoiceLineInline]


class NoteLineInline(admin.TabularInline):
    model = SalesNoteLine
    extra = 0


@admin.register(SalesNote)
class SalesNoteAdmin(admin.ModelAdmin):
    list_display = ["company", "note_type", "number", "date", "bill_name", "grand_total", "status"]
    inlines = [NoteLineInline]


class OrderLineInline(admin.TabularInline):
    model = CustomerOrderLine
    extra = 0


@admin.register(CustomerOrder)
class CustomerOrderAdmin(admin.ModelAdmin):
    list_display = ["company", "number", "date", "party", "status"]
    inlines = [OrderLineInline]
