"""Keep an organisation's e-invoice portal API login for one GSTIN (encrypted in the database). Varintel only.

    python manage.py set_portal_login --org motorblast --gstin 06AAAAA0000A1Z5 --username API_USER --password '...'
    python manage.py set_portal_login --org motorblast --gstin 06AAAAA0000A1Z5 --remove
"""

from django.core.management.base import BaseCommand, CommandError


class Command(BaseCommand):
    help = "Set or remove an organisation's e-invoice portal login for a GSTIN."

    def add_arguments(self, parser):
        parser.add_argument("--org", required=True)
        parser.add_argument("--gstin", required=True)
        parser.add_argument("--username")
        parser.add_argument("--password")
        parser.add_argument("--remove", action="store_true")

    def handle(self, *args, **o):
        from apps.core.models import Organisation
        from apps.core.tenancy import use_org
        from apps.gst.models import PortalLogin

        org = Organisation.objects.using("default").filter(slug=o["org"]).first()
        if org is None:
            raise CommandError(f"No organisation '{o['org']}'.")
        gstin = o["gstin"].strip().upper()
        with use_org(org):
            if o["remove"]:
                gone, _ = PortalLogin.objects.filter(gstin=gstin).delete()
                self.stdout.write(f"Removed {gone} login(s) for {gstin} at {org.name}.")
                return
            if not o["username"] or not o["password"]:
                raise CommandError("Give --username and --password (or --remove).")
            row = PortalLogin.objects.filter(gstin=gstin).first() or PortalLogin(gstin=gstin)
            row.username = o["username"].strip()
            row.set_password(o["password"])
            row.save()
        self.stdout.write(f"Portal login for {gstin} kept for {org.name} (password encrypted).")
