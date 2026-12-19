"""Settings of the whole organisation (core.GroupSettings): for now whether its units share one item list (STK-04).
Anyone signed in may read them (screens need to know); changing them needs the right to change company settings."""

from rest_framework import permissions
from rest_framework.decorators import api_view, permission_classes
from rest_framework.response import Response

from . import audit
from .context import user_companies
from .models import Company, GroupSettings
from .permissions import require_perm


def _data(request, settings):
    mine = set(user_companies(request.user).values_list("pk", flat=True))
    return {
        "shared_item_list": settings.shared_item_list,
        # Every unit of the organisation, for the item form's ticks; `may_use` = this user may tick or untick it.
        "units": [{"id": c.pk, "code": c.code, "name": c.name, "may_use": c.pk in mine}
                  for c in Company.objects.filter(is_active=True).order_by("code")],
    }


@api_view(["GET", "PATCH"])
@permission_classes([permissions.IsAuthenticated])
def group_settings(request):
    from apps.masters import shared_items

    if request.method == "GET":
        return Response(_data(request, GroupSettings.get()))
    require_perm(request, "core.change_company")
    settings = GroupSettings.get()
    if "shared_item_list" in request.data:
        wanted = str(request.data.get("shared_item_list")).lower() in ("1", "true", "yes")
        before = settings.shared_item_list
        try:
            settings = shared_items.switch(wanted)
        except shared_items.SharedListConflicts as exc:
            return Response({"detail": exc.messages[0], "conflicts": exc.found}, status=400)
        if before != wanted:
            audit.record("UPDATE", settings, request=request, changes={"shared_item_list": [before, wanted]})
    return Response(_data(request, settings))


@api_view(["GET"])
@permission_classes([permissions.IsAuthenticated])
def shared_item_conflicts(request):
    """Before switching on: the item codes that mean different items in different units."""
    from apps.masters import shared_items

    return Response({"conflicts": shared_items.conflicts()})
