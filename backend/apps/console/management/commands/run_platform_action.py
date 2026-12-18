from django.core.management.base import BaseCommand

from apps.console.tasks import run


class Command(BaseCommand):
    help = "Run one platform console action (started by the console; not for direct use)."

    def add_arguments(self, parser):
        parser.add_argument("pk", type=int)

    def handle(self, *args, pk, **o):
        action = run(pk)
        self.stdout.write(f"{action.kind} {action.target_slug}: {action.status}")
