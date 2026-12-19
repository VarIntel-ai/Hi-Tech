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


def _state(cursor, org_id):
    """What the control database says about the organisation now. Its own statement, run once the lock is held: a
    statement's snapshot is taken when it starts, so reading this in the locking statement could see the state
    from just before a move committed and let go."""
    cursor.execute("SELECT o.is_active, o.database, d.id, d.updated_at FROM core_organisation o "
                   "LEFT JOIN core_orgdatabase d ON d.organisation_id = o.id WHERE o.id = %s", [org_id])
    return cursor.fetchone()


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
    if conn.vendor != "postgresql":  # development on SQLite: one process, and moving needs Postgres anyway
        yield org
        return
    conn.ensure_connection()
    with conn.cursor() as c:
        c.execute("SELECT pg_try_advisory_lock_shared(%s, %s)", [SPACE, org.pk])
        if not c.fetchone()[0]:
            raise Moving(org.name)
        try:
            current = _fresh(org, _state(c, org.pk))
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
    if conn.vendor != "postgresql":
        raise Moving("moving an organisation needs PostgreSQL")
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


@contextmanager
def working_for_all():
    """For a change made at the platform addresses (Django admin), which may touch any organisation's rows: holds
    every organisation's shared lock, so none is being moved meanwhile. Raises Moving if one is."""
    conn = connections["default"]
    if conn.vendor != "postgresql":
        yield
        return
    conn.ensure_connection()
    with conn.cursor() as c:
        c.execute("SELECT id FROM core_organisation ORDER BY id")
        ids = [r[0] for r in c.fetchall()]
        held = []
        try:
            for pk in ids:
                c.execute("SELECT pg_try_advisory_lock_shared(%s, %s)", [SPACE, pk])
                if not c.fetchone()[0]:
                    raise Moving(f"organisation {pk}")
                held.append(pk)
        except Exception:
            for pk in held:
                c.execute("SELECT pg_advisory_unlock_shared(%s, %s)", [SPACE, pk])
            raise
    try:
        yield
    finally:
        try:
            with conn.cursor() as c:
                for pk in held:
                    c.execute("SELECT pg_advisory_unlock_shared(%s, %s)", [SPACE, pk])
        except Exception:  # noqa: BLE001 - closing the session releases them
            conn.close()
