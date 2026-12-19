from django.urls import path
from rest_framework.routers import DefaultRouter

from . import copies, views

router = DefaultRouter()
router.register("entries", views.GateEntryViewSet)
router.register("entry-lines", views.GateLineRegisterViewSet, basename="gate-entry-line")
router.register("job-work-receipts", views.JobWorkReceiptViewSet)
router.register("nrgp", views.NrgpChallanViewSet)
urlpatterns = [
    path("copies/", copies.copies),
    path("copies/<int:pk>/", copies.delete),
    path("copies/<int:pk>/file/", copies.copy_file),
    path("copies/<int:pk>/attach/", copies.attach),
    path("pending-challans/", views.pending_challans),
    path("process-chain/", views.process_chain),
    path("job-work-register/", views.job_work_register),
    path("job-work-stock-register/", views.job_work_stock_register),
    *router.urls,
]
