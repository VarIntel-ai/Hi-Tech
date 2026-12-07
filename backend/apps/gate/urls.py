from django.urls import path
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register("entries", views.GateEntryViewSet)
router.register("job-work-receipts", views.JobWorkReceiptViewSet)
urlpatterns = [
    path("pending-challans/", views.pending_challans),
    path("job-work-register/", views.job_work_register),
    path("job-work-stock-register/", views.job_work_stock_register),
    *router.urls,
]
