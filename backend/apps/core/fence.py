"""Nothing is written for an organisation while it moves (move_organisation).

Every web request and every background round for an organisation holds a SHARED lock on it in the control
database (a Postgres advisory lock, kept for the length of that work). A move takes the EXCLUSIVE lock: it waits
for the work already running to finish, and new work is refused meanwhile ("being moved, try again in a minute"),
because Postgres does not hand out a shared lock while an exclusive one is waiting. The move holds it through the
copy and the switch. Whoever gets the lock next reads where the organisation lives at that moment, so no server
process keeps using the old place from a list it read earlier.
"""

from contextlib import contextmanager

from django.db import connections

SPACE = 7451  # first half of the advisory lock key: "organisation fence"; the second half is the organisation id


class Moving(Exception):
    """The organisation is being moved right now."""


def _lock_and_state(cursor, org_id):
    """One query: the shared lock, and what the control database says about the organisation now."""
    cursor.execute("SELECT pg_try_advisory_lock_shared(%s, %s), o.id, o.is_active, o.database, d.id, d.updated_at "
                   "FROM (SELECT 1) one LEFT JOIN core_organisation o ON o.id = %s "
                   "LEFT JOIN core_orgdatabase d ON d.organisation_id = o.id", [SPACE, org_id, org_id])
    got, found, *state = cursor.fetchone()
    return got, (state if found is not None else None)


def _fresh(org, state):
    """`org` if it still says what the control database says, else the organisation read again."""
    from .models import Organisation, OrgDatabase

    if state is None:
        return None
    try:
        own = org.own_database
        known = (org.is_active, org.database, own.pk, own.updated_at)
    except OrgDatabase.DoesNotExist:
        known = (org.is_active, org.database, None, None)
    if tuple(state) == known:
        return org
    from .tenant import forget_cache

    forget_cache()  # this process's list is out of date: read it again on the next request
    return Organisation.objects.using("default").select_related("own_database").get(pk=org.pk)


@contextmanager
def working_for(org):
    """Hold the organisation's shared lock for the enclosed work; yields the organisation as it is now (re-read if
    it moved). Raises Moving if a move holds or waits for the lock."""
    conn = connections["default"]
    conn.ensure_connection()
    with conn.cursor() as c:
        got, state = _lock_and_state(c, org.pk)
        if not got:
            raise Moving(org.name)
        try:
            current = _fresh(org, state)
        except Exception:
            c.execute("SELECT pg_advisory_unlock_shared(%s, %s)", [SPACE, org.pk])
            raise
    try:
        yield current
    finally:
        try:
            if conn.connection is not None and not conn.needs_rollback:
                with conn.cursor() as c:
                    c.execute("SELECT pg_advisory_unlock_shared(%s, %s)", [SPACE, org.pk])
            elif conn.connection is not None:
                conn.close()  # can't query a failed transaction: closing the session releases the lock
        except Exception:  # noqa: BLE001 - a dead connection holds no lock
            conn.close()


@contextmanager
def moving(org, wait):
    """Hold the organisation's exclusive lock (a move): waits up to `wait` seconds for running work to finish."""
    conn = connections["default"]
    conn.ensure_connection()
    with conn.cursor() as c:
        c.execute("SELECT set_config('lock_timeout', %s, false)", [f"{max(int(wait), 1)}s"])
        try:
            c.execute("SELECT pg_advisory_lock(%s, %s)", [SPACE, org.pk])
        except Exception as exc:
            raise Moving(f"work for {org.name} did not finish within {wait} s; nothing was moved") from exc
        finally:
            c.execute("SELECT set_config('lock_timeout', '0', false)")
    try:
        yield
    finally:
        with conn.cursor() as c:
            c.execute("SELECT pg_advisory_unlock(%s, %s)", [SPACE, org.pk])
