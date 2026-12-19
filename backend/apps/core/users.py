"""Users and roles, managed inside the app (no Django admin needed).

An administrator (auth.change_user) sees the users of the companies they work in, gives them roles (groups) and
companies, switches them off when they leave, and sets a temporary password that must be changed at the next sign-in.
Users are never deleted, so the audit trail keeps their name.
"""

from django.contrib.auth import get_user_model, password_validation
from django.contrib.auth.models import Group, Permission
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.db.models import Count, Q, Value
from django.db.models.functions import Concat
from django.utils import timezone
from rest_framework import mixins, permissions, serializers, status, viewsets
from rest_framework.decorators import action, api_view, permission_classes, throttle_classes
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from apps.accounts.models import AccountGroup
from apps.masters.models import Item, Party

from . import audit
from .authentication import LoginUserThrottle
from .context import get_company, user_companies
from .grid import BOOL, DATETIME, Col
from .models import Company, CompanyMembership, DocType, NumberSeries, SessionToken, UserSecurity
from .permissions import require_perm
from .usernames import REFERENCE_PASSWORD

User = get_user_model()

# What each older role is for, shown on the users screen (the plant roles carry their own note in roles.py).
ROLE_NOTES = {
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
    """Signs the user out everywhere: website and phone app."""
    SessionToken.objects.filter(user=user).delete()


class RoleSerializer(serializers.ModelSerializer):
    users = serializers.IntegerField(read_only=True)
    permissions = serializers.IntegerField(source="perm_count", read_only=True)
    note = serializers.SerializerMethodField()

    class Meta:
        model = Group
        fields = ["id", "name", "users", "permissions", "note", "standard"]

    standard = serializers.SerializerMethodField()

    def get_note(self, obj):
        from .roles import PLANT_ROLES

        name = obj.display_name
        return PLANT_ROLES[name]["note"] if name in PLANT_ROLES else ROLE_NOTES.get(name, "")

    def get_standard(self, obj):
        """One of the seven plant roles; the others are older roles kept for people who still have them."""
        from .roles import PLANT_ROLES

        return obj.display_name in PLANT_ROLES

    def to_representation(self, obj):
        data = super().to_representation(obj)
        data["name"] = obj.display_name
        return data


SECURITY_FIELDS = ("phone", "designation", "role_tag", "manager_right", "order_value_limit", "login_from_anywhere")


class LimitsSerializer(serializers.Serializer):
    """What the user may pick in the company being worked in. An empty list means no limit."""

    account_groups = serializers.ListField(child=serializers.IntegerField(), required=False, default=list)
    item_types = serializers.ListField(child=serializers.ChoiceField(choices=Item.ItemType.choices), required=False, default=list)
    series_codes = serializers.ListField(child=serializers.CharField(max_length=10), required=False, default=list)


def _limits_of(user, company):
    m = next((m for m in user.memberships.all() if m.company_id == company.pk), None)
    if m is None:
        return {"account_groups": [], "item_types": [], "series_codes": []}
    return {"account_groups": sorted(g.pk for g in m.account_groups.all()), "item_types": list(m.item_types),
            "series_codes": list(m.series_codes)}


def _save_limits(user, company, limits):
    m = CompanyMembership.objects.filter(user=user, company=company).first()
    if m is None:
        raise ValidationError({"limits": "Give the user access to this company first."})
    groups = list(AccountGroup.objects.filter(company=company, pk__in=limits.get("account_groups", [])))
    if len(groups) != len(set(limits.get("account_groups", []))):
        raise ValidationError({"limits": "An account group is not in this company."})
    m.item_types = sorted(set(limits.get("item_types", [])))
    m.series_codes = sorted({c.strip().upper() for c in limits.get("series_codes", []) if c.strip()})
    m.save(update_fields=["item_types", "series_codes"])
    m.account_groups.set(groups)


def _rights_snapshot(user, company):
    """Rights fields for the audit trail."""
    sec = UserSecurity.objects.filter(user=user).first()
    m = CompanyMembership.objects.filter(user=user, company=company).prefetch_related("account_groups").first()
    return {
        "extra_rights": sorted(f"{a}.{c}" for a, c in user.user_permissions.values_list("content_type__app_label", "codename")),
        "role_tag": sec.role_tag if sec else "",
        "manager_right": bool(sec and sec.manager_right),
        "order_value_limit": str(sec.order_value_limit) if sec else "0.00",
        "login_from_anywhere": bool(sec and sec.login_from_anywhere),
        "account_groups": sorted(g.name for g in m.account_groups.all()) if m else [],
        "item_types": list(m.item_types) if m else [],
        "series_codes": list(m.series_codes) if m else [],
    }


class ManagedUserSerializer(serializers.ModelSerializer):
    roles = serializers.PrimaryKeyRelatedField(source="groups", many=True, queryset=Group.objects.all(), required=False)

    def get_fields(self):
        fields = super().get_fields()
        from .models import org_roles

        fields["roles"].child_relation.queryset = org_roles()  # only this organisation's roles can be given
        return fields
    role_names = serializers.SerializerMethodField()
    companies = serializers.PrimaryKeyRelatedField(many=True, queryset=Company.objects.all(), required=False, write_only=True)
    company_ids = serializers.SerializerMethodField()
    password = serializers.CharField(write_only=True, required=False, trim_whitespace=False)
    must_change_password = serializers.SerializerMethodField()
    password_changed_at = serializers.SerializerMethodField()
    phone = serializers.CharField(required=False, allow_blank=True, max_length=15)
    designation = serializers.CharField(required=False, allow_blank=True, max_length=60)
    role_tag = serializers.ChoiceField(choices=UserSecurity.RoleTag.choices, required=False, allow_blank=True)
    manager_right = serializers.BooleanField(required=False)
    login_from_anywhere = serializers.BooleanField(required=False)
    order_value_limit = serializers.DecimalField(max_digits=16, decimal_places=2, min_value=0, required=False)
    limits = LimitsSerializer(required=False)
    # Rights given to this user alone, on top of their roles ("app.codename"), e.g. the few a CMC user had beyond
    # the others of their role (import_cmc_rights).
    extra_rights = serializers.ListField(child=serializers.CharField(max_length=150), required=False)

    class Meta:
        model = User
        fields = ["id", "username", "first_name", "last_name", "email", "phone", "designation", "role_tag", "manager_right",
                  "order_value_limit", "login_from_anywhere", "limits", "extra_rights", "is_active", "is_superuser",
                  "roles", "role_names", "companies", "company_ids", "password", "must_change_password", "password_changed_at",
                  "last_login", "date_joined"]
        read_only_fields = ["is_superuser", "last_login", "date_joined"]
        extra_kwargs = {"username": {"validators": []}}

    def _sec(self, obj):
        return getattr(obj, "security", None)

    def get_role_names(self, obj):
        return [g.display_name for g in obj.groups.all()]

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
        data["username"] = obj.display_username
        sec = self._sec(obj)
        data["phone"], data["designation"] = (sec.phone, sec.designation) if sec else ("", "")
        data["role_tag"] = sec.role_tag if sec else ""
        data["manager_right"] = bool(sec and sec.manager_right)
        data["order_value_limit"] = str(sec.order_value_limit if sec else 0)
        data["login_from_anywhere"] = bool(sec and sec.login_from_anywhere)
        data["limits"] = _limits_of(obj, get_company(self.context["request"]))
        data["extra_rights"] = sorted(f"{p.content_type.app_label}.{p.codename}" for p in obj.user_permissions.all())
        return data

    def validate_extra_rights(self, value):
        """Each right as 'app.codename', one the app has."""
        found = []
        for name in dict.fromkeys(v.strip() for v in value if v.strip()):
            app, _, code = name.partition(".")
            perm = Permission.objects.filter(content_type__app_label=app, codename=code).first()
            if perm is None:
                raise ValidationError(f"There is no right called {name}.")
            found.append(perm)
        return found

    def validate_username(self, value):
        value = value.strip().lower()
        if not value or not all(ch.isalnum() or ch in "._-" for ch in value):
            raise ValidationError("Use letters, digits, '.', '_' or '-' only, without spaces.")
        from .usernames import current_org, taken

        if taken(value, current_org(), exclude_pk=self.instance.pk if self.instance is not None else None):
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
            from .usernames import is_platform_account, is_platform_admin

            if is_platform_account(target) and not is_platform_admin(request.user):
                raise PermissionDenied("Only Varintel can change a Varintel platform admin's login.")
            if target.pk == request.user.pk and (attrs.get("is_active") is False or
                                                 any(k in attrs for k in ("groups", "companies", "manager_right", "order_value_limit", "limits",
                                                                          "extra_rights", "login_from_anywhere"))):
                raise ValidationError("You can't switch off your own login or change your own rights. Ask another administrator.")
        if "companies" in attrs and not attrs["companies"]:
            raise ValidationError({"companies": "Give access to at least one company."})
        # The plan's user limit counts active logins (Varintel's super administrators don't count).
        superuser = attrs.get("is_superuser", target.is_superuser if target is not None else False)
        becomes_active = attrs.get("is_active", True) if target is None else (attrs.get("is_active") is True and not target.is_active)
        if becomes_active and not superuser:
            from django.core.exceptions import ValidationError as ModelError

            from . import platform

            try:
                platform.check_room("users", "is_active" if target is not None else "username")
            except ModelError as exc:
                raise ValidationError(exc.message_dict)
        return attrs

    @transaction.atomic
    def create(self, validated):
        request = self.context["request"]
        groups = validated.pop("groups", [])
        companies = validated.pop("companies", None) or [get_company(request)]
        password = validated.pop("password")
        extra = {k: validated.pop(k) for k in SECURITY_FIELDS if k in validated}
        limits = validated.pop("limits", None)
        extra_rights = validated.pop("extra_rights", None)
        from .usernames import current_org, internal_username

        validated["username"] = internal_username(validated["username"], current_org())
        user = User(**validated)
        user.set_password(password)
        user.save()
        user.groups.set(groups)
        if extra_rights:
            user.user_permissions.set(extra_rights)
        for n, c in enumerate(companies):
            CompanyMembership.objects.create(user=user, company=c, is_default=n == 0)
        UserSecurity.objects.update_or_create(user=user, defaults={"must_change_password": True, **extra})
        if limits is not None:
            _save_limits(user, get_company(request), limits)
        audit.record("CREATE", user, request=request,
                     changes={"username": user.display_username, "roles": [g.display_name for g in groups], "companies": [c.code for c in companies],
                              **_rights_snapshot(user, get_company(request))})
        return user

    @transaction.atomic
    def update(self, user, validated):
        request = self.context["request"]
        company = get_company(request)
        before = {"active": user.is_active, "roles": sorted(g.display_name for g in user.groups.all()),
                  "companies": sorted(user.memberships.values_list("company__code", flat=True)), **_rights_snapshot(user, company)}
        groups = validated.pop("groups", None)
        companies = validated.pop("companies", None)
        limits = validated.pop("limits", None)
        extra_rights = validated.pop("extra_rights", None)
        extra = {k: validated.pop(k) for k in SECURITY_FIELDS if k in validated}
        if "username" in validated:
            from .usernames import current_org, internal_username, local_username

            if validated["username"].lower() == local_username(user.username).lower():
                validated.pop("username")  # unchanged: keep it as stored (a plain name stays plain)
            else:
                validated["username"] = internal_username(validated["username"], current_org())
        for key, value in validated.items():
            setattr(user, key, value)
        user.save()
        if extra:
            UserSecurity.objects.update_or_create(user=user, defaults=extra)
        if groups is not None:
            user.groups.set(groups)
        if extra_rights is not None:
            user.user_permissions.set(extra_rights)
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
        if limits is not None:
            _save_limits(user, company, limits)
        if not user.is_active:
            _end_sessions(user)
        after = {"active": user.is_active, "roles": sorted(g.display_name for g in user.groups.all()),
                 "companies": sorted(user.memberships.values_list("company__code", flat=True)), **_rights_snapshot(user, company)}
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
    # The Users screen's columns (Excel-style filters and heading sort, apps/core/grid.py).
    grid_columns = {
        "person": Col("grid_person", annotate=Concat("first_name", Value(" "), "last_name", Value(" "), "username")),
        "roles": Col("groups__name", many=True),
        "last_login": Col("last_login", DATETIME),
        "status": Col("is_active", BOOL),
    }

    @property
    def paginator(self):
        """Pages only when asked (?page / ?page_size, as the Users grid does); pickers get every user at once."""
        if not {"page", "page_size"} & set(self.request.query_params):
            return None
        return super().paginator

    def get_queryset(self):
        company = get_company(self.request)
        from .tenancy import explicit_org_id

        # Varintel's platform admins are listed only in their own organisation, not in every client's list.
        qs = (User.objects.filter(Q(memberships__company=company) | Q(is_superuser=True, security__organisation_id=explicit_org_id())).distinct()
              .exclude(password=REFERENCE_PASSWORD)  # platform admins' stand-ins (moving._carry_visitors)
              .select_related("security").prefetch_related("groups", "memberships__account_groups", "user_permissions__content_type").order_by("-is_active", "username"))
        role = self.request.query_params.get("role")
        if str(role or "").isdigit():
            qs = qs.filter(groups__id=role)
        return qs

    def get_object(self):
        obj = super().get_object()
        UserSecurity.of(obj)
        return User.objects.select_related("security").prefetch_related("groups", "memberships__account_groups").get(pk=obj.pk)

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
        return User.objects.select_related("security").prefetch_related("groups", "memberships__account_groups").get(pk=user.pk)

    @action(detail=True, methods=["post"], url_path="reset-password")
    def reset_password(self, request, pk=None):
        """Give the user a temporary password; they must change it when they next sign in. Their open sessions end."""
        self._guard(request, "auth.change_user")
        user = self.get_object()
        if user.is_superuser and not request.user.is_superuser:
            raise PermissionDenied("Only a super administrator can reset a super administrator's password.")
        from .usernames import is_platform_account, is_platform_admin

        if is_platform_account(user) and not is_platform_admin(request.user):
            raise PermissionDenied("Only Varintel can reset a Varintel platform admin's password.")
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
        from .models import org_roles

        groups = org_roles().annotate(
            users=Count("user", filter=Q(user__memberships__company=company, user__is_active=True), distinct=True),
            perm_count=Count("permissions", distinct=True),
        ).order_by("name")
        from .roles import ROLE_ORDER

        # The plant roles first, in the order of the flow; older roles after them by name.
        groups = sorted(groups, key=lambda g: (ROLE_ORDER.index(g.name) if g.name in ROLE_ORDER else len(ROLE_ORDER), g.name))
        return Response(RoleSerializer(groups, many=True).data)

    @action(detail=False, url_path="limit-options")
    def limit_options(self, request):
        """Choices for a user's limits in this company: account groups that hold customers or suppliers, item types, series."""
        self._guard(request, "auth.view_user")
        company = get_company(request)
        used = set(Party.objects.filter(company=company).exclude(ledger=None).values_list("ledger__group_id", flat=True))
        groups = AccountGroup.objects.filter(company=company).order_by("name")
        series = {}
        for doc_type, code, name in (NumberSeries.objects.filter(company=company).order_by("doc_type", "code", "-financial_year__start_date")
                                     .values_list("doc_type", "code", "name")):
            series.setdefault(code, {"code": code, "name": name, "doc_types": []})
            label = DocType(doc_type).label
            if label not in series[code]["doc_types"]:
                series[code]["doc_types"].append(label)
        return Response({
            "account_groups": [{"id": g.pk, "name": g.name, "has_parties": g.pk in used} for g in groups],
            "item_types": [{"value": v, "label": l} for v, l in Item.ItemType.choices],
            "series": list(series.values()),
            "role_tags": [v for v, _ in UserSecurity.RoleTag.choices],
        })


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
    # Every sign-in ends; this device gets a new one so the person who changed the password stays in.
    device = request.auth.device if isinstance(request.auth, SessionToken) else SessionToken.Device.WEB
    _end_sessions(user)
    token = SessionToken.objects.create(user=user, device=device)
    audit.record("UPDATE", user, request=request, changes={"password": "changed by the user"})
    from .views import _session_payload

    return Response(_session_payload(user, token))
