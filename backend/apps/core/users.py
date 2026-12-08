"""Users and roles, managed inside the app (no Django admin needed).

An administrator (auth.change_user) sees the users of the companies they work in, gives them roles (groups) and
companies, switches them off when they leave, and sets a temporary password that must be changed at the next sign-in.
Users are never deleted, so the audit trail keeps their name.
"""

from django.contrib.auth import get_user_model, password_validation
from django.contrib.auth.models import Group
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.db.models import Count, Q
from django.utils import timezone
from rest_framework import mixins, permissions, serializers, status, viewsets
from rest_framework.authtoken.models import Token
from rest_framework.decorators import action, api_view, permission_classes, throttle_classes
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from . import audit
from .authentication import LoginUserThrottle
from .context import get_company, user_companies
from .models import Company, CompanyMembership, UserSecurity
from .permissions import require_perm

User = get_user_model()

# What each role is for, shown on the users screen.
ROLE_NOTES = {
    "Administrator": "Users, company settings, number series, financial years",
    "Billing clerk": "Invoices, credit/debit notes, e-invoice and e-way bills",
    "Despatch": "Schedules, despatch planning, packing lists",
    "Accounts manager": "Vouchers, payments, books of account, cancelling invoices",
    "Purchase": "Indents, purchase orders, supplier master, returns",
    "Purchase head": "Approves indents, orders and suppliers; posts returns",
    "Gate & stores": "Gate entry, job work receipts, stock issues, indents",
    "Stores in-charge": "Authorises receipts, stock documents",
    "Production": "Work orders, production entry",
    "Production head": "Approves work orders, BOMs",
    "Quality": "Inspections, incoming inspection, check sheets",
    "Master data": "Items, parties, HSN, rates",
}


def _check_password(password, user=None):
    try:
        password_validation.validate_password(password, user)
    except DjangoValidationError as exc:
        raise ValidationError({"password": list(exc.messages)})


def _end_sessions(user):
    Token.objects.filter(user=user).delete()


class RoleSerializer(serializers.ModelSerializer):
    users = serializers.IntegerField(read_only=True)
    permissions = serializers.IntegerField(source="perm_count", read_only=True)
    note = serializers.SerializerMethodField()

    class Meta:
        model = Group
        fields = ["id", "name", "users", "permissions", "note"]

    def get_note(self, obj):
        return ROLE_NOTES.get(obj.name, "")


