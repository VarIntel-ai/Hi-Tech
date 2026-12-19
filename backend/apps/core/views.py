from django.conf import settings
from django.contrib.auth import authenticate
from rest_framework import mixins, permissions, status, viewsets
from rest_framework.decorators import action, api_view, permission_classes, throttle_classes
from rest_framework.response import Response

from . import audit
from .authentication import LoginThrottle, LoginUserThrottle, device_of, issue_token
from .base import CompanyScopedViewSet, with_units
from .context import get_companies, get_company, user_companies
from .permissions import require_perm
from .limits import limit_series
from .models import AuditLog, Company, FinancialYear, NumberSeries, SessionToken, State
from .serializers import (
    AuditLogSerializer,
    CompanySerializer,
    FinancialYearSerializer,
    NumberSeriesSerializer,
    StateSerializer,
    UserSerializer,
)


def _session_payload(user, token):
    companies = user_companies(user).prefetch_related("financial_years").select_related("state")
    default = user.memberships.filter(is_default=True).values_list("company_id", flat=True).first()
    return {
        "token": token.key,
        "user": UserSerializer(user).data,
        "companies": CompanySerializer(companies, many=True).data,
        "default_company": default,
        # The subscription (SYS-09): the app shows a warning after valid_until and is read-only after grace_until.
        "licence": _licence_payload(),
    }


@api_view(["GET"])
@permission_classes([permissions.AllowAny])
def app_version(request):
    """Which Android app versions this server works with. Asked by the app before sign-in, so it needs no login."""
    return Response({"min_version": settings.APP_MIN_VERSION, "latest_version": settings.APP_LATEST_VERSION})


def _licence_payload():
    from . import platform

    data = platform.licence()
    return {"state": data["state"], "valid_until": data["valid_until"] and data["valid_until"].isoformat(),
            "grace_until": data["grace_until"] and data["grace_until"].isoformat()}


@api_view(["POST"])
@permission_classes([permissions.AllowAny])
@throttle_classes([LoginThrottle, LoginUserThrottle])
def login(request):
    user = authenticate(request, username=request.data.get("username"), password=request.data.get("password"))
    if user is None or not user.is_active:
        audit.record("LOGIN", request=request, changes={"result": "failed", "username": str(request.data.get("username") or "")[:150]})
        return Response({"detail": "Invalid username or password."}, status=status.HTTP_400_BAD_REQUEST)
    from . import network

    why = network.refusal(user, request)
    if why:  # outside the office network (SYS-10)
        return network.refuse_login(user, request, why)
    device = device_of(request)
    token = issue_token(user, device)
    audit.record("LOGIN", user=user, request=request, changes={"device": device})
    return Response(_session_payload(user, token))


@api_view(["POST"])
@permission_classes([permissions.IsAuthenticated])
def logout(request):
    # Only this device's sign-in ends: the website stays signed in when the phone signs out, and the other way round.
    audit.record("LOGOUT", user=request.user, request=request)
    if request.auth is not None and hasattr(request.auth, "delete"):
        request.auth.delete()
    return Response(status=status.HTTP_204_NO_CONTENT)


@api_view(["GET"])
@permission_classes([permissions.IsAuthenticated])
def me(request):
    token = request.auth if hasattr(request.auth, "key") else issue_token(request.user, SessionToken.Device.WEB)
    return Response(_session_payload(request.user, token))


class StateViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = State.objects.all()
    serializer_class = StateSerializer
    pagination_class = None
    permission_classes = [permissions.IsAuthenticated]


@api_view(["GET"])
@permission_classes([permissions.IsAuthenticated])
def pincode(request):
    """`?code=122413` -> the states the PIN code is in (empty when it is not in the list), and `?state=` -> whether
    it fits that state, with the warning the address screens show."""
    from .pincodes import mismatch, states_of

    code = (request.query_params.get("code") or "").strip()
    states = states_of(code)
    state = State.objects.filter(pk=request.query_params.get("state")).first() if (request.query_params.get("state") or "").isdigit() else None
    return Response({"code": code, "known": bool(states), "states": [{"id": s.pk, "code": s.code, "name": s.name} for s in states],
                     "warning": mismatch(code, state) if state else ""})


