from django.apps import AppConfig


class ConsoleConfig(AppConfig):
    """Varintel's platform console: the API behind the separate admin portal (platform/), for setting up and
    looking after client organisations. Answers only at the platform addresses, to named platform admins."""

    name = "apps.console"
    default_auto_field = "django.db.models.BigAutoField"
