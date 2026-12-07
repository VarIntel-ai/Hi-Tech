from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register("uoms", views.UomViewSet)
router.register("hsn", views.HsnViewSet)
router.register("locations", views.LocationViewSet)
router.register("items", views.ItemViewSet)
router.register("parties", views.PartyViewSet)
router.register("party-items", views.PartyItemViewSet)
router.register("supplier-groups", views.SupplierGroupViewSet)
router.register("party-categories", views.PartyCategoryViewSet)
urlpatterns = router.urls
