from django.contrib import admin

from .models import Hsn, HsnRate, Item, Location, Rack, Party, PartyAddress, PartyItem, Uom


class HsnRateInline(admin.TabularInline):
    model = HsnRate
    extra = 1


@admin.register(Hsn)
class HsnAdmin(admin.ModelAdmin):
    list_display = ["company", "code", "description", "is_service"]
    inlines = [HsnRateInline]


class AddressInline(admin.StackedInline):
    model = PartyAddress
    extra = 0


@admin.register(Party)
class PartyAdmin(admin.ModelAdmin):
    list_display = ["company", "code", "name", "gstin", "city", "state"]
    search_fields = ["code", "name", "gstin"]
    inlines = [AddressInline]


@admin.register(Item)
class ItemAdmin(admin.ModelAdmin):
    list_display = ["company", "code", "name", "item_type", "uom", "hsn", "sale_rate"]
    search_fields = ["code", "name"]


admin.site.register([Uom, Location, Rack, PartyItem])
