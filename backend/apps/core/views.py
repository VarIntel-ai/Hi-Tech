from django.conf import settings
from django.contrib.auth import authenticate
from rest_framework import mixins, permissions, status, viewsets
from rest_framework.decorators import action, api_view, permission_classes, throttle_classes
from rest_framework.response import Response

from . import audit
from .authentication import LoginThrottle, LoginUserThrottle, device_of, issue_token
from .base import CompanyScopedViewSet
from .context import get_company, user_companies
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
    }


@api_view(["GET"])
@permission_classes([permissions.AllowAny])
def app_version(request):
    """Which Android app versions this server works with. Asked by the app before sign-in, so it needs no login."""
    return Response({"min_version": settings.APP_MIN_VERSION, "latest_version": settings.APP_LATEST_VERSION})


@api_view(["POST"])
@permission_classes([permissions.AllowAny])
@throttle_classes([LoginThrottle, LoginUserThrottle])
def login(request):
    user = authenticate(request, username=request.data.get("username"), password=request.data.get("password"))
    if user is None or not user.is_active:
        audit.record("LOGIN", request=request, changes={"result": "failed", "username": str(request.data.get("username") or "")[:150]})
        return Response({"detail": "Invalid username or password."}, status=status.HTTP_400_BAD_REQUEST)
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
        instance = serializer.save()
        instance.memberships.get_or_create(user=self.request.user)
        audit.record("CREATE", instance, request=self.request, changes=audit.snapshot(instance))

    def perform_update(self, serializer):
        before = audit.snapshot(serializer.instance)
        instance = serializer.save()
        audit.record("UPDATE", instance, request=self.request, changes=audit.diff(before, audit.snapshot(instance)))


class FinancialYearViewSet(CompanyScopedViewSet):
    queryset = FinancialYear.objects.all()
    serializer_class = FinancialYearSerializer
    pagination_class = None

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

    def get_queryset(self):
        # People who keep the series master see every series; others only the series they may use.
        qs = super().get_queryset()
        return qs if self.request.user.has_perm("core.change_numberseries") else limit_series(qs, self.request)


class AuditLogViewSet(mixins.ListModelMixin, viewsets.GenericViewSet):
    queryset = AuditLog.objects.select_related("user")
    serializer_class = AuditLogSerializer
    filterset_fields = ["action", "model", "object_id", "user"]
    search_fields = ["object_repr", "model", "user__username"]

    def get_queryset(self):
        return super().get_queryset().filter(company=get_company(self.request))
