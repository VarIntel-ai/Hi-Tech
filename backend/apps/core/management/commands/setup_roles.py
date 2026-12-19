from django.core.management.base import BaseCommand

from apps.core.roles import sync_roles


class Command(BaseCommand):
    help = "Create the seven plant roles or reset their rights to apps/core/roles.py. Safe on a live database: other roles are not touched."

    def handle(self, *args, **options):
        for name, count in sync_roles().items():
            self.stdout.write(f"{name}: {count} rights")