class CompanyViewSet(mixins.CreateModelMixin, mixins.RetrieveModelMixin, mixins.UpdateModelMixin, mixins.ListModelMixin,
                     viewsets.GenericViewSet):
    """Users see the companies they belong to; only superusers or holders of change_company may edit."""

    queryset = Company.objects.select_related("state").prefetch_related("financial_years")
    serializer_class = CompanySerializer
    pagination_class = None
    search_fields = ["code", "name", "gstin"]

    def get_queryset(self):
        return super().get_queryset().filter(pk__in=user_companies(self.request.user).values("pk"))

    def perform_create(self, serializer):
        """A new company of this customer: within the plan's limit (checked by the serializer), with its starter data
        (year, series, units, HSN, stores) copied from one of the customer's companies the user works in."""
        from django.db import transaction
        from rest_framework.exceptions import ValidationError as ApiError

        from . import platform

        source_id = serializer.validated_data.pop("copy_from", None)
        mine = user_companies(self.request.user)
        source = mine.filter(pk=source_id).first() if source_id else None
        if source_id and source is None:
            raise ApiError({"copy_from": "Pick one of your own companies to copy from."})
        with transaction.atomic():
            instance = serializer.save()
            instance.memberships.get_or_create(user=self.request.user)
            audit.record("CREATE", instance, request=self.request, changes=audit.snapshot(instance))
            self.starter = platform.copy_starter_data(source, instance, user=self.request.user, request=self.request) if source else None

    def create(self, request, *args, **kwargs):
        response = super().create(request, *args, **kwargs)
        response.data["starter_data"] = getattr(self, "starter", None)
        return response

    @action(detail=False, methods=["get", "put"])
    def limits(self, request):
        """How many companies, plants and users the customer's plan allows, and how many are in use.
        Only Varintel (superusers) may change the limits."""
        from rest_framework.exceptions import PermissionDenied
        from rest_framework.exceptions import ValidationError as ApiError

        from . import platform
        from .models import PlatformLimits

        if request.method == "PUT":
            from .usernames import is_platform_admin

            if not is_platform_admin(request.user):
                raise PermissionDenied("Only Varintel can change the plan's limits.")
            limits = PlatformLimits.get()
            before = audit.snapshot(limits) if limits.pk else {}
            for kind, (field, _) in platform.KINDS.items():
                if field in request.data:
                    try:
                        value = int(request.data[field] or 0)
                    except (TypeError, ValueError):
                        raise ApiError({field: "Enter a whole number (0 = no limit)."})
                    if value < 0:
                        raise ApiError({field: "Enter 0 or more (0 = no limit)."})
                    setattr(limits, field, value)
            if "note" in request.data:
                limits.note = str(request.data["note"] or "")[:200]
            from datetime import date as _date

            for field in ("valid_until", "grace_until"):
                if field in request.data:
                    raw = request.data[field] or ""
                    try:
                        setattr(limits, field, _date.fromisoformat(str(raw)[:10]) if raw else None)
                    except ValueError:
                        raise ApiError({field: "Enter a date (YYYY-MM-DD), or leave it empty for no end."})
            if limits.valid_until and limits.grace_until and limits.grace_until < limits.valid_until:
                raise ApiError({"grace_until": "The grace period ends on or after the paid-up date."})
            limits.save()
            audit.record("UPDATE", limits, request=request, changes=audit.diff(before, audit.snapshot(limits)))
        return Response(platform.usage())

    def perform_update(self, serializer):
        before = audit.snapshot(serializer.instance)
        instance = serializer.save()
        audit.record("UPDATE", instance, request=self.request, changes=audit.diff(before, audit.snapshot(instance)))


class FinancialYearViewSet(CompanyScopedViewSet):
    queryset = FinancialYear.objects.all()
    serializer_class = FinancialYearSerializer
    pagination_class = None
    grid_fields = {"name": "name", "start": "start_date", "end": "end_date", "locked": "locked_until", "closed": "is_closed"}

    @action(detail=False, url_path="next-year")
    def next_year(self, request):
        """Preview of starting the next year: its dates and the number series it will get."""
        from . import years

        return Response(years.plan(self.get_company()))

    @action(detail=False, methods=["post"], url_path="start-next-year")
    def start_next_year(self, request):
        from . import years

        require_perm(request, "core.add_financialyear")
        require_perm(request, "core.add_numberseries")
        fy, created, added = years.start_next_year(self.get_company(), user=request.user, request=request)
        return Response({"year": FinancialYearSerializer(fy, context=self.get_serializer_context()).data, "created": created, "series_added": added},
                        status=201 if created or added else 200)


class NumberSeriesViewSet(CompanyScopedViewSet):
    # Newest year first, so screens that pick the first default series offer this year's one
    queryset = NumberSeries.objects.select_related("financial_year").order_by("doc_type", "code", "-financial_year__start_date")
    serializer_class = NumberSeriesSerializer
    pagination_class = None
    filterset_fields = ["doc_type", "financial_year", "is_active"]
    grid_fields = {"document": "doc_type", "code": "code", "name": "name", "year": "financial_year__name", "default": "is_default"}

    def get_queryset(self):
        # People who keep the series master see every series; others only the series they may use.
        qs = super().get_queryset()
        return qs if self.request.user.has_perm("core.change_numberseries") else limit_series(qs, self.request)


class AuditLogViewSet(mixins.ListModelMixin, viewsets.GenericViewSet):
    queryset = AuditLog.objects.select_related("user", "revision")
    serializer_class = AuditLogSerializer
    filterset_fields = ["action", "model", "object_id", "user"]
    search_fields = ["object_repr", "model", "user__username", "revision__doc_no"]

    def get_queryset(self):
        return super().get_queryset().filter(company__in=get_companies(self.request))

    @action(detail=False)
    def history(self, request):
        """Every kept copy of one document (header and lines), each with what changed since the one before."""
        from rest_framework.exceptions import ValidationError as ApiError

        from .models import DocumentRevision

        model, object_id = request.query_params.get("model", ""), request.query_params.get("object_id", "")
        if not model or not object_id:
            raise ApiError({"model": "Give the document's model and object_id."})
        if model not in audit.DOCUMENTS:
            return Response({"kept": False, "revisions": []})
        mine = DocumentRevision.objects.filter(model=model, object_id=object_id, company__in=get_companies(request))
        if not mine.exists():
            return Response({"kept": True, "revisions": []})
        return Response({"kept": True, "revisions": audit.history(model, object_id)})

    def list(self, request, *args, **kwargs):
        return with_units(super().list(request, *args, **kwargs), request, AuditLog)
