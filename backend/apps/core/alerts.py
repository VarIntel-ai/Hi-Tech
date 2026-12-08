"""Warning emails sent before something goes wrong, by the background worker (run_automation).

- Stock: an item with a minimum stock set gets one email when it falls to 30% of its minimum (the owner's choice,
  8 Dec 2026) and another when it runs out. After a new delivery of the item (a purchase receipt or opening stock entered after the
  last warning) the steps start again.
- E-invoices: a bill still without its e-invoice an hour after it was made (the automatic sending is stuck, or it
  failed) gets one email, so the plant and the people who support the software both know at once.

Each email goes to the company's own address and to ALERT_EMAILS (settings). Every warning sent is written to the
audit log, which is also how the worker knows not to send it twice.
"""

import logging
from decimal import Decimal

from django.conf import settings
from django.core.mail import EmailMessage
from django.utils import timezone

from . import audit
from .models import AuditLog, Company

log = logging.getLogger("automation")

STOCK_STEPS = (30, 0)  # % of the minimum stock left at which a warning goes out; 0 = run out
ZERO = Decimal(0)


def recipients(company):
    to = [company.email] if company.email else []
    return to + [e for e in settings.ALERT_EMAILS if e not in to]


def _send(company, subject, lines):
    to = recipients(company)
    if not to:
        return False
    body = "\n".join([*lines, "", f"Sent automatically by the {company.name} ERP."])
    EmailMessage(f"{company.name}: {subject}", body, to=to).send()
    return True


def stock_step(balance, minimum):
    """The lowest warning step the stock has reached (30 or 0), or None while it is above 30% of its minimum."""
    if minimum <= 0:
        return None
    if balance <= 0:
        return 0
    pct = balance * 100 / minimum
    reached = [s for s in STOCK_STEPS if s and pct <= s]
    return min(reached) if reached else None


def _amount(qty, item):
    return f"{qty.normalize():f} {item.uom.name.lower() or item.uom.code}"


def _share(balance, minimum):
    """The share of the minimum left, as written in the email: "15%", or "less than 1%"."""
    pct = balance * 100 / minimum
    return "less than 1%" if pct < 1 else f"{pct:.0f}%"


def stock_alerts(company):
    """Email the items that have just reached a new warning step. Returns how many items were in the email."""
    from .home import last_deliveries, watched_items

    items, balances = watched_items(company)
    due = []
    for item in items:
        balance = balances.get(item.pk, ZERO)
        step = stock_step(balance, item.reorder_level)
        if step is not None:
            due.append((item, balance, step))
    if not due:
        return 0
    ids = [str(item.pk) for item, _, _ in due]
    sent = {}
    for a in (AuditLog.objects.filter(company=company, action=AuditLog.Action.EMAIL, model="masters.Item", changes__kind="stock_alert", object_id__in=ids)
              .order_by("-created_at").values("object_id", "created_at", "changes")):
        sent.setdefault(int(a["object_id"]), a)
    # When each item last really arrived, by the time it was entered (never a document date, which can be back-dated
    # or mistyped into the future), so a delivery restarts the steps exactly once.
    delivered = last_deliveries(company, [item.pk for item, _, _ in due])
    fresh = []
    for item, balance, step in due:
        last = sent.get(item.pk)
        # Already warned at this step (or a lower one), and nothing has arrived since: stay quiet.
        if last and last["changes"].get("step", 100) <= step and (delivered.get(item.pk) is None or delivered[item.pk] <= last["created_at"]):
            continue
        fresh.append((item, balance, step))
    if not fresh:
        return 0
    lines = ["These items are running out:", ""]
    for item, balance, step in sorted(fresh, key=lambda f: f[2]):
        if step == 0:
            lines.append(f"- {item.name}: out of stock. Minimum: {_amount(item.reorder_level, item)}.")
        else:
            lines.append(f"- {item.name}: only {_amount(balance, item)} left ({_share(balance, item.reorder_level)} of the minimum {_amount(item.reorder_level, item)}).")
    lines += ["", "Please order them: make a purchase order, or use the Order button under Low stock items on the dashboard."]
    out = sum(1 for _, _, step in fresh if step == 0)
    subject = f"{len(fresh)} item{'s' if len(fresh) > 1 else ''} {'out of stock' if out == len(fresh) else 'running out'}"
    if not _send(company, subject, lines):
        return 0
    for item, balance, step in fresh:
        audit.record("EMAIL", item, company=company, changes={"kind": "stock_alert", "step": step, "balance": f"{balance:f}"})
    return len(fresh)


def einvoice_alerts(company, now=None):
    """Email the bills that still have no e-invoice an hour after they were made. Returns how many were in the email."""
    from apps.gst.models import EInvoice

    from .home import EINVOICE_LATE

    now = now or timezone.now()
    stuck = list(EInvoice.objects.filter(company=company, status__in=[EInvoice.Status.PENDING, EInvoice.Status.FAILED], created_at__lt=now - EINVOICE_LATE)
                 .select_related("invoice__party", "note__party").order_by("created_at"))
    if not stuck:
        return 0
    told = set(AuditLog.objects.filter(company=company, action=AuditLog.Action.EMAIL, model="gst.EInvoice", changes__kind="einvoice_alert",
                                       object_id__in=[str(e.pk) for e in stuck]).values_list("object_id", flat=True))
    fresh = [e for e in stuck if str(e.pk) not in told]
    if not fresh:
        return 0
    lines = [f"{len(fresh)} bill{'s have' if len(fresh) > 1 else ' has'} no e-invoice more than an hour after {'they were' if len(fresh) > 1 else 'it was'} made:", ""]
    for e in fresh:
        doc = e.invoice or e.note
        made = timezone.localtime(e.created_at).strftime("%d %b, %I:%M %p")
        reason = f" Reason: {e.error[:200]}" if e.error else ""
        lines.append(f"- {doc.number or 'Draft'} for {doc.party.name}, made {made}.{reason}")
    lines += ["", "Open E-invoices in the ERP to send them again. If this keeps happening, contact your software support."]
    if not _send(company, f"{len(fresh)} bill{'s' if len(fresh) > 1 else ''} without an e-invoice", lines):
        return 0
    for e in fresh:
        audit.record("EMAIL", e, company=company, changes={"kind": "einvoice_alert", "status": e.status})
    return len(fresh)


def send_alerts():
    """One round of warnings for every active company. Returns how many items and bills were warned about."""
    total = 0
    for company in Company.objects.filter(is_active=True):
        if not recipients(company):
            continue
        for check in (stock_alerts, einvoice_alerts):
            try:
                total += check(company)
            except Exception:  # one company's trouble must not stop the others
                log.exception("%s failed for company %s", check.__name__, company.pk)
    return total
