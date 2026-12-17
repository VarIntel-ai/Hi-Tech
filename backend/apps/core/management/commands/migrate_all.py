"""Upgrade every database: the shared one, then each organisation's own database, to the same structure.

    python manage.py migrate_all [--noinput]

Each database gets the same migrations and the row-level security rule. If any database fails, the command stops
with an error, so a deploy never goes live with some databases upgraded and others not.
"""

from django.core.management import call_command
from django.core.management.base import BaseCommand, CommandError


class Command(BaseCommand):
    help = "Run migrations on the shared database and on every organisation's own database."

    def add_arguments(self, parser):
        parser.add_argument("--noinput", "--no-input", action="store_false", dest="interactive")

    def handle(self, *args, **opts):
        from apps.core.models import Organisation
        from apps.core.routing import alias_for
        from apps.core.tenancy import migrating

        call_command("migrate", database="default", interactive=False, verbosity=opts["verbosity"])
        # Switched-off ones too: switched on again later, they must already have this version's structure.
        own = list(Organisation.objects.using("default").filter(database=Organisation.Storage.OWN))
        failed = []
        for org in own:
            alias = alias_for(org)
            self.stdout.write(f"Upgrading {org.name}'s own database ({alias}) ...")
            try:
                with migrating(alias):
                    call_command("migrate", database=alias, interactive=False, verbosity=opts["verbosity"])
            except Exception as exc:  # noqa: BLE001 - name every database that failed, then stop
                failed.append(f"{org.name}: {exc}")
        if failed:
            raise CommandError("These databases were not upgraded:\n" + "\n".join(failed))
        self.stdout.write(f"All databases upgraded: shared + {len(own)} own.")
