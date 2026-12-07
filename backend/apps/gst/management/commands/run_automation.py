"""Background worker: e-invoice generation and invoice emailing.

Runs in its own container (see docker-compose.yml). Replaces jobs that in the
old system only ran when someone had the main screen open.
"""

import logging
import signal
import time

from django.conf import settings
from django.core.management.base import BaseCommand
from django.db.models import Q

from apps.gst.models import EInvoice
from apps.gst.services import process_due
from apps.sales.models import DocStatus, SalesInvoice

log = logging.getLogger("automation")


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
    help = "Generate pending e-invoices and email posted invoices."

    def add_arguments(self, parser):
        parser.add_argument("--loop", action="store_true", help="Keep running")
        parser.add_argument("--interval", type=int, default=30, help="Seconds between cycles")

    def handle(self, *args, loop=False, interval=30, **options):
        stop = {"flag": False}
        signal.signal(signal.SIGTERM, lambda *_: stop.update(flag=True))
        while True:
            generated = process_due()
            emailed = email_pending_invoices() if settings.AUTO_EMAIL_INVOICES else 0
            if generated or emailed:
                log.info("automation cycle: %s e-invoices attempted, %s invoices emailed", generated, emailed)
            if not loop or stop["flag"]:
                break
            for _ in range(interval):
                if stop["flag"]:
                    break
                time.sleep(1)
