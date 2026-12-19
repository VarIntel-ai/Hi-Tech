"""Fill note transport / boxes and bill header fields on documents already loaded from CMC (SAL-02, SAL-07).

Works only on documents load_cmc_sale_bills (and import_cj.py for CJ) already put in the app, found by their remarks
"Loaded from CMC (BILLMAS_DC n)" / "Loaded from CMC (BILLID n)". Run it after those loads.

Credit / debit notes (SAL-02), from BILLMAS_DC / BILLDATA_DC:
- vehicle no. (VEH_NO, spaces removed), driver (D_NAME), transporter (TRANSPORT), packages (T_CASE), packing (PACKING):
  set when the app's field is still empty / 0.
- each line's boxes (T_CASE), pieces per box (AVG_QTY) and box breakdown (P_SIZE1 / P_SIZE2), the way
  load_cmc_sales_extras fills bill lines: set when the line has none yet. Lines are matched by their order in CMC
  (the same ROW_NUMBER the note load used).

Sale bills (SAL-07), from BILLMAS:
- sale type (S_TYPE: TAX INVOICE / SERVICE / JOB WORK SALE), set when blank;
- credit days as billed: due date = bill date + CR_DAYS (the print reads credit days from the due date). This one is
  corrected when it differs: these are CMC's own bills and CMC's figure is the right one;
- an e-way bill typed by hand (ST38_NO, spaces and tabs removed, 12 digits) -> manual e-way bill no., when blank.
  LOAD-06 also put these numbers on the bill's e-invoice as if the IRP had made them. With --move-typed-ewb, an
  e-invoice whose e-way bill no. is the typed one and carries no e-way bill date (so the IRP did not return it) has
  it cleared: the app then does not treat it as an e-way bill it can cancel or change on the portal.

Idempotent: a second run changes nothing. Reads tab-separated files from --dir (header row optional), exported from
High Tech's CMC database (EM25), e.g. with plan-data/tools/msx.sh OUT "SQL":

  note_transport.tsv
    SELECT BILLID, REPLACE(ISNULL(VEH_NO,''),' ',''), ISNULL(D_NAME,''), ISNULL(TRANSPORT,''), ISNULL(T_CASE,0),
           ISNULL(PACKING,'')
    FROM BILLMAS_DC
  note_boxes.tsv
    SELECT d.BILLID, ROW_NUMBER() OVER (PARTITION BY d.BILLID ORDER BY ISNULL(d.SNO,0), d.ID), d.QNTY,
           ISNULL(d.T_CASE,0), ISNULL(d.AVG_QTY,0), ISNULL(d.P_SIZE1,''), ISNULL(d.P_SIZE2,'')
    FROM BILLDATA_DC d
  bill_headers.tsv
    SELECT BILLID, CONVERT(varchar(10),T_DATE,23), ISNULL(S_TYPE,''), ISNULL(CR_DAYS,0),
           REPLACE(ISNULL(ST38_NO,''), CHAR(9), ' ')
    FROM BILLMAS WHERE SR_CODE IN ('AG','CJ')

  python manage.py load_cmc_sales_headers --dir <folder> --company HT1 --dry-run
"""

import re
from collections import Counter
from datetime import timedelta

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.gst.models import EInvoice
from apps.sales.models import SaleType, SalesInvoice, SalesNote, SalesNoteLine

from ._cmc import company_from, day, dec, loaded_bills, read, text
from .load_cmc_sales_extras import line_boxes

NOTE_REMARK = re.compile(r"^Loaded from CMC \(BILLMAS_DC (\d+)\)")
SALE_TYPES = {"SERVICE": SaleType.SERVICE, "TAX INVOICE": SaleType.TAX, "NORMAL SALE": SaleType.TAX,
              "JOB WORK SALE": SaleType.JOB_WORK}


def loaded_notes(company):
    """{CMC BILLMAS_DC id: app note id}."""
    out = {}
    for pk, remarks in SalesNote.objects.filter(company=company, remarks__startswith="Loaded from CMC (BILLMAS_DC ").values_list("pk", "remarks"):
        m = NOTE_REMARK.match(remarks)
        if m:
            out[m.group(1)] = pk
    return out


def typed_ewb(value):
    """A typed e-way bill no. as 12 digits ('3823 9513 6330' -> '382395136330'), or '' when it is not one."""
    digits = re.sub(r"\s", "", text(value))
    return digits if len(digits) == 12 and digits.isdigit() else ""


