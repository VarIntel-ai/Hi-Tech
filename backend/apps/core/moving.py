"""Move an organisation's data between the shared database and a database of its own, keeping every id.

Rows keep their ids, so every link survives as it is: between documents, in audit entries and in saved settings.
That works because ids never clash:
- in the shared database every table numbers from one sequence, so ids are unique across organisations;
- an organisation's own database numbers its new rows from a range of its own (`offset_sequences`): organisation
  number x 10^12 for the business tables, x 10^7 for users and roles (32-bit ids there). The shared database never
  gets that far, so moving back into it clashes with nothing.

Only the ids of Django's own lists differ between databases (content types and permissions, made per database):
links to those are translated by name.

The copy is one transaction on the target. Postgres checks Django's foreign keys at commit, so the order tables are
copied in does not matter. Rows counted on both sides must match before the organisation is switched over.
"""

from django.apps import apps
from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group, Permission
from django.contrib.contenttypes.models import ContentType
from django.db import DEFAULT_DB_ALIAS, connections, transaction

from .usernames import REFERENCE_PASSWORD

INT_STEP = 10**7
BIG_STEP = 10**12
REFERENCE = {"core.state", "core.pincode", "masters.hsncatalog"}  # the same lists in every database
SKIP = {"core.organisation", "core.orgdatabase"}


class MoveError(Exception):
    pass


def _q(name):
    return '"' + name.replace('"', '""') + '"'


def org_models():
    return [m for m in apps.get_models()
            if m._meta.label_lower not in SKIP | REFERENCE and not m._meta.proxy and m._meta.managed
            and any(f.name == "organisation" for f in m._meta.concrete_fields)]


def plan(src_alias, org_id, superusers=True):
    """[(table, where, params)] of everything that belongs to the organisation, read from the source. Superusers whose
    home it is are copied along (so they can still sign in there) but never removed (see remove)."""
    User = get_user_model()
    from .models import OrgRole, UserSecurity
    from .models import SessionToken as Token  # sign-ins (one per device) move with their people

    with connections[src_alias].cursor() as c:
        c.execute(f"SELECT user_id FROM {_q(UserSecurity._meta.db_table)} s JOIN {_q(User._meta.db_table)} u "
                  "ON u.id = s.user_id WHERE s.organisation_id = %s AND (%s OR NOT u.is_superuser) AND u.password <> %s",
                  [org_id, superusers, REFERENCE_PASSWORD])
        users = [r[0] for r in c.fetchall()]
        c.execute(f"SELECT group_id FROM {_q(OrgRole._meta.db_table)} WHERE organisation_id = %s", [org_id])
        groups = [r[0] for r in c.fetchall()]
    steps = [(m._meta.db_table, "organisation_id = %s", [org_id]) for m in org_models()]
    steps += [
        (User._meta.db_table, "id = ANY(%s)", [users]),
        (Group._meta.db_table, "id = ANY(%s)", [groups]),
        (User.groups.through._meta.db_table, "user_id = ANY(%s) OR group_id = ANY(%s)", [users, groups]),
        (User.user_permissions.through._meta.db_table, "user_id = ANY(%s)", [users]),
        (Group.permissions.through._meta.db_table, "group_id = ANY(%s)", [groups]),
        (Token._meta.db_table, "user_id = ANY(%s)", [users]),
    ]
    # Many-to-many tables of the organisation's own models (no organisation column of their own).
    for model in org_models():
        for field in model._meta.local_many_to_many:
            through = field.remote_field.through
            if through._meta.auto_created:
                column = through._meta.get_field(field.m2m_field_name()).column
                steps.append((through._meta.db_table,
                              f"{_q(column)} IN (SELECT id FROM {_q(model._meta.db_table)} WHERE organisation_id = %s)",
                              [org_id]))
    return steps, users


def _translations(src_alias, dst_alias):
    """Content type and permission ids of the source -> the same ones (by name) in the target."""
    def types(alias):
        return {pk: (a, m) for pk, a, m in ContentType.objects.using(alias).values_list("pk", "app_label", "model")}

    def perms(alias):
        return {pk: (a, m, c) for pk, a, m, c in Permission.objects.using(alias).values_list(
            "pk", "content_type__app_label", "content_type__model", "codename")}

    out = {}
    for name, read in (("contenttype", types), ("permission", perms)):
        target = {v: k for k, v in read(dst_alias).items()}
        out[name] = {k: target.get(v) for k, v in read(src_alias).items()}
    return out


