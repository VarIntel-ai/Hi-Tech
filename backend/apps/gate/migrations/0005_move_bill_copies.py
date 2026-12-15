"""Each gate entry's single bill copy becomes its first attached copy, and the copy then owns the stored file.

The entry's old `bill_copy` field is cleared once its file is handed over, so one stored file never has two owners.
If the same file was uploaded to more than one entry in the past (the new rule allows a file only once), the first
entry gets the copy and the others keep their `bill_copy` as a read-only "older bill copy": nothing disappears.
A file missing from storage is left as it was.
"""

import hashlib

from django.db import migrations


def forwards(apps, schema_editor):
    GateEntry = apps.get_model("gate", "GateEntry")
    GateCopy = apps.get_model("gate", "GateCopy")
    for entry in GateEntry.objects.exclude(bill_copy="").order_by("pk"):
        try:
            with entry.bill_copy.open("rb") as fh:
                digest = hashlib.sha256()
                size = 0
                for chunk in iter(lambda: fh.read(65536), b""):
                    digest.update(chunk)
                    size += len(chunk)
        except (FileNotFoundError, OSError):
            continue
        sha = digest.hexdigest()
        if GateCopy.objects.filter(company_id=entry.company_id, sha256=sha).exists():
            # a duplicate of an earlier entry's file: stays as this entry's read-only older bill copy, with its fingerprint
            # kept so the duplicate check still sees it even if the other entry's copy is deleted later
            GateEntry.objects.filter(pk=entry.pk).update(bill_copy_sha256=sha)
            continue
        GateCopy.objects.create(
            company_id=entry.company_id, entry=entry, file=entry.bill_copy.name, name=entry.bill_copy.name.rsplit("/", 1)[-1][:200],
            size=size, sha256=sha, uploaded_by_id=entry.created_by_id, attached_at=entry.updated_at,
        )
        GateEntry.objects.filter(pk=entry.pk).update(bill_copy="")


class Migration(migrations.Migration):
    dependencies = [("gate", "0004_gate_copies")]
    operations = [migrations.RunPython(forwards, migrations.RunPython.noop)]
