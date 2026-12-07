from django.urls import path
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register("states", views.StateViewSet)
router.register("companies", views.CompanyViewSet)
router.register("financial-years", views.FinancialYearViewSet)
router.register("number-series", views.NumberSeriesViewSet)
router.register("audit-logs", views.AuditLogViewSet)

urlpatterns = [
    path("auth/login/", views.login),
    path("auth/logout/", views.logout),
    path("auth/me/", views.me),
    *router.urls,
]