def _translated_columns():
    """{table: {column: 'contenttype' | 'permission' | 'user'}} for links that need translating or checking."""
    User = get_user_model()
    cols = {}
    # Role memberships too: a role of the organisation may hold someone who doesn't move with it (a platform admin).
    models = org_models() + [User.user_permissions.through, Group.permissions.through, User.groups.through]
    for model in models:
        for f in model._meta.concrete_fields:
            if f.is_relation and f.many_to_one:
                kind = {ContentType: "contenttype", Permission: "permission", User: "user"}.get(f.related_model)
                if kind:
                    cols.setdefault(model._meta.db_table, {})[f.column] = (kind, f.null)
    return cols


def _adapt(value):
    from psycopg.types.json import Jsonb

    return Jsonb(value) if isinstance(value, (dict, list)) else value


def _fingerprint(cursor, steps):
    """{table: [rows, digest of every row's full contents]}: any change, of any column, changes it."""
    out = {}
    for table, where, params in steps:
        cursor.execute(f"SELECT count(*), coalesce(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))), '') "
                       f"FROM {_q(table)} t WHERE {where}", params)
        out[table] = list(cursor.fetchone())
    return out


def fingerprint(org_id, alias):
    """The fingerprint of the rows remove() would delete from `alias`, read now."""
    steps, _ = plan(alias, org_id, superusers=False)
    with transaction.atomic(using=alias), connections[alias].cursor() as c:
        c.execute("SELECT set_config('app.org', %s, true)", [str(org_id)])
        return _fingerprint(c, steps)


def copy(org_id, src_alias, dst_alias, log=print, fingerprint=None):
    """Copy every row of the organisation from src to dst in one transaction; return {table: rows}. With a dict as
    `fingerprint`, fill it with the fingerprint of the rows remove() would later delete from src, from the same
    snapshot the copy read."""
    from .models import SessionToken as Token  # sign-ins (one per device) move with their people

    steps, users = plan(src_alias, org_id)
    tr = _translations(src_alias, dst_alias)
    special = _translated_columns()
    users = set(users)
    User = get_user_model()
    # Users may already be in the target: platform admins whose home is this organisation are never removed from the
    # shared database, so moving back finds them there. The same id with the same name is the same person and is
    # kept; their links are added only where missing.
    shared_people = {User._meta.db_table, User.groups.through._meta.db_table,
                     User.user_permissions.through._meta.db_table, Token._meta.db_table}
    security_table = "core_usersecurity"
    counts = {}
    outsiders = {}  # user id -> columns naming them, of people who would not move with the organisation
    # Platform admins may be named without moving (see _carry_visitors). Known from the shared database, where they
    # live: an own database only holds reference rows for them (not superusers).
    # People who move with the organisation (a platform admin whose home it is) are never visitors: their home and
    # settings move with them.
    visitors = (_platform_admin_ids(DEFAULT_DB_ALIAS) | _reference_ids(src_alias)) - set(users)
    src = connections[src_alias]
    dst = connections[dst_alias]
    # Every table read from one snapshot of the source, so the copy is consistent even if something writes there.
    with transaction.atomic(using=src_alias), transaction.atomic(using=dst_alias):
        with src.cursor() as s, dst.cursor() as d:
            s.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            s.execute("SELECT set_config('app.org', %s, true)", [str(org_id)])
            d.execute("SELECT set_config('app.org', %s, true)", [str(org_id)])
            d.execute(f"SELECT count(*) FROM {_q('core_company')} WHERE organisation_id = %s", [org_id])
            if d.fetchone()[0]:
                raise MoveError("The target database already holds this organisation's units: remove them first.")
            s.execute(f"SELECT id, username FROM {_q(User._meta.db_table)} WHERE id = ANY(%s)", [list(users)])
            usernames = dict(s.fetchall())
            # A user already in the target with the same id is the same person (a superuser kept there by the earlier
            # move, maybe renamed since) unless the target says they belong to another organisation: ids are never
            # reused across databases (own databases number from their own range).
            d.execute(f"SELECT u.id, u.username, s.organisation_id FROM {_q(User._meta.db_table)} u "
                      "LEFT JOIN core_usersecurity s ON s.user_id = u.id WHERE u.id = ANY(%s)", [list(users)])
            for pk, name, home in d.fetchall():
                if usernames.get(pk) != name and home is not None and home != org_id:
                    raise MoveError(f"User id {pk} is '{name}' in the target but '{usernames.get(pk)}' here.")
            for table, where, params in steps:
                s.execute(f"SELECT * FROM {_q(table)} WHERE {where}", params)
                names = [col.name for col in s.description]
                fix = special.get(table, {})
                index = {n: i for i, n in enumerate(names)}
                if table in shared_people and table != User._meta.db_table:
                    # The users' links (roles, rights, sign-in token) are made exactly as in the source: any the
                    # target still has from before (a platform admin kept there) go first.
                    d.execute(f"DELETE FROM {_q(table)} WHERE user_id = ANY(%s)", [list(users)])
                conflict = ""
                if table == User._meta.db_table:
                    # Same id and name (checked above) is the same person: take the source's current details, so a
                    # password or switch-off changed since the earlier move is not undone.
                    conflict = " ON CONFLICT (id) DO UPDATE SET " + ", ".join(
                        f"{_q(n)} = EXCLUDED.{_q(n)}" for n in names if n != "id")
                sql = (f"INSERT INTO {_q(table)} ({', '.join(_q(n) for n in names)}) "
                       f"VALUES ({', '.join(['%s'] * len(names))})" + conflict)
                total = 0
                while True:
                    batch = s.fetchmany(2000)
                    if not batch:
                        break
                    rows = []
                    for row in batch:
                        row = [_adapt(v) for v in row]
                        if table == security_table and row[index["user_id"]] in visitors:
                            continue  # a platform admin's home is never here (see _carry_visitors)
                        for column, (kind, nullable) in fix.items():
                            i = index[column]
                            if row[i] is None:
                                continue
                            if kind == "user":
                                if row[i] not in users and row[i] not in visitors:
                                    # Someone of another organisation (a platform admin) did this: moving would
                                    # lose who it was. Refused before anything is switched or deleted.
                                    outsiders.setdefault(row[i], set()).add(f"{table}.{column}")
                                    continue
                            else:
                                new = tr[kind].get(row[i])
                                if new is None:
                                    raise MoveError(f"{table}.{column}: {kind} {row[i]} is missing in the target "
                                                    "(is it upgraded to the same version?).")
                                row[i] = new
                        rows.append(row)
                    d.executemany(sql, rows)
                    total += len(rows)
                counts[table] = total
            _carry_visitors(s, d, dst_alias, visitors, special, steps, users)
            if outsiders:
                raise MoveError("rows name people who belong to another organisation and would not move with it, so "
                                "who did them would be lost: " + "; ".join(
                                    f"user {pk} in {', '.join(sorted(cols))}" for pk, cols in sorted(outsiders.items())[:5])
                                + ". Nothing was moved.")
            if fingerprint is not None:
                fingerprint.update(_fingerprint(s, plan(src_alias, org_id, superusers=False)[0]))
            for table, where, params in steps:  # same number of rows on both sides
                d.execute(f"SELECT count(*) FROM {_q(table)} WHERE {where}", params)
                found = d.fetchone()[0]
                if found != counts[table]:
                    raise MoveError(f"{table}: {counts[table]} rows read but a different number in the target.")
    log(f"Copied {sum(counts.values())} rows in {sum(1 for v in counts.values() if v)} tables.")
    return counts


