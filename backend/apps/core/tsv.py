"""Reading the tab-separated exports (with a header row) that the load commands take; `.gz` files are read as is."""

import csv
import gzip
import os

from django.core.management.base import CommandError


def read_tsv(path, *columns):
    """Rows of `path` as dicts keyed by the header row, values stripped ('NULL' -> ''). Raises when a column is missing."""
    if not os.path.exists(path):
        raise CommandError(f"Missing {path}")
    opener = gzip.open if path.endswith(".gz") else open
    with opener(path, "rt", encoding="utf-8-sig", errors="replace", newline="") as fh:
        reader = csv.DictReader(fh, delimiter="\t", quoting=csv.QUOTE_NONE)
        missing = [c for c in columns if c not in (reader.fieldnames or [])]
        if missing:
            raise CommandError(f"{path}: needs the columns {', '.join(columns)} (missing {', '.join(missing)}).")
        rows = []
        for row in reader:
            clean = {k: ("" if (v or "").strip().upper() == "NULL" else (v or "").strip()) for k, v in row.items() if k}
            if any(clean.values()):
                rows.append(clean)
        return rows
