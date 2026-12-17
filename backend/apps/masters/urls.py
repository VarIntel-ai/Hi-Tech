from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register("uoms", views.UomViewSet)
router.register("hsn", views.HsnViewSet)
router.register("hsn-catalog", views.HsnCatalogViewSet)
router.register("item-groups", views.ItemGroupViewSet)
router.register("plants", views.PlantViewSet)
router.register("transporters", views.TransporterViewSet)
router.register("vehicles", views.VehicleViewSet)
router.register("locations", views.LocationViewSet)
router.register("racks", views.RackViewSet)
router.register("items", views.ItemViewSet)
router.register("parties", views.PartyViewSet)
router.register("party-items", views.PartyItemViewSet)
router.register("supplier-groups", views.SupplierGroupViewSet)
router.register("departments", views.DepartmentViewSet)
router.register("party-categories", views.PartyCategoryViewSet)
urlpatterns = router.urls
