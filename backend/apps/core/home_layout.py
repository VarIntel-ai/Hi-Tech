"""Favourites on the home screen (GET/PUT /api/home/layout/).

Two levels. The company's layout is the default everyone starts from; only someone who may change the company
settings sets it. Any user may keep a layout of their own for that company, which replaces the default for them alone
until they reset it. A layout is a list of sections, each a label and the menu codes of its screens, in order:

    [{"label": "Billing", "items": ["S5052", "EWB", "S5052E"]}, ...]

The menu itself lives in the frontend, so codes are checked for shape only; a code the menu does not know, or a screen
the user may not open, is simply not shown.
"""

import re

from rest_framework.decorators import api_view
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from .context import get_company
from .models import CompanyMembership

MAX_SECTIONS = 12
MAX_ITEMS = 30
MAX_LABEL = 40
CODE = re.compile(r"^[A-Za-z0-9_-]{1,20}$")
COMPANY_PERM = "core.change_company"


def clean_layout(value):
    """The layout as stored, or a ValidationError that says plainly what is wrong."""
    if not isinstance(value, list):
        raise ValidationError({"layout": "Send a list of sections."})
    if len(value) > MAX_SECTIONS:
        raise ValidationError({"layout": f"At most {MAX_SECTIONS} sections."})
    sections, labels = [], set()
    for n, section in enumerate(value, start=1):
        if not isinstance(section, dict):
            raise ValidationError({"layout": f"Section {n} is not a section."})
        label = section.get("label")
        if not isinstance(label, str) or not label.strip():
            raise ValidationError({"layout": f"Section {n} needs a name."})
        label = " ".join(label.split())
        if len(label) > MAX_LABEL:
            raise ValidationError({"layout": f"The name of section {n} is longer than {MAX_LABEL} letters."})
        if label.lower() in labels:
            raise ValidationError({"layout": f"Two sections are called “{label}”."})
        labels.add(label.lower())
        items = section.get("items", [])
        if not isinstance(items, list) or len(items) > MAX_ITEMS:
            raise ValidationError({"layout": f"Section “{label}” may hold at most {MAX_ITEMS} screens."})
        codes = []
        for code in items:
            if not isinstance(code, str) or not CODE.match(code):
                raise ValidationError({"layout": f"Section “{label}” has a screen code that is not valid."})
            if code not in codes:
                codes.append(code)
        sections.append({"label": label, "items": codes})
    return sections


def _payload(request, company, membership):
    return {
        "company": company.home_layout or [],
        "mine": membership.home_layout if membership else None,
        "can_edit_company": request.user.has_perm(COMPANY_PERM),
    }


@api_view(["GET", "PUT"])
def layout(request):
    company = get_company(request)
    membership = CompanyMembership.objects.filter(user=request.user, company=company).first()
    if request.method == "GET":
        return Response(_payload(request, company, membership))

    scope = request.data.get("scope")
    raw = request.data.get("layout")
    if scope == "company":
        if not request.user.has_perm(COMPANY_PERM):
            raise PermissionDenied("Only an administrator may set the home screen for everyone.")
        company.home_layout = [] if raw is None else clean_layout(raw)
        company.save(update_fields=["home_layout"])
    elif scope == "mine":
        if membership is None:
            # A superuser may work in a company without being a member of it; give them a row to keep their own layout.
            membership, _ = CompanyMembership.objects.get_or_create(user=request.user, company=company)
        membership.home_layout = None if raw is None else clean_layout(raw)
        membership.save(update_fields=["home_layout"])
    else:
        raise ValidationError({"scope": "Say whose layout this is: “mine” or “company”."})
    return Response(_payload(request, company, membership))
