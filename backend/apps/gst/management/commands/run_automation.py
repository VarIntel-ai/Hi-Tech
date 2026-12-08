"""Background worker: e-invoice generation, invoice emailing and warning emails (low stock, stuck e-invoices).

Runs in its own container (see docker-compose.yml). Replaces jobs that in the
old system only ran when someone had the main screen open.
"""

import logging
import signal
import time

from django.conf import settings
from django.core.management.base import BaseCommand
from django.db.models import Q

from apps.core.alerts import send_alerts
from apps.gst.models import EInvoice
from apps.gst.services import process_due
from apps.sales.models import DocStatus, SalesInvoice

log = logging.getLogger("automation")
ALERT_EVERY = 300  # seconds between rounds of warning emails


def email_pending_invoices(limit=20):
    from apps.sales.views import send_invoice_email

    ready = (
        SalesInvoice.objects.filter(status=DocStatus.POSTED, emailed_at__isnull=True)
        .exclude(party__email="")
        .filter(Q(einvoice__isnull=True) | Q(einvoice__status=EInvoice.Status.GENERATED))
        .select_related("party", "company")
    )
    sent = 0
    for invoice in ready[:limit]:
        try:
            send_invoice_email(invoice, [invoice.party.email])
            sent += 1
        except Exception:  # keep the worker alive; the invoice is retried next cycle
            log.exception("Could not email invoice %s", invoice.pk)
    return sent


class Command(BaseCommand):
    help = "Generate pending e-invoices, email posted invoices and send warning emails."

    def add_arguments(self, parser):
        parser.add_argument("--loop", action="store_true", help="Keep running")
        parser.add_argument("--interval", type=int, default=30, help="Seconds between cycles")

    def handle(self, *args, loop=False, interval=30, **options):
        stop = {"flag": False}
        signal.signal(signal.SIGTERM, lambda *_: stop.update(flag=True))
        alerted_at = 0.0
        while True:
            generated = process_due()
            emailed = email_pending_invoices() if settings.AUTO_EMAIL_INVOICES else 0
            warned = 0
            if time.monotonic() - alerted_at >= ALERT_EVERY:
                alerted_at = time.monotonic()
                try:
                    warned = send_alerts()
                except Exception:  # keep the worker alive; warnings are tried again next round
                    log.exception("Could not send warning emails")
            if generated or emailed or warned:
                log.info("automation cycle: %s e-invoices attempted, %s invoices emailed, %s warnings sent", generated, emailed, warned)
            if not loop or stop["flag"]:
                break
            for _ in range(interval):
                if stop["flag"]:
                    break
                time.sleep(1)
