from django.apps import AppConfig
from django.db.models.signals import post_migrate


class CoreConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'apps.core'

    def ready(self):
        from . import routing  # tells each new database connection its organisation

        routing.install()  # transactions and raw SQL follow the organisation's database
        from .rls import after_migrate

        post_migrate.connect(after_migrate, sender=self, dispatch_uid="core_rls")
