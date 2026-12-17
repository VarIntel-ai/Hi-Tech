from django.urls import path
from rest_framework.routers import DefaultRouter

from . import branding, home, home_layout, jobwork_board, network, users, views

router = DefaultRouter()
router.register("states", views.StateViewSet)
router.register("companies", views.CompanyViewSet)
router.register("financial-years", views.FinancialYearViewSet)
router.register("number-series", views.NumberSeriesViewSet)
router.register("audit-logs", views.AuditLogViewSet)
router.register("users", users.UserViewSet, basename="user")

urlpatterns = [
    path("pincodes/", views.pincode),
    path("auth/login/", views.login),
    path("auth/logout/", views.logout),
    path("auth/me/", views.me),
    path("auth/change-password/", users.change_password),
    path("branding/", branding.branding),
    path("branding/logo/", branding.logo),
    path("login-network/", network.setting),
    path("home/", home.home),
    path("home/layout/", home_layout.layout),
    path("home/search/", home.search),
    path("home/management/", home.management),
    path("home/management/job-work/", jobwork_board.job_work_board),
    path("home/order-stock/", home.order_stock),
    *router.urls,
]
