from django.urls import path
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register("issues", views.StockIssueViewSet)
router.register("item-merges", views.ItemMergeViewSet)
router.register("returnable-issues", views.ReturnableIssueViewSet)

urlpatterns = [
    path("stock-summary/", views.stock_summary),
    path("opening-stock/", views.opening_stock),
    path("daily-stock-register/", views.daily_stock_register),
    path("stock-ledger/", views.stock_ledger),
    *router.urls,
]
