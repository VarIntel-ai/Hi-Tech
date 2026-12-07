from django.urls import path
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register("orders", views.CustomerOrderViewSet)
router.register("invoices", views.SalesInvoiceViewSet)
router.register("notes", views.SalesNoteViewSet)
urlpatterns = [
    path("sales-register/", views.sales_register),
    path("dashboard/", views.dashboard),
    *router.urls,
]
