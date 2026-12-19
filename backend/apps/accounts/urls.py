from django.urls import path
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register("account-groups", views.AccountGroupViewSet)
router.register("ledgers", views.LedgerAccountViewSet)
router.register("vouchers", views.VoucherViewSet)
router.register("outstanding", views.OpenItemViewSet)
router.register("account-vouchers", views.AccountVoucherViewSet)
router.register("adjustments", views.AdjustmentViewSet)
router.register("tds-sections", views.TdsSectionViewSet)
urlpatterns = [
    path("party-bills/", views.party_bills),
    path("books/", views.books),
    path("reports/trial-balance/", views.trial_balance),
    path("reports/profit-loss/", views.profit_loss),
    path("reports/balance-sheet/", views.balance_sheet),
    path("reports/day-book/", views.day_book),
    path("reports/bank-reco/", views.bank_reco),
    path("reports/tally-export/", views.tally_export),
    path("reports/tds-register/", views.tds_register),
    path("reports/depreciation/", views.depreciation_schedule),
    path("reports/depreciation/journal/", views.depreciation_journal),
    *router.urls,
]
