import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):
    initial = True
    dependencies = [
        ("core", "0036_settings_sequences"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]
    operations = [
        migrations.CreateModel(
            name="PlatformAction",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("kind", models.CharField(choices=[("create", "Make organisation"), ("move", "Move"),
                                                   ("remove_old", "Remove old copy"),
                                                   ("edit", "Change details"),
                                                   ("plan", "Change plan"),
                                                   ("portal_login", "Portal login"),
                                                   ("sign_in", "Sign in")], max_length=20)),
                ("target_slug", models.CharField(blank=True, help_text="Kept even if the organisation goes", max_length=30)),
                ("args", models.JSONField(blank=True, default=dict, help_text="What was asked (never passwords)")),
                ("secrets_encrypted", models.TextField(blank=True, help_text="Passwords the task needs, encrypted; cleared when it ends")),
                ("status", models.CharField(choices=[("queued", "Waiting"), ("running", "Running"), ("done", "Done"),
                                                     ("failed", "Failed")], default="queued", max_length=10)),
                ("log", models.TextField(blank=True)),
                ("pid", models.IntegerField(blank=True, null=True)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("started_at", models.DateTimeField(blank=True, null=True)),
                ("finished_at", models.DateTimeField(blank=True, null=True)),
                ("created_by", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL,
                                                 related_name="+", to=settings.AUTH_USER_MODEL)),
                ("target", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL,
                                             related_name="+", to="core.organisation")),
            ],
            options={"ordering": ["-pk"]},
        ),
    ]