class ManagedUserSerializer(serializers.ModelSerializer):
    roles = serializers.PrimaryKeyRelatedField(source="groups", many=True, queryset=Group.objects.all(), required=False)
    role_names = serializers.SerializerMethodField()
    companies = serializers.PrimaryKeyRelatedField(many=True, queryset=Company.objects.all(), required=False, write_only=True)
    company_ids = serializers.SerializerMethodField()
    password = serializers.CharField(write_only=True, required=False, trim_whitespace=False)
    must_change_password = serializers.SerializerMethodField()
    password_changed_at = serializers.SerializerMethodField()
    phone = serializers.CharField(required=False, allow_blank=True, max_length=15)
    designation = serializers.CharField(required=False, allow_blank=True, max_length=60)

    class Meta:
        model = User
        fields = ["id", "username", "first_name", "last_name", "email", "phone", "designation", "is_active", "is_superuser",
                  "roles", "role_names", "companies", "company_ids", "password", "must_change_password", "password_changed_at",
                  "last_login", "date_joined"]
        read_only_fields = ["is_superuser", "last_login", "date_joined"]
        extra_kwargs = {"username": {"validators": []}}

    def _sec(self, obj):
        return getattr(obj, "security", None)

    def get_role_names(self, obj):
        return [g.name for g in obj.groups.all()]

    def get_company_ids(self, obj):
        return [m.company_id for m in obj.memberships.all()]

    def get_must_change_password(self, obj):
        sec = self._sec(obj)
        return bool(sec and sec.must_change_password)

    def get_password_changed_at(self, obj):
        sec = self._sec(obj)
        return sec.password_changed_at if sec else None

    def to_representation(self, obj):
        data = super().to_representation(obj)
        sec = self._sec(obj)
        data["phone"], data["designation"] = (sec.phone, sec.designation) if sec else ("", "")
        return data

    def validate_username(self, value):
        value = value.strip().lower()
        if not value or not all(ch.isalnum() or ch in "._-" for ch in value):
            raise ValidationError("Use letters, digits, '.', '_' or '-' only, without spaces.")
        clash = User.objects.filter(username__iexact=value)
        if self.instance is not None:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise ValidationError("This username is already taken.")
        return value

    def validate_email(self, value):
        return value.strip().lower()

    def validate_companies(self, value):
        mine = set(user_companies(self.context["request"].user).values_list("pk", flat=True))
        if any(c.pk not in mine for c in value):
            raise ValidationError("You can only give access to companies you work in.")
        return value

    def validate(self, attrs):
        request = self.context["request"]
        target = self.instance
        if target is None:
            if not attrs.get("password"):
                raise ValidationError({"password": "Set a first password; the user changes it at the first sign-in."})
            _check_password(attrs["password"], User(username=attrs.get("username", ""), first_name=attrs.get("first_name", ""),
                                                    last_name=attrs.get("last_name", ""), email=attrs.get("email", "")))
            if not attrs.get("groups"):
                raise ValidationError({"roles": "Give at least one role."})
        else:
            if "password" in attrs:
                raise ValidationError({"password": "Use 'Reset password' to change a password."})
            if target.is_superuser and not request.user.is_superuser:
                raise PermissionDenied("Only a super administrator can change a super administrator.")
            if target.pk == request.user.pk and (attrs.get("is_active") is False or "groups" in attrs or "companies" in attrs):
                raise ValidationError("You can't switch off your own login or change your own roles. Ask another administrator.")
        if "companies" in attrs and not attrs["companies"]:
            raise ValidationError({"companies": "Give access to at least one company."})
        return attrs

    @transaction.atomic
    def create(self, validated):
        request = self.context["request"]
        groups = validated.pop("groups", [])
        companies = validated.pop("companies", None) or [get_company(request)]
        password = validated.pop("password")
        extra = {k: validated.pop(k) for k in ("phone", "designation") if k in validated}
        user = User(**validated)
        user.set_password(password)
        user.save()
        user.groups.set(groups)
        for n, c in enumerate(companies):
            CompanyMembership.objects.create(user=user, company=c, is_default=n == 0)
        UserSecurity.objects.create(user=user, must_change_password=True, **extra)
        audit.record("CREATE", user, request=request,
                     changes={"username": user.username, "roles": [g.name for g in groups], "companies": [c.code for c in companies]})
        return user

    @transaction.atomic
    def update(self, user, validated):
        request = self.context["request"]
        before = {"active": user.is_active, "roles": sorted(user.groups.values_list("name", flat=True)),
                  "companies": sorted(user.memberships.values_list("company__code", flat=True))}
        groups = validated.pop("groups", None)
        companies = validated.pop("companies", None)
        extra = {k: validated.pop(k) for k in ("phone", "designation") if k in validated}
        for key, value in validated.items():
            setattr(user, key, value)
        user.save()
        if extra:
            UserSecurity.objects.update_or_create(user=user, defaults=extra)
        if groups is not None:
            user.groups.set(groups)
        if companies is not None:
            # Only the companies the administrator can see are touched; others the user has stay as they are.
            visible = set(user_companies(request.user).values_list("pk", flat=True))
            keep = {c.pk for c in companies}
            user.memberships.filter(company_id__in=visible - keep).delete()
            for c in companies:
                CompanyMembership.objects.get_or_create(user=user, company=c)
            if not user.memberships.filter(is_default=True).exists():
                first = user.memberships.order_by("id").first()
                if first:
                    first.is_default = True
                    first.save(update_fields=["is_default"])
        if not user.is_active:
            _end_sessions(user)
        after = {"active": user.is_active, "roles": sorted(user.groups.values_list("name", flat=True)),
                 "companies": sorted(user.memberships.values_list("company__code", flat=True))}
        audit.record("UPDATE", user, request=request, changes={k: [before[k], after[k]] for k in after if before[k] != after[k]})
        return user


class UserViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, mixins.CreateModelMixin, mixins.UpdateModelMixin,
                  viewsets.GenericViewSet):
    """Users of the company the administrator works in. There is no delete: switch a user off instead."""

    queryset = User.objects.all()
    serializer_class = ManagedUserSerializer
    permission_classes = [permissions.IsAuthenticated]  # each action checks its own auth.* permission
    search_fields = ["username", "first_name", "last_name", "email"]
    filterset_fields = ["is_active"]
    pagination_class = None

    def get_queryset(self):
        company = get_company(self.request)
        qs = (User.objects.filter(Q(memberships__company=company) | Q(is_superuser=True)).distinct()
              .select_related("security").prefetch_related("groups", "memberships").order_by("-is_active", "username"))
        role = self.request.query_params.get("role")
        if str(role or "").isdigit():
            qs = qs.filter(groups__id=role)
        return qs

    def get_object(self):
        obj = super().get_object()
        UserSecurity.of(obj)
        return User.objects.select_related("security").prefetch_related("groups", "memberships").get(pk=obj.pk)

    def _guard(self, request, perm):
        require_perm(request, perm)

    def list(self, request, *args, **kwargs):
        self._guard(request, "auth.view_user")
        return super().list(request, *args, **kwargs)

    def retrieve(self, request, *args, **kwargs):
        self._guard(request, "auth.view_user")
        return super().retrieve(request, *args, **kwargs)

    def create(self, request, *args, **kwargs):
        self._guard(request, "auth.add_user")
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = serializer.save()
        return Response(self.get_serializer(self._reload(user)).data, status=status.HTTP_201_CREATED)

    def update(self, request, *args, **kwargs):
        self._guard(request, "auth.change_user")
        serializer = self.get_serializer(self.get_object(), data=request.data, partial=kwargs.pop("partial", False))
        serializer.is_valid(raise_exception=True)
        user = serializer.save()
        return Response(self.get_serializer(self._reload(user)).data)

    def _reload(self, user):
        UserSecurity.of(user)
        return User.objects.select_related("security").prefetch_related("groups", "memberships").get(pk=user.pk)

    @action(detail=True, methods=["post"], url_path="reset-password")
    def reset_password(self, request, pk=None):
        """Give the user a temporary password; they must change it when they next sign in. Their open sessions end."""
        self._guard(request, "auth.change_user")
        user = self.get_object()
        if user.is_superuser and not request.user.is_superuser:
            raise PermissionDenied("Only a super administrator can reset a super administrator's password.")
        if user.pk == request.user.pk:
            raise ValidationError("Change your own password from your name at the bottom left.")
        password = str(request.data.get("password") or "")
        _check_password(password, user)
        user.set_password(password)
        user.save(update_fields=["password"])
        UserSecurity.objects.update_or_create(user=user, defaults={"must_change_password": True})
        _end_sessions(user)
        audit.record("UPDATE", user, request=request, changes={"password": "reset by administrator"})
        return Response(self.get_serializer(self._reload(user)).data)

    @action(detail=False)
    def roles(self, request):
        self._guard(request, "auth.view_user")
        company = get_company(request)
        groups = Group.objects.annotate(
            users=Count("user", filter=Q(user__memberships__company=company, user__is_active=True), distinct=True),
            perm_count=Count("permissions", distinct=True),
        ).order_by("name")
        return Response(RoleSerializer(groups, many=True).data)


class PasswordChangeThrottle(LoginUserThrottle):
    """Limits guessing the current password from a signed-in session."""

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": f"pw-{request.user.pk}"} if request.user.is_authenticated else None


@api_view(["POST"])
@permission_classes([permissions.IsAuthenticated])
@throttle_classes([PasswordChangeThrottle])
def change_password(request):
    """A user changes their own password. Other sessions end; this one gets a fresh token."""
    user = request.user
    if not user.check_password(str(request.data.get("old_password") or "")):
        raise ValidationError({"old_password": "The current password is not right."})
    new = str(request.data.get("new_password") or "")
    if new == request.data.get("old_password"):
        raise ValidationError({"new_password": "Choose a password different from the current one."})
    try:
        password_validation.validate_password(new, user)
    except DjangoValidationError as exc:
        raise ValidationError({"new_password": list(exc.messages)})
    user.set_password(new)
    user.save(update_fields=["password"])
    UserSecurity.objects.update_or_create(user=user, defaults={"must_change_password": False, "password_changed_at": timezone.now()})
    _end_sessions(user)
    token = Token.objects.create(user=user)
    audit.record("UPDATE", user, request=request, changes={"password": "changed by the user"})
    from .views import _session_payload

    return Response(_session_payload(user, token))
