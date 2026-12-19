"""Group branding, login network and group settings were one row each (saved as id 1) before organisations. Saving
an explicit id does not move Postgres' id counter, so the second organisation's first row would be given id 1 again
and fail. Move each counter past the rows already there (never backwards)."""

from django.db import migrations

TABLES = ["core_branding", "core_loginnetwork", "core_groupsettings"]


def advance(apps, schema_editor):
    conn = schema_editor.connection
    if conn.vendor != "postgresql":
        return
    with conn.cursor() as c:
        for table in TABLES:
            c.execute("SELECT pg_get_serial_sequence(%s, 'id')", [table])
            seq = c.fetchone()[0]
            if not seq:
                continue
            c.execute(f"SELECT coalesce(max(id), 0) FROM {conn.ops.quote_name(table)}")
            top = c.fetchone()[0]
            c.execute(f"SELECT last_value, is_called FROM {seq}")
            last, called = c.fetchone()
            if top > (last if called else last - 1):
                c.execute("SELECT setval(%s, %s, true)", [seq, top])


class Migration(migrations.Migration):
    dependencies = [("core", "0035_organisation_left_behind")]
    operations = [migrations.RunPython(advance, migrations.RunPython.noop)]
