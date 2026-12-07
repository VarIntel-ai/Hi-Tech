from django.db import migrations

STATES = [
    ("01", "Jammu and Kashmir", "JK"), ("02", "Himachal Pradesh", "HP"), ("03", "Punjab", "PB"),
    ("04", "Chandigarh", "CH"), ("05", "Uttarakhand", "UK"), ("06", "Haryana", "HR"), ("07", "Delhi", "DL"),
    ("08", "Rajasthan", "RJ"), ("09", "Uttar Pradesh", "UP"), ("10", "Bihar", "BR"), ("11", "Sikkim", "SK"),
    ("12", "Arunachal Pradesh", "AR"), ("13", "Nagaland", "NL"), ("14", "Manipur", "MN"), ("15", "Mizoram", "MZ"),
    ("16", "Tripura", "TR"), ("17", "Meghalaya", "ML"), ("18", "Assam", "AS"), ("19", "West Bengal", "WB"),
    ("20", "Jharkhand", "JH"), ("21", "Odisha", "OD"), ("22", "Chhattisgarh", "CG"), ("23", "Madhya Pradesh", "MP"),
    ("24", "Gujarat", "GJ"), ("26", "Dadra and Nagar Haveli and Daman and Diu", "DN"), ("27", "Maharashtra", "MH"),
    ("29", "Karnataka", "KA"), ("30", "Goa", "GA"), ("31", "Lakshadweep", "LD"), ("32", "Kerala", "KL"),
    ("33", "Tamil Nadu", "TN"), ("34", "Puducherry", "PY"), ("35", "Andaman and Nicobar Islands", "AN"),
    ("36", "Telangana", "TS"), ("37", "Andhra Pradesh", "AD"), ("38", "Ladakh", "LA"),
    ("96", "Other Country", "OC"), ("97", "Other Territory", "OT"),
]


def load(apps, schema_editor):
    State = apps.get_model("core", "State")
    for code, name, short in STATES:
        State.objects.update_or_create(code=code, defaults={"name": name, "short_name": short})


class Migration(migrations.Migration):
    dependencies = [("core", "0001_initial")]
    operations = [migrations.RunPython(load, migrations.RunPython.noop)]
