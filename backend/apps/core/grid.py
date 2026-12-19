"""Excel-style column filters and sorting for list screens.

A list view names its grid columns once:

    grid_columns = {
        "number": Col("number"),
        "date": Col("entry_at", "datetime"),
        "qty": Col("grid_qty", "number", annotate=Sum("lines__challan_qty")),
        "status": Col("status", "choice"),
    }

or, shorter, just names the fields and lets the model say what kind each is:

    grid_fields = {"number": "number", "date": "entry_at", "party": "party__name", "receipt": "receipts__number"}

(a field through a to-many relation, like receipts above, is filtered by sub-query and cannot be sorted)

and the screen then sends, for any of them:

    ?f_party=talbros          a filter typed in the column's box (one key per column)
    ?f_date_from=2025-04-01   date columns take a From / To pair
    ?sort=-date               click a heading: that column, "-" for descending

What can be typed in a column's box (several, comma separated, means "any of"):
    abc   contains              abc*  starts with          *abc  ends with
    =abc  is exactly            !abc  does not contain     !=abc is not
    =     is blank              !=    is not blank
    a..b  from a to b           >a  <a  >=a  <=a           (numbers and dates)
Numbers and dates match exactly unless a range or comparison is typed. Dates can be typed 2025-04-01 or 01-04-2025.
"""
import datetime as dt
import re
from decimal import Decimal, InvalidOperation

from django.db.models import F, Q
from rest_framework.exceptions import ValidationError
from rest_framework.filters import BaseFilterBackend

TEXT, NUMBER, DATE, DATETIME, CHOICE, BOOL = "text", "number", "date", "datetime", "choice", "bool"
_YES, _NO = {"yes", "y", "true", "1", "t"}, {"no", "n", "false", "0", "f"}


class Col:
    def __init__(self, field, kind=TEXT, annotate=None, sortable=True, filterable=True, many=False):
        """`many`: the field runs through a to-many relation (an entry's receipts); it is filtered through a sub-query
        so a row never shows twice and totals are not multiplied. Such a column cannot be sorted."""
        self.field, self.kind, self.annotate = field, kind, annotate
        self.sortable, self.filterable, self.many = sortable and not many, filterable, many


def _date(text):
    text = text.strip()
    for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y", "%d.%m.%Y"):
        try:
            return dt.datetime.strptime(text, fmt).date()
        except ValueError:
            pass
    raise ValueError(f"'{text}' is not a date (type 2025-04-01 or 01-04-2025)")


def _number(text):
    try:
        return Decimal(text.strip().replace(",", ""))
    except InvalidOperation:
        raise ValueError(f"'{text.strip()}' is not a number") from None


def _blank(field, kind):
    q = Q(**{f"{field}__isnull": True})
    return q | Q(**{field: ""}) if kind in (TEXT, CHOICE) else q


def _part(col, part):
    """One comma-separated piece of a column filter -> Q."""
    f, kind = col.field, col.kind
    if part == "=":
        return _blank(f, kind)
    if part == "!=":
        return ~_blank(f, kind)
    if kind == BOOL:
        negate = part.startswith("!")
        v = part.lstrip("!=").strip().lower()
        if v not in _YES | _NO:
            raise ValueError(f"'{part}' is not yes or no")
        q = Q(**{f: v in _YES})
        return ~q if negate else q
    if kind in (TEXT, CHOICE):
        if part.startswith("!="):
            return ~Q(**{f"{f}__iexact": part[2:]})
        if part.startswith("!"):
            return ~Q(**{f"{f}__icontains": part[1:]})
        if part.startswith("="):
            return Q(**{f"{f}__iexact": part[1:]})
        if kind == CHOICE:
            return Q(**{f"{f}__iexact": part})
        if len(part) > 1 and part.startswith("*") and part.endswith("*"):
            return Q(**{f"{f}__icontains": part[1:-1]})
        if part.endswith("*"):
            return Q(**{f"{f}__istartswith": part[:-1]})
        if part.startswith("*"):
            return Q(**{f"{f}__iendswith": part[1:]})
        if ".." in part:
            lo, hi = part.split("..", 1)
            q = Q()
            if lo:
                q &= Q(**{f"{f}__gte": lo})
            if hi:
                q &= Q(**{f"{f}__lte": hi})
            return q
        return Q(**{f"{f}__icontains": part})
    # Numbers and dates
    convert = _number if kind == NUMBER else _date
    if kind == DATETIME:
        f = f"{f}__date"
    negate = part.startswith("!")
    if negate:
        part = part.lstrip("!=")
    if ".." in part:
        lo, hi = part.split("..", 1)
        q = Q()
        if lo.strip():
            q &= Q(**{f"{f}__gte": convert(lo)})
        if hi.strip():
            q &= Q(**{f"{f}__lte": convert(hi)})
    else:
        m = re.match(r"^(>=|<=|>|<|=)?(.*)$", part)
        op, value = m.group(1) or "=", m.group(2)
        lookup = {">=": "gte", "<=": "lte", ">": "gt", "<": "lt", "=": "exact"}[op]
        q = Q(**{f"{f}__{lookup}": convert(value)})
    return ~q if negate else q


