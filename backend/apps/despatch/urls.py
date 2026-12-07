from django.urls import path
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register("schedules", views.MonthlyScheduleViewSet)
router.register("delivery-instructions", views.DeliveryInstructionViewSet)
router.register("packing-lists", views.PackingListViewSet)
urlpatterns = [
    path("billable/", views.billable),
    path("autopack/", views.autopack),
    path("expire/", views.expire),
    path("expired/", views.expired_lines),
    path("planning/", views.despatch_planning),
    path("schedule-performance/", views.schedule_performance),
    *router.urls,
]
