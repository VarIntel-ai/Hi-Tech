from django.urls import path
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register("orders", views.PurchaseOrderViewSet)
router.register("receipts", views.MaterialReceiptViewSet)
router.register("bills", views.PurchaseBillViewSet)
urlpatterns = [
    path("pending-mrn/", views.pending_mrn),
    path("calculate/", views.calculate),
    *router.urls,
]