def _platform_admin_ids(alias):
    """Ids of Varintel's platform admins (superusers named in PLATFORM_ADMINS) in `alias`."""
    from .usernames import platform_admins

    names = sorted(platform_admins())
    if not names:
        return set()
    User = get_user_model()
    with connections[alias].cursor() as c:
        c.execute(f"SELECT id FROM {_q(User._meta.db_table)} WHERE is_superuser AND lower(username) = ANY(%s)", [names])
        return {r[0] for r in c.fetchall()}


def _reference_ids(alias):
    """Ids of platform admins' reference rows in `alias`: whoever they were, whatever PLATFORM_ADMINS says now."""
    with connections[alias].cursor() as c:
        c.execute(f"SELECT id FROM {_q(get_user_model()._meta.db_table)} WHERE password = %s", [REFERENCE_PASSWORD])
        return {r[0] for r in c.fetchall()}


def _carry_visitors(s, d, dst_alias, visitors, special, steps, users):
    """Platform admins who worked in the organisation (named as who did something) don't move with it: they belong to
    Varintel and live in the shared database. So that their names stay on that work, the target gets a reference row
    for each one named: id and name only, no password, switched off, not a superuser (it can't sign in there, and no
    credential of Varintel's reaches a database a client may run). The shared database keeps its own real row: moving
    back never touches it."""
    named = set()
    for table, where, params in steps:
        for column, (kind, _nullable) in special.get(table, {}).items():
            if kind == "user":
                s.execute(f"SELECT DISTINCT {_q(column)} FROM {_q(table)} WHERE ({where}) AND {_q(column)} = ANY(%s)",
                          [*params, sorted(visitors - users)])
                named.update(r[0] for r in s.fetchall())
    if not named:
        return
    User = get_user_model()
    table = _q(User._meta.db_table)
    s.execute(f"SELECT id, username, first_name, last_name, date_joined FROM {table} WHERE id = ANY(%s)", [sorted(named)])
    rows = s.fetchall()
    d.execute(f"SELECT id, username FROM {table} WHERE id = ANY(%s)", [sorted(named)])
    there = dict(d.fetchall())
    for pk, username, first, last, joined in rows:
        if pk in there:
            if there[pk].lower() != username.lower():
                raise MoveError(f"User id {pk} is '{there[pk]}' in the target but platform admin '{username}' here.")
            continue  # the shared database's real account, or a reference row left by an earlier move
        if dst_alias == DEFAULT_DB_ALIAS:
            raise MoveError(f"Platform admin '{username}' (id {pk}) is named here but missing in the shared database.")
        d.execute(f"INSERT INTO {table} (id, password, last_login, is_superuser, username, first_name, last_name, "
                  "email, is_staff, is_active, date_joined) VALUES (%s, %s, NULL, false, %s, %s, %s, '', false, false, %s)",
                  [pk, REFERENCE_PASSWORD, username, first, last, joined])


