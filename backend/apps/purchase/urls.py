from django.urls import path
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register("orders", views.PurchaseOrderViewSet)
router.register("receipts", views.MaterialReceiptViewSet)
router.register("bills", views.PurchaseBillViewSet)
router.register("indents", views.IndentViewSet)
router.register("incoming-inspections", views.IncomingInspectionViewSet)
router.register("returns", views.PurchaseReturnViewSet)
urlpatterns = [
    path("pending-mrn/", views.pending_mrn),
    path("calculate/", views.calculate),
    *router.urls,
]