def column_q(col, expression):
    parts = [p.strip() for p in str(expression).split(",") if p.strip()]
    q = Q()
    for p in parts:
        q |= _part(col, p)
    return q


def auto_col(model, path):
    """A column whose kind is read from the model: walks `path` (party__name) through the relations."""
    from django.db import models as m
    many, field, current = False, None, model
    for name in path.split("__"):
        field = current._meta.get_field(name)
        if field.is_relation:
            many = many or field.many_to_many or field.one_to_many
            if field.related_model is not None and name != path.split("__")[-1]:
                current = field.related_model
    if field.is_relation and not (field.many_to_many or field.one_to_many):
        path, field = f"{path}__pk", field.target_field
    if getattr(field, "choices", None):
        kind = CHOICE
    elif isinstance(field, m.BooleanField):
        kind = BOOL
    elif isinstance(field, m.DateTimeField):
        kind = DATETIME
    elif isinstance(field, m.DateField):
        kind = DATE
    elif isinstance(field, (m.IntegerField, m.DecimalField, m.FloatField, m.AutoField)):
        kind = NUMBER
    else:
        kind = TEXT
    return Col(path, kind, many=many)


def view_columns(view, model):
    columns = getattr(view, "grid_columns", None)
    if columns:
        return columns
    fields = getattr(view, "grid_fields", None)
    if not fields:
        return None
    cache = view.__class__.__dict__.get("_grid_auto")
    if cache is None:
        cache = {key: auto_col(model, path) for key, path in fields.items()}
        view.__class__._grid_auto = cache
    return cache


class GridFilter(BaseFilterBackend):
    """Applies ?f_<column>= filters and ?sort= for views that declare `grid_columns` (or `grid_fields`)."""

    def filter_queryset(self, request, queryset, view):
        columns = view_columns(view, queryset.model)
        if not columns:
            return queryset
        params = request.query_params
        wanted, errors, filters = set(), {}, Q()
        for key, col in columns.items():
            try:
                q = Q()
                if col.kind in (DATE, DATETIME):
                    lo, hi = params.get(f"f_{key}_from", "").strip(), params.get(f"f_{key}_to", "").strip()
                    for name, value in ((f"f_{key}_from", lo), (f"f_{key}_to", hi)):
                        try:
                            value and _date(value)
                        except ValueError as e:
                            errors[name] = str(e)
                    if (lo or hi) and not errors:
                        # Only From or only To filled: that one day, as in the old program.
                        q &= column_q(col, f"{lo}..{hi}")  # an empty end is open: From alone = that day onwards
                expr = params.get(f"f_{key}", "").strip()
                if expr and col.filterable:
                    q &= column_q(col, expr)
                if q:
                    if col.many:
                        q = Q(pk__in=queryset.model._default_manager.filter(q).values("pk"))
                    else:
                        wanted.add(key)
                    filters &= q
            except ValueError as e:
                errors[f"f_{key}"] = str(e)
        if errors:
            raise ValidationError(errors)
        sort = params.get("sort", "").strip()
        sort_key = sort.lstrip("-")
        if sort_key in columns and columns[sort_key].sortable:
            wanted.add(sort_key)
        annotations = {columns[k].field: columns[k].annotate for k in wanted if columns[k].annotate is not None}
        if annotations:
            queryset = queryset.annotate(**annotations)
        if filters:
            queryset = queryset.filter(filters)
        if sort_key in columns and columns[sort_key].sortable:
            field = columns[sort_key].field
            desc = sort.startswith("-")
            order = F(field).desc(nulls_last=True) if desc else F(field).asc(nulls_last=True)
            queryset = queryset.order_by(order, "-pk" if desc else "pk")
        return queryset
