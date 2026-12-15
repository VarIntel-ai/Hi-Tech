"""Search that puts the best match first.

DRF's SearchFilter only narrows the list; rows then come in the list's usual order. With many similar records
(40 items containing "HEAT SINK"), the record whose code is exactly what was typed could fall past the first page
of a look-up and look missing. Here a search also ranks the rows: code equal to the text, then code starting with
it, then name equal / starting with it, then the rest, each group in the list's usual order.
"""
from django.db.models import Case, IntegerField, Value, When
from rest_framework.filters import OrderingFilter, SearchFilter

RANK = "search_rank"


class RankedSearchFilter(SearchFilter):
    def filter_queryset(self, request, queryset, view):
        queryset = super().filter_queryset(request, queryset, view)
        text = " ".join(self.get_search_terms(request)).strip()
        fields = {f.lstrip("^=@$") for f in (self.get_search_fields(view, request) or [])}
        if not text or not fields & {"code", "name"}:
            return queryset
        whens = []
        if "code" in fields:
            whens += [When(code__iexact=text, then=Value(0)), When(code__istartswith=text, then=Value(1))]
        if "name" in fields:
            whens += [When(name__iexact=text, then=Value(2)), When(name__istartswith=text, then=Value(3))]
        queryset = queryset.annotate(**{RANK: Case(*whens, default=Value(9), output_field=IntegerField())})
        return queryset.order_by(RANK, *(queryset.query.order_by or queryset.model._meta.ordering or ["pk"]))


class RankedOrderingFilter(OrderingFilter):
    """Keeps the search rank first when the list's own ordering (or ?ordering=) is applied after the search."""

    def filter_queryset(self, request, queryset, view):
        ordering = self.get_ordering(request, queryset, view)
        if ordering and RANK in queryset.query.annotations:
            return queryset.order_by(RANK, *ordering)
        return super().filter_queryset(request, queryset, view)
