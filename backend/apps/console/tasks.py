"""Longer console work (making, moving an organisation) runs in its own process, so a web request never waits on it:
the request records a PlatformAction and starts `manage.py run_platform_action <id>`, which runs the same
management command an operator would, as the database owner, writing its output to the action's log."""

import json
import os
import subprocess
import sys

from django.conf import settings
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import transaction
from django.utils import timezone

from apps.core.crypto import decrypt, encrypt

from .models import PlatformAction

A = PlatformAction.objects.using("default")


def queue(kind, *, target=None, slug="", args=None, secrets=None, user=None):
    """Record a background action and start it; returns the action."""
    action = A.create(kind=kind, target=target, target_slug=slug or getattr(target, "slug", ""), args=args or {},
                      secrets_encrypted=encrypt(json.dumps(secrets)) if secrets else "",
                      created_by=user if getattr(user, "pk", None) else None)
    if getattr(settings, "PLATFORM_ACTIONS_INLINE", False):  # tests: run it here and now
        run(action.pk)
    else:
        # Started once the action is saved (the caller may hold it in a transaction, reserving its addresses).
        transaction.on_commit(lambda: _start(action), using="default")
    return A.get(pk=action.pk)


def _start(action):
    env = {**os.environ, "ERP_DB_OWNER": "1"}  # moving and making databases needs the owner login
    try:
        proc = subprocess.Popen([sys.executable, str(settings.BASE_DIR / "manage.py"), "run_platform_action",
                                 str(action.pk)], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                start_new_session=True, cwd=str(settings.BASE_DIR))
    except OSError as exc:
        _fail(action, f"Could not be started: {exc}")
    else:
        # Only while still waiting: a quick child may already have claimed it with its own pid (the same one).
        A.filter(pk=action.pk, status=PlatformAction.Status.QUEUED).update(pid=proc.pid)


def record(kind, *, target, args, user):
    """A change made at once: written to the activity list as done."""
    now = timezone.now()
    return A.create(kind=kind, target=target, target_slug=target.slug, args=args, status=PlatformAction.Status.DONE,
                    created_by=user if getattr(user, "pk", None) else None, started_at=now, finished_at=now)


class _Log:
    """A file-like object the management command writes to: kept in the action's log as it goes."""

    def __init__(self, pk):
        self.pk, self.text = pk, ""

    def write(self, s):
        self.text += s
        A.filter(pk=self.pk).update(log=self.text[-60000:])

    def flush(self):
        pass


def run(pk):
    # Claimed by one process only: the status changes from waiting to running in one statement.
    if not A.filter(pk=pk, status=PlatformAction.Status.QUEUED).update(
            status=PlatformAction.Status.RUNNING, started_at=timezone.now(), pid=os.getpid()):
        return A.get(pk=pk)
    action = A.get(pk=pk)
    log = _Log(pk)
    secrets = json.loads(decrypt(action.secrets_encrypted)) if action.secrets_encrypted else {}
    try:
        name, options = _command(action, secrets)
        call_command(name, stdout=log, stderr=log, **options)
        status = PlatformAction.Status.DONE
    except CommandError as exc:
        log.write(f"\n{exc}\n")
        status = PlatformAction.Status.FAILED
    except Exception as exc:  # noqa: BLE001 - recorded on the action, shown in the console
        log.write(f"\nStopped by an unexpected error: {type(exc).__name__}: {exc}\n")
        status = PlatformAction.Status.FAILED
    # Marked done only after the command returned: a made organisation is saved before its reservation (this waiting
    # action) ends, which views._owners relies on.
    if action.kind == PlatformAction.Kind.CREATE and status == PlatformAction.Status.DONE:
        from apps.core.models import Organisation

        A.filter(pk=pk).update(target=Organisation.objects.using("default").filter(slug=action.target_slug).first())
    A.filter(pk=pk).update(status=status, finished_at=timezone.now(), secrets_encrypted="")
    return A.get(pk=pk)


def _command(action, secrets):
    a = action.args
    db = {k: a[k] for k in ("db_host", "db_port", "db_name", "db_user", "db_sslmode", "db_hosted_by") if a.get(k)}
    if action.kind == PlatformAction.Kind.CREATE:
        options = {k: a[k] for k in ("slug", "name", "admin", "unit_code", "unit_name", "unit_state", "unit_city",
                                     "unit_pincode", "unit_address", "unit_gstin", "unit_pan", "roles_from",
                                     "admin_role") if a.get(k)}
        options.update(domain=a.get("domains") or [], admin_password=secrets.get("admin_password", ""))
        if a.get("own_database"):
            options.update(own_database=True, db_password=secrets.get("db_password", ""), **db)
        return "create_organisation", options
    if action.kind == PlatformAction.Kind.MOVE:
        options = {"org": action.target_slug, "to": a["to"], "remove_old": bool(a.get("remove_old"))}
        if a["to"] == "own":
            options.update(db_password=secrets.get("db_password", ""), **db)
        return "move_organisation", options
    if action.kind == PlatformAction.Kind.REMOVE_OLD:
        return "move_organisation", {"org": action.target_slug, "remove_old_only": "shared"}
    raise CommandError(f"Nothing to run for {action.kind}.")


STARTING = 60  # seconds a task may wait for its process before it counts as never started


def _fail(action, why):
    A.filter(pk=action.pk, status__in=[PlatformAction.Status.QUEUED, PlatformAction.Status.RUNNING]).update(
        status=PlatformAction.Status.FAILED, finished_at=timezone.now(), secrets_encrypted="",
        log=(action.log or "") + f"\n{why}\n")


def _gone(pid):
    """Whether process `pid` has ended. A child of this server process that ended is reaped here first (an unreaped
    one still answers os.kill and would look alive for ever)."""
    try:
        done, _ = os.waitpid(pid, os.WNOHANG)
        if done:
            return True
    except ChildProcessError:
        pass  # not this process's child: ask the system
    try:
        os.kill(pid, 0)
        return False
    except ProcessLookupError:
        return True
    except PermissionError:
        return False


def check_alive(action):
    """A waiting or running task whose process is gone (it crashed, or the server restarted) is marked failed and its
    passwords cleared, so it neither shows as running for ever nor keeps the organisation busy. Checks processes of
    this server (the console's tasks are started by the backend that serves it)."""
    if action.status not in (PlatformAction.Status.QUEUED, PlatformAction.Status.RUNNING):
        return action
    if action.pid:
        if not _gone(action.pid):
            return action
        why = ("Its process stopped without finishing (the server restarted?). Look at the organisation before running "
               "it again." if action.status == PlatformAction.Status.RUNNING else "Its process ended before starting the work.")
    elif (timezone.now() - action.created_at).total_seconds() > STARTING:
        why = "It was never started (the server restarted?). Nothing was done."
    else:
        return action
    _fail(action, why)
    return A.get(pk=action.pk)


def busy(qs):
    """The waiting or running tasks among `qs`, after clearing out dead ones."""
    live = qs.filter(status__in=[PlatformAction.Status.QUEUED, PlatformAction.Status.RUNNING])
    for action in live:
        check_alive(action)
    return live.all()