class Command(BaseCommand):
    help = "Fill note transport/boxes and bill sale type, credit days and typed e-way bill no. from CMC (idempotent)."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True)
        parser.add_argument("--company", default="", help="Company code (default: the only company)")
        parser.add_argument("--move-typed-ewb", action="store_true",
                            help="Clear a typed e-way bill no. that LOAD-06 put on the e-invoice (kept as the manual one)")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        self.company = company_from(opts)
        self.stats = Counter()
        folder = opts["dir"]
        with transaction.atomic():
            self._notes(folder)
            self._note_boxes(folder)
            self._bills(folder, opts["move_typed_ewb"])
            if opts["dry_run"]:
                transaction.set_rollback(True)
        for key in sorted(self.stats):
            self.stdout.write(f"{key}: {self.stats[key]}")
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")

    # ------------------------------------------------------------------ notes

    def _notes(self, folder):
        notes = loaded_notes(self.company)
        objs = SalesNote.objects.in_bulk(list(notes.values()))
        changed = []
        for billid, veh, driver, transporter, t_case, packing, *_ in read(folder, "note_transport.tsv"):
            self.stats["notes in CMC"] += 1
            note = objs.get(notes.get(billid))
            if note is None:
                self.stats["notes not in the app"] += 1
                continue
            values = {"vehicle_no": text(veh).upper()[:15], "driver_name": text(driver)[:60],
                      "transporter_name": text(transporter)[:100], "packages": max(int(dec(t_case)), 0),
                      "packing_note": text(packing)[:40]}
            fields = [f for f, v in values.items() if v and not getattr(note, f)]
            if not fields:
                self.stats["notes: nothing to fill" if not any(values.values()) else "notes: already filled"] += 1
                continue
            for f in fields:
                setattr(note, f, values[f])
                self.stats[f"notes: {f} set"] += 1
            changed.append(note)
            self.stats["notes changed"] += 1
        SalesNote.objects.bulk_update(changed, ["vehicle_no", "driver_name", "transporter_name", "packages", "packing_note"])

    def _note_boxes(self, folder):
        notes = loaded_notes(self.company)
        lines = {(l.note_id, l.line_no): l for l in SalesNoteLine.objects.filter(note_id__in=notes.values())}
        changed = []
        for billid, line_no, qty, t_case, avg, p1, p2, *_ in [r + [""] * (7 - len(r)) for r in read(folder, "note_boxes.tsv")]:
            self.stats["note lines in CMC"] += 1
            line = lines.get((notes.get(billid), int(dec(line_no))))
            if line is None:
                self.stats["note lines not in the app (note not loaded, or cancelled)"] += 1
                continue
            pack_qty, packets, breakdown = line_boxes(dec(qty), dec(t_case), dec(avg), p1, p2)
            if not (pack_qty or packets or breakdown):
                self.stats["note lines: no boxes in CMC"] += 1
                continue
            if line.pack_qty or line.packets or line.box_breakdown:
                self.stats["note lines: boxes already set"] += 1
                continue
            line.pack_qty, line.packets, line.box_breakdown = pack_qty, packets, breakdown
            changed.append(line)
            self.stats["note lines: boxes set"] += 1
            self.stats["note lines: breakdown kept as typed"] += bool(breakdown)
        SalesNoteLine.objects.bulk_update(changed, ["pack_qty", "packets", "box_breakdown"])

    # ------------------------------------------------------------------ bills

    def _bills(self, folder, move_typed):
        bills = loaded_bills(self.company)
        objs = SalesInvoice.objects.in_bulk(list(bills.values()))
        einvoices = {e.invoice_id: e for e in EInvoice.objects.filter(invoice_id__in=bills.values())}
        changed, moved = {}, []
        for billid, on, s_type, cr_days, st38, *_ in [r + [""] * (5 - len(r)) for r in read(folder, "bill_headers.tsv")]:
            self.stats["bills in CMC"] += 1
            inv = objs.get(bills.get(billid))
            if inv is None:
                self.stats["bills not in the app"] += 1
                continue
            sale_type = SALE_TYPES.get(text(s_type).upper(), "")
            if sale_type and not inv.sale_type:
                inv.sale_type = sale_type
                changed[inv.pk] = inv
                self.stats[f"bills: sale type set ({sale_type})"] += 1
            on = day(on) or inv.date
            due = on + timedelta(days=int(dec(cr_days)))
            if inv.due_date != due:
                inv.due_date = due
                changed[inv.pk] = inv
                self.stats["bills: due date set from the credit days billed"] += 1
            if text(st38):
                number = typed_ewb(st38)
                if not number:
                    self.stats["typed e-way bill no. skipped: not 12 digits"] += 1
                    continue
                if not inv.manual_ewb_no:
                    inv.manual_ewb_no = number
                    changed[inv.pk] = inv
                    self.stats["bills: typed e-way bill no. set"] += 1
                einv = einvoices.get(inv.pk)
                if einv is not None and einv.ewb_no == number and einv.ewb_date is None:
                    self.stats["e-invoices carrying the typed e-way bill no. (LOAD-06)"] += 1
                    if move_typed:
                        einv.ewb_no = ""
                        moved.append(einv)
        SalesInvoice.objects.bulk_update(list(changed.values()), ["sale_type", "due_date", "manual_ewb_no"])
        self.stats["bills changed"] += len(changed)
        for einv in moved:
            einv.save(update_fields=["ewb_no", "updated_at"])
        self.stats["e-invoices: typed e-way bill no. moved off"] += len(moved)
