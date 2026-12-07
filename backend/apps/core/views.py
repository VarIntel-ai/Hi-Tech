from django.contrib.auth import authenticate
from rest_framework import mixins, permissions, status, viewsets
from rest_framework.authtoken.models import Token
from rest_framework.decorators import api_view, permission_classes, throttle_classes
from rest_framework.response import Response

from . import audit
from .authentication import LoginThrottle, LoginUserThrottle, token_expired
from .base import CompanyScopedViewSet
from .context import get_company, user_companies
from .models import AuditLog, Company, FinancialYear, NumberSeries, State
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


@api_view(["POST"])
@permission_classes([permissions.AllowAny])
@throttle_classes([LoginThrottle, LoginUserThrottle])
def login(request):
    user = authenticate(request, username=request.data.get("username"), password=request.data.get("password"))
    if user is None or not user.is_active:
        audit.record("LOGIN", request=request, changes={"result": "failed", "username": str(request.data.get("username") or "")[:150]})
        return Response({"detail": "Invalid username or password."}, status=status.HTTP_400_BAD_REQUEST)
    token = Token.objects.filter(user=user).first()
    if token is not None and token_expired(token):
        token.delete()
        token = None
    if token is None:
        token = Token.objects.create(user=user)
    audit.record("LOGIN", user=user, request=request)
    return Response(_session_payload(user, token))


@api_view(["POST"])
@permission_classes([permissions.IsAuthenticated])
def logout(request):
    audit.record("LOGOUT", user=request.user, request=request)
    Token.objects.filter(user=request.user).delete()
    return Response(status=status.HTTP_204_NO_CONTENT)


@api_view(["GET"])
@permission_classes([permissions.IsAuthenticated])
def me(request):
    token, _ = Token.objects.get_or_create(user=request.user)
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


class NumberSeriesViewSet(CompanyScopedViewSet):
    queryset = NumberSeries.objects.select_related("financial_year")
    serializer_class = NumberSeriesSerializer
    pagination_class = None
    filterset_fields = ["doc_type", "financial_year", "is_active"]


class AuditLogViewSet(mixins.ListModelMixin, viewsets.GenericViewSet):
    queryset = AuditLog.objects.select_related("user")
    serializer_class = AuditLogSerializer
    filterset_fields = ["action", "model", "object_id", "user"]
    search_fields = ["object_repr", "model", "user__username"]

    def get_queryset(self):
        return super().get_queryset().filter(company=get_company(self.request))