def changed_since(org_id, alias, then):
    """Tables whose rows in `alias` are not what they were at the copy (`then`, from copy's fingerprint): a write
    that reached the old place afterwards. Run before deleting what a move left behind; nothing is deleted if any."""
    now = fingerprint(org_id, alias)
    return {t: (then.get(t), v) for t, v in now.items() if then.get(t) != v}


def remove(org_id, alias, log=print):
    """Delete the organisation's rows from `alias` (after it has moved away)."""
    steps, users = plan(alias, org_id, superusers=False)
    gone = 0
    with transaction.atomic(using=alias), connections[alias].cursor() as c:
        c.execute("SELECT set_config('app.org', %s, true)", [str(org_id)])
        # Another organisation's rows naming one of these users (work they did there) would lose who did it: refused
        # before anything is deleted. The users stay, and so do the old rows; look at those rows first.
        c.execute("SELECT set_config('app.org', 'all', true)")
        named = []
        org_tables = {m._meta.db_table for m in org_models()}
        for table, columns in _translated_columns().items():
            if table not in org_tables:  # link tables (user rights) carry no organisation: they go with the user
                continue
            for column, (kind, _nullable) in columns.items():
                if kind == "user":
                    c.execute(f"SELECT count(*) FROM {_q(table)} WHERE {_q(column)} = ANY(%s) AND organisation_id <> %s",
                              [users, org_id])
                    n = c.fetchone()[0]
                    if n:
                        named.append(f"{table}.{column} ({n})")
        if named:
            raise MoveError("Not removed: other organisations' rows name people of this one, who would be deleted: "
                            + ", ".join(named[:6]) + ". Nothing was deleted.")
        c.execute("SELECT set_config('app.org', %s, true)", [str(org_id)])
        c.execute("DELETE FROM django_admin_log WHERE user_id = ANY(%s)", [users])  # Django admin site history
        for table, where, params in reversed(steps):
            c.execute(f"DELETE FROM {_q(table)} WHERE {where}", params)
            gone += c.rowcount
    log(f"Removed {gone} rows of the organisation from {alias}.")
    return gone


def offset_sequences(alias, org_id):
    """Number the database's new rows from the organisation's own range (see the top of this file)."""
    if (org_id + 1) * INT_STEP >= 2**31:
        raise MoveError(f"Organisation number {org_id} is past the id ranges an own database can use for users "
                        "(32-bit ids): move auth ids to 64 bits before giving it its own database.")
    with connections[alias].cursor() as c:
        c.execute("SELECT set_config('app.org', %s, false)", [str(org_id)])
        c.execute("""SELECT c.table_name, c.data_type, pg_get_serial_sequence(quote_ident(c.table_name), 'id')
                     FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
                     WHERE c.table_schema = 'public' AND c.column_name = 'id' AND t.table_type = 'BASE TABLE'""")
        for table, kind, seq in c.fetchall():
            if not seq:
                continue
            floor = org_id * (INT_STEP if kind == "integer" else BIG_STEP)
            c.execute(f"SELECT coalesce(max(id), 0) FROM {_q(table)}")
            c.execute("SELECT setval(%s, %s)", [seq, max(c.fetchone()[0], floor)])


def copy_reference_lists(org, alias):
    """States, PIN codes, HSN / SAC and the organisation's own row, into a database that lacks them."""
    from apps.masters.models import HsnCatalog

    from .models import Organisation, Pincode, State

    Organisation.objects.using(alias).bulk_create(
        [Organisation(**{f.attname: getattr(org, f.attname) for f in Organisation._meta.concrete_fields})],
        ignore_conflicts=True)
    for model in (State, Pincode, HsnCatalog):
        if not model.objects.using(alias).exists():
            model.objects.using(alias).bulk_create(list(model.objects.using("default").all()), batch_size=2000)
