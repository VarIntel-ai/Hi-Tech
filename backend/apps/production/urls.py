from django.urls import path
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register("machines", views.MachineViewSet)
router.register("operators", views.OperatorViewSet)
router.register("shifts", views.ShiftViewSet)
router.register("reasons", views.ReasonViewSet)
router.register("boms", views.BomViewSet)
router.register("check-sheets", views.InspectionPlanViewSet)
router.register("work-orders", views.WorkOrderViewSet)
router.register("entries", views.ProductionEntryViewSet)
router.register("inspections", views.InspectionViewSet)
urlpatterns = [
    path("settings/", views.quality_settings),
    path("plan/", views.schedule_plan),
    path("plan/work-orders/", views.plan_work_orders),
    path("shortage/", views.material_shortage),
    path("reports/register/", views.production_register),
    path("reports/plan-vs-actual/", views.plan_vs_actual),
    path("reports/rejection-analysis/", views.rejection_analysis),
    *router.urls,
]
