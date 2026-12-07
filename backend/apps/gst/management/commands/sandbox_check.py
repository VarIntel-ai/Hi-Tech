"""Check the Sandbox.co.in connection without printing any key or token.

    python manage.py sandbox_check              # API key/secret login (1 call)
    python manage.py sandbox_check --taxpayer   # also the e-invoice portal API user (1 more call)
"""

from django.core.cache import cache
from django.core.management.base import BaseCommand, CommandError

from apps.core.models import Company
from apps.gst.providers import ProviderError
from apps.gst.sandbox import API_TOKEN_KEY, TAXPAYER_TOKEN_KEY, SandboxProvider


class Command(BaseCommand):
    help = "Test the Sandbox.co.in login (keys are never printed)."

    def add_arguments(self, parser):
        parser.add_argument("--taxpayer", action="store_true", help="Also log in as the company's e-invoice API user")
        parser.add_argument("--company", type=int, default=None, help="Company id (default: first with a GSTIN)")

    def handle(self, *args, **opts):
        try:
            provider = SandboxProvider()
        except Exception as exc:
            raise CommandError(str(exc))
        self.stdout.write(f"Server: {provider.base}")
        cache.delete(API_TOKEN_KEY)
        try:
            provider.api_token(force=True)
        except ProviderError as exc:
            raise CommandError(f"API login failed: {exc}")
        self.stdout.write(self.style.SUCCESS("API login OK (key and secret accepted)."))
        if not opts["taxpayer"]:
            return
        qs = Company.objects.exclude(gstin="")
        company = qs.filter(pk=opts["company"]).first() if opts["company"] else qs.order_by("pk").first()
        if company is None:
            raise CommandError("No company with a GSTIN.")
        cache.delete(TAXPAYER_TOKEN_KEY.format(gstin=company.gstin))
        try:
            provider.taxpayer_token(company.gstin, force=True)
        except ProviderError as exc:
            raise CommandError(f"E-invoice portal login failed for {company.name}: {exc}")
        self.stdout.write(self.style.SUCCESS(f"E-invoice portal login OK for {company.name}."))
