from django.urls import path
from rest_framework.routers import DefaultRouter

from . import home, users, views

router = DefaultRouter()
router.register("states", views.StateViewSet)
router.register("companies", views.CompanyViewSet)
router.register("financial-years", views.FinancialYearViewSet)
router.register("number-series", views.NumberSeriesViewSet)
router.register("audit-logs", views.AuditLogViewSet)
router.register("users", users.UserViewSet, basename="user")

urlpatterns = [
    path("app/version/", views.app_version),
    path("auth/login/", views.login),
    path("auth/logout/", views.logout),
    path("auth/me/", views.me),
    path("auth/change-password/", users.change_password),
    path("home/", home.home),
    path("home/search/", home.search),
    path("home/management/", home.management),
    path("home/order-stock/", home.order_stock),
    *router.urls,
]
