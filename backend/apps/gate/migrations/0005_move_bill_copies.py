"""Each gate entry's single bill copy becomes its first attached copy (the file is not moved, only referenced)."""

import hashlib

from django.db import migrations


def forwards(apps, schema_editor):
    GateEntry = apps.get_model("gate", "GateEntry")
    GateCopy = apps.get_model("gate", "GateCopy")
    for entry in GateEntry.objects.exclude(bill_copy=""):
        try:
            with entry.bill_copy.open("rb") as fh:
                digest = hashlib.sha256()
                size = 0
                for chunk in iter(lambda: fh.read(65536), b""):
                    digest.update(chunk)
                    size += len(chunk)
        except (FileNotFoundError, OSError):
            continue  # the file is gone from storage; nothing to carry over
        sha = digest.hexdigest()
        if GateCopy.objects.filter(company_id=entry.company_id, sha256=sha).exists():
            continue
        GateCopy.objects.create(
            company_id=entry.company_id, entry=entry, file=entry.bill_copy.name, name=entry.bill_copy.name.rsplit("/", 1)[-1][:200],
            size=size, sha256=sha, uploaded_by_id=entry.created_by_id, attached_at=entry.updated_at,
        )


class Migration(migrations.Migration):
    dependencies = [("gate", "0004_gate_copies")]
    operations = [migrations.RunPython(forwards, migrations.RunPython.noop)]
