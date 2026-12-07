from django.urls import path
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register("einvoices", views.EInvoiceViewSet)
router.register("eway-bills", views.EwayBillViewSet)
urlpatterns = [path("gstr1/", views.gstr1_view), *router.urls]
