"""Shared building blocks for company-scoped API endpoints."""

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from . import audit
from .context import get_companies, get_company
from .limits import limit_choices


class CompanyScopedSerializer(serializers.ModelSerializer):
    """Limits every related-object choice to the request's company."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        company = self.context.get("company")
        if company is None:
            return
        request = self.context.get("request")
        for field in self.fields.values():
            target = getattr(field, "child_relation", field)
            queryset = getattr(target, "queryset", None)
            if queryset is not None and _has_company(queryset.model):
                queryset = queryset.filter(company=company)
                # The user's own limits (account groups, item types, series) apply to what they may pick.
                target.queryset = limit_choices(queryset, request) if request is not None else queryset

    def validate(self, attrs):
        """Run the model's clean() so business rules apply to API writes too."""
        attrs = super().validate(attrs)
        # A master that has been switched off can't be picked on new work (it stays on documents that already use it).
        for key, value in attrs.items():
            if getattr(value, "is_active", True) is False and hasattr(value, "_meta"):
                if self.instance is None or getattr(self.instance, f"{key}_id", None) != value.pk:
                    raise serializers.ValidationError({key: f"{value} is inactive. Make it active again in the master first."})
        model = self.Meta.model
        concrete = {f.name for f in model._meta.concrete_fields}
        instance = model(**{k: getattr(self.instance, k) for k in concrete if self.instance is not None and k != "id"})
        if self.instance is not None:
            instance.pk = self.instance.pk
            instance._state.adding = False
        if "company" in concrete and self.context.get("company") is not None:
            instance.company = self.context["company"]
        for key, value in attrs.items():
            if key in concrete:
                setattr(instance, key, value)
        try:
            instance.clean()
            # Codes and numbers are unique per company; the company is not a serializer field,
            # so check here instead of letting the database refuse the row.
            instance.validate_unique()
        except DjangoValidationError as exc:
            if not hasattr(exc, "error_dict"):
                raise serializers.ValidationError(exc.messages)
            errors = exc.message_dict
            if "__all__" in errors:
                errors["non_field_errors"] = [_plain(m) for m in errors.pop("__all__")]
            raise serializers.ValidationError(errors)
        return attrs


def _plain(message):
    """'Item with this Company and Code already exists.' reads better without the company."""
    return message.replace(" with this Company and ", " with this ")


def _has_company(model):
    # Only a model's own company column counts. A reverse relation also called "company" (State, which companies point
    # at) must not, or every state choice would be limited to the company's own state.
    return any(f.name == "company" and f.concrete for f in model._meta.get_fields())


class LastDocThroughMixin:
    """CMC carries "Doc. Through" (DOCU_T) from the last document into the next one: GET .../last-doc-through/ gives the
    value of the unit's latest document of this kind (blank too, once someone clears it), for a new document to start with."""

    @action(detail=False, url_path="last-doc-through")
    def last_doc_through(self, request):
        model = self.get_queryset().model
        last = model.objects.filter(company=self.get_company()).order_by("-id").values_list("doc_through", flat=True).first()
        return Response({"doc_through": last or ""})


class CompanyScopedViewSet(viewsets.ModelViewSet):
    """CRUD scoped to the X-Company company, with an audit entry for every change."""

    def get_company(self):
        return get_company(self.request)

    def get_queryset(self):
        # Reading may cover every unit ticked in the header (X-Companies); changing always works in the one unit.
        if self.request.method in ("GET", "HEAD", "OPTIONS"):
            return super().get_queryset().filter(company__in=get_companies(self.request))
        return super().get_queryset().filter(company=self.get_company())

    def list(self, request, *args, **kwargs):
        return with_units(super().list(request, *args, **kwargs), request, self.get_queryset().model)

    def retrieve(self, request, *args, **kwargs):
        return with_units(super().retrieve(request, *args, **kwargs), request, self.get_queryset().model)

    def get_serializer_context(self):
        context = super().get_serializer_context()
        if self.request and self.request.user.is_authenticated:
            context["company"] = self.get_company()
        return context

    @transaction.atomic
    def perform_create(self, serializer):
        instance = serializer.save(company=self.get_company())
        audit.record("CREATE", instance, request=self.request, changes=audit.snapshot(instance))

    def _lock(self, instance):
        """Hold the row while it is changed, and stop if someone posted or cancelled it a moment ago."""
        if not hasattr(instance, "status"):
            return
        current = type(instance).objects.select_for_update().filter(pk=instance.pk).values_list("status", flat=True).first()
        if current != instance.status:
            raise DjangoValidationError("Someone else has just changed this document. Reload it and try again.")

    @transaction.atomic
    def perform_update(self, serializer):
        self._lock(serializer.instance)
        audit.keep_baseline(serializer.instance)
        before = audit.snapshot(serializer.instance)
        instance = serializer.save()
        audit.record("UPDATE", instance, request=self.request, changes=audit.diff(before, audit.snapshot(instance)))

    @transaction.atomic
    def perform_destroy(self, instance):
        self._lock(instance)
        audit.record("DELETE", instance, request=self.request, changes=audit.snapshot(instance))
        instance.delete()


def with_units(response, request, model):
    """With several units ticked, each row says its unit: `_unit` (id) and `_unit_code`, so the screen can label the
    row and open it in its own unit. With one unit nothing is added."""
    companies = get_companies(request)
    if len(companies) < 2 or not hasattr(response, "data"):
        return response
    data = response.data
    rows = data.get("results") if isinstance(data, dict) and isinstance(data.get("results"), list) else data
    rows = rows if isinstance(rows, list) else [rows] if isinstance(rows, dict) else []
    ids = [r["id"] for r in rows if isinstance(r, dict) and "id" in r]
    if not ids:
        return response
    codes = {c.pk: c.code for c in companies}
    owner = dict(model.objects.filter(pk__in=ids).values_list("pk", "company_id"))
    for r in rows:
        unit = owner.get(r.get("id")) if isinstance(r, dict) else None
        if unit is not None:
            r["_unit"] = unit
            r["_unit_code"] = codes.get(unit, "")
    return response
