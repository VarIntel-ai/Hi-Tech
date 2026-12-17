from django.contrib import admin

from .models import AuditLog, Company, CompanyMembership, DocumentRevision, FinancialYear, NumberSeries, PlatformLimits, State


class MembershipInline(admin.TabularInline):
    model = CompanyMembership
    extra = 1


@admin.register(Company)
class CompanyAdmin(admin.ModelAdmin):
    list_display = ["code", "name", "gstin", "city", "state", "einvoice_enabled", "is_active"]
    inlines = [MembershipInline]


@admin.register(FinancialYear)
class FinancialYearAdmin(admin.ModelAdmin):
    list_display = ["company", "name", "start_date", "end_date", "is_closed", "locked_until"]
    list_filter = ["company"]


@admin.register(NumberSeries)
class NumberSeriesAdmin(admin.ModelAdmin):
    list_display = ["company", "financial_year", "doc_type", "code", "prefix", "next_number", "reset_period", "is_default"]
    list_filter = ["company", "doc_type"]


@admin.register(AuditLog)
class AuditLogAdmin(admin.ModelAdmin):
    list_display = ["created_at", "user", "company", "action", "model", "object_repr"]
    list_filter = ["action", "company"]
    readonly_fields = [f.name for f in AuditLog._meta.fields]

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


admin.site.register(State)
admin.site.site_header = "ERP administration"


@admin.register(PlatformLimits)
class PlatformLimitsAdmin(admin.ModelAdmin):
    list_display = ["max_companies", "max_plants", "max_users", "note", "updated_at"]

    def has_module_permission(self, request):
        return request.user.is_superuser

    def has_add_permission(self, request):
        return request.user.is_superuser and not PlatformLimits.objects.exists()

    def has_view_permission(self, request, obj=None):
        return request.user.is_superuser

    def has_change_permission(self, request, obj=None):
        return request.user.is_superuser

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(DocumentRevision)
class DocumentRevisionAdmin(admin.ModelAdmin):
    list_display = ["model", "doc_no", "doc_date", "revision", "company"]
    list_filter = ["model"]
    search_fields = ["doc_no", "object_id"]
    readonly_fields = [f.name for f in DocumentRevision._meta.fields]

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False
