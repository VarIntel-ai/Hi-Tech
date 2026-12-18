from django.conf import settings
from django.db import models


class PlatformAction(models.Model):
    """One thing done from the platform console: a change made at once (name, plan, portal login, switch on/off)
    or a longer task run in the background (make an organisation, move it, remove what a move left behind).
    Kept in the control (shared) database only; the console's activity list.

    The organisation field is called `target`, not `organisation`: rows of this table are Varintel's record, not the
    client's, and must never move with a client or be locked to one."""

    class Kind(models.TextChoices):
        CREATE = "create", "Make organisation"
        MOVE = "move", "Move"
        REMOVE_OLD = "remove_old", "Remove old copy"
        EDIT = "edit", "Change details"
        PLAN = "plan", "Change plan"
        PORTAL_LOGIN = "portal_login", "Portal login"
        SIGN_IN = "sign_in", "Sign in"

    class Status(models.TextChoices):
        QUEUED = "queued", "Waiting"
        RUNNING = "running", "Running"
        DONE = "done", "Done"
        FAILED = "failed", "Failed"

    kind = models.CharField(max_length=20, choices=Kind.choices)
    target = models.ForeignKey("core.Organisation", null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    target_slug = models.CharField(max_length=30, blank=True, help_text="Kept even if the organisation goes")
    args = models.JSONField(default=dict, blank=True, help_text="What was asked (never passwords)")
    secrets_encrypted = models.TextField(blank=True, help_text="Passwords the task needs, encrypted; cleared when it ends")
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.QUEUED)
    log = models.TextField(blank=True)
    pid = models.IntegerField(null=True, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
                                   related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    started_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-pk"]

    def __str__(self):
        return f"{self.get_kind_display()} {self.target_slug} ({self.status})"
