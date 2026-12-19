from django.contrib import admin
from django.http import JsonResponse
from django.urls import include, path


def health(request):
    return JsonResponse({"status": "ok"})


urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/health/", health),
    path("api/platform/", include("apps.console.urls")),
    path("api/", include("apps.core.urls")),
    path("api/masters/", include("apps.masters.urls")),
    path("api/accounts/", include("apps.accounts.urls")),
    path("api/inventory/", include("apps.inventory.urls")),
    path("api/sales/", include("apps.sales.urls")),
    path("api/gst/", include("apps.gst.urls")),
    path("api/gate/", include("apps.gate.urls")),
    path("api/purchase/", include("apps.purchase.urls")),
    path("api/despatch/", include("apps.despatch.urls")),
    path("api/production/", include("apps.production.urls")),
]
