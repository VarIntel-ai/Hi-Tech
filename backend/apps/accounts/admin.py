from django.contrib import admin

from .models import AccountGroup, LedgerAccount, OpenItem, Voucher, VoucherLine


class VoucherLineInline(admin.TabularInline):
    model = VoucherLine
    extra = 0


@admin.register(Voucher)
class VoucherAdmin(admin.ModelAdmin):
    list_display = ["company", "voucher_type", "number", "date", "is_cancelled"]
    inlines = [VoucherLineInline]


admin.site.register([AccountGroup, LedgerAccount, OpenItem])
