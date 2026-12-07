from django.contrib import admin

from .models import MaterialReceipt, PurchaseBill, PurchaseOrder

admin.site.register([PurchaseOrder, MaterialReceipt, PurchaseBill])
