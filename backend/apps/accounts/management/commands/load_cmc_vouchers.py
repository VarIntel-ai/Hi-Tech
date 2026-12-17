"""Step 3 of the CMC account load: every CMC voucher except purchase bills (VMAS + VDATA), with CMC numbers and dates.

CMC books each document to VDATA; the app keeps the same figures in accounts.Voucher / VoucherLine. The voucher is
copied line by line (CMC ledger -> app ledger as in _cmc.Ledgers), so every ledger and party ends at CMC's balance:

- Sales bills (VMAS.BILLID > 0; series CJ, AG): booked to the SalesInvoice already in the app as its voucher (type
  Sales, the invoice's number), found by its remarks "Loaded from CMC (BILLID n)", else by the number CMC printed
  (NPB.BILL_NO: CJ/25-26/10437; AG bills print as B2/26-27/01205), else by CJ/25-26/<CC_NO>. A bill the app does not
  have yet (AG while the sales load is pending) is skipped and counted under "waiting for the sales bill"; run this
  command again after the sales load. A bill that already has a voucher (posted by the app) is left alone.
- Credit / debit notes (02 credit note, D2 / D3 debit note): a Credit note / Debit note voucher. It is the voucher of
  the SalesNote the sales load made from that CMC note (found through dcnotes.tsv and its remarks
  "Loaded from CMC (BILLMAS_DC n)") and takes that note's number (H2/26-27/00085, as the IRP has it); else of the
  app's SalesNote / PurchaseReturn numbered 02/26-27/85; else it is kept as a CMC voucher (source cmc.VMAS / VMID).
  A note that already has a voucher is left alone. The voucher has CMC's lines, not the note's: CMC's 02/26-27/85
  credits the party 23,213.74 (its header) but has one line of 13,028.56 with no ledger (left out, see below), so
  its sales and GST are the loaded note's 10,185.18 and 13,028.56 goes to CMCDIFF; the party keeps CMC's balance.
- Bank and journal vouchers (B2, JV, any other series): a posted journal voucher (AccountVoucher, series B2 / ...
  monthly or daily like CMC, kind Journal because in this unit's books they carry no bank ledger: CMC pushed them
  from Unit-1 as party against EL) with one line per VDATA row, and its ledger voucher (Receipt / Payment for
  RP_YN R / P). Cheque, cheque date and UTR are kept. Bills are set against these lines in step 4.
- Purchase bills (VMAS.MBID > 0) are posted by step 2 with the app's rules. A bill step 2 could not post (3 CMC
  bills charge CGST + SGST to suppliers registered in another state: MBID 434, 900, 1108) is booked here from CMC's
  own voucher (type Purchase, source cmc.VMAS), so the ledgers still equal CMC's.
- Lines of 0 are left out; a voucher with no line left (cancelled bills, the 4 header-only JV) is not made.
- The few CMC vouchers that do not balance (8 B2 pushed one-sided, CJ 24448 ...) get a line to CMCDIFF
  "CMC vouchers out of balance (difference)" for the difference, so the app voucher balances and every other
  ledger keeps CMC's figure. The report gives their count and total.

Idempotent: a voucher whose number (and type) is already in the app is skipped.

Reads from --dir (tab-separated, header row; C(x) = text with CR/LF/TAB replaced by spaces, D(x) = CONVERT(varchar(10),x,23)):

  series.tsv  SR_CODE YMD SR_NAME   (see load_cmc_purchase_bills)
  vmas.tsv    VMID SR_CODE CC_NO T_DATE BILLID MBID RP_YN BOOK_CODE CHQ_NO CHQ_DT UTR_NO
      SELECT VMID, SR_CODE, CC_NO, D(T_DATE), ISNULL(BILLID,0), ISNULL(MBID,0), ISNULL(RP_YN,''), ISNULL(BOOK_CODE,''),
             C(CHQ_NO), D(CHQ_DT), C(UTR_NO)
      FROM VMAS WHERE COMP_CD='EM' ORDER BY VMID
  npb.tsv     (optional here; see load_cmc_open_items) for the printed sales bill numbers
  dcnotes.tsv BILLID SR_CODE CC_NO T_DATE   (optional; the CMC note each loaded SalesNote came from)
      SELECT BILLID, SR_CODE, CC_NO, D(T_DATE) FROM BILLMAS_DC ORDER BY BILLID
  vdata.tsv   ID VMID AC_CODE AMOUNT NARR      (AMOUNT: + debit, - credit)
      SELECT v.ID, v.VMID, ISNULL(v.AC_CODE,''), ISNULL(v.AMOUNT,0), LEFT(C(v.NARR),200)
      FROM VDATA v JOIN VMAS m ON m.VMID=v.VMID AND m.COMP_CD='EM' ORDER BY v.VMID, v.ID

Run with --dry-run first: it prints what would change and writes nothing.
"""

from collections import Counter, defaultdict

from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone

from apps.accounts.models import AccountVoucher, AccountVoucherLine, Voucher, VoucherLine
from apps.core.models import DocType
from apps.purchase.models import PurchaseBill, PurchaseReturn
from apps.sales.models import SalesInvoice, SalesNote

from ._cmc import (
    VMAS_SOURCE, ZERO, Ledgers, SalesNotes, Years, bump_after, cmc_number, cmc_series, company_from, dec, diff_ledger, day, num,
    read, report, series_modes, text,
)

T = Voucher.VoucherType
NOTES = {"02": T.CREDIT_NOTE, "D2": T.DEBIT_NOTE, "D3": T.DEBIT_NOTE}
BATCH = 2000


def vdata_by_vmid(folder):
    """VMID -> [(VDATA.ID, AC_CODE, amount, narration)] in ID order, lines of 0 left out."""
    out = defaultdict(list)
    for row in read(folder, "vdata.tsv"):
        row += [""] * (5 - len(row))
        amount = dec(row[3])
        if amount:
            out[text(row[1])].append((num(row[0]), text(row[2]), amount, text(row[4])))
    for rows in out.values():
        rows.sort()
    return out


class Command(BaseCommand):
    help = "Load CMC vouchers (sales bills, notes, bank, journal) with CMC numbers (idempotent). Step 3 of the CMC account load."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with series.tsv, vmas.tsv, vdata.tsv")
        parser.add_argument("--company", default="", help="Company code (default: the only company)")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        company = company_from(opts)
        folder = opts["dir"]
        stats, notes = Counter(), []
        vmas = read(folder, "vmas.tsv")
        vdata = vdata_by_vmid(folder)
        with transaction.atomic():
            self._load(company, folder, vmas, vdata, stats, notes)
            if opts["dry_run"]:
                transaction.set_rollback(True)
        report(self, stats, opts["dry_run"], notes)

    def _load(self, company, folder, vmas, vdata, stats, notes):
        years = Years(company)
        modes = series_modes(folder)
        ledgers = Ledgers(company)
        diff = diff_ledger(company)
        invoices_by_billid, invoices_by_number = {}, {}
        for inv in SalesInvoice.objects.filter(company=company).exclude(number="").only("pk", "number", "remarks", "voucher_id", "party_id"):
            invoices_by_number[inv.number] = inv
            if inv.remarks.startswith("Loaded from CMC (BILLID "):
                invoices_by_billid[inv.remarks.split("BILLID ", 1)[1].split(")", 1)[0]] = inv
        # The number CMC printed on each sales bill (AG prints B2/26-27/01205, one AG bill 02/2025-26/876).
        printed = {text(r[1]): text(r[5]) for r in read(folder, "npb.tsv", required=False) if num(r[1])}
        sales_notes = {n.number: n for n in SalesNote.objects.filter(company=company).exclude(number="").only("pk", "number", "voucher_id")}
        loaded_notes = SalesNotes(company, folder, years)
        returns = {r.number: r for r in PurchaseReturn.objects.filter(company=company).exclude(number="").only("pk", "number", "voucher_id")}
        existing = set(Voucher.objects.filter(company=company).values_list("number", "voucher_type"))
        posted_bills = {int(r.split(";", 1)[0].split()[2]) for r in PurchaseBill.objects.filter(
            company=company, remarks__startswith="CMC MBID ").values_list("remarks", flat=True)}
        series_of, used = {}, defaultdict(list)
        pending = []  # (Voucher, [VoucherLine], document to link or None)
        diff_total, diff_count = ZERO, 0

        for row in sorted(vmas, key=lambda r: (day(r[3]), num(r[0]))):
            row += [""] * (11 - len(row))
            vmid, sr, cc_no, t_date, billid, mbid, rp_yn, _book, chq_no, chq_dt, utr = row[:11]
            stats["CMC vouchers"] += 1
            if num(mbid) and num(mbid) in posted_bills:
                stats["purchase bills posted by step 2 (skipped here)"] += 1
                continue
            lines = vdata.get(vmid, [])
            if not lines:
                stats["no line in CMC (not made)"] += 1
                continue
            when = day(t_date)
            fy = years(when)
            number = cmc_number(sr, modes.get(sr, "Y"), num(cc_no), when, fy)
            rows, missing = [], []
            for _id, code, amount, narr in lines:
                if not code:  # one CMC line names no ledger (02/26-27/85, 13,028.56): it is in no CMC ledger either
                    stats["CMC lines with no ledger code (left out; difference to CMCDIFF)"] += 1
                    continue
                account = ledgers(code)
                if account is None:
                    missing.append(code)
                rows.append((account, amount, narr))
            if missing:
                stats["not made: ledger missing (run load_cmc_ledgers)"] += 1
                notes.append(f"  VMID {vmid} {number}: no app ledger for {', '.join(sorted(set(missing)))}")
                continue
            total = sum((a for _, a, _ in rows), ZERO)
            if total:
                rows.append((diff, -total, f"CMC voucher out of balance by {total}"))

            if num(mbid):
                # Step 2 could not post it with the app's rules (e.g. CMC charged CGST + SGST to an out-of-state
                # supplier): CMC's own voucher keeps the ledgers right.
                if (number, T.PURCHASE) in existing:
                    stats["purchase bills already booked from CMC's voucher"] += 1
                    continue
                vtype, doc, narration = T.PURCHASE, None, f"Purchase bill {number} (CMC voucher; not posted as a bill)"
                notes.append(f"  MBID {mbid} {number}: not a bill in the app; booked from CMC's voucher")
            elif num(billid):
                inv = (invoices_by_billid.get(text(billid)) or invoices_by_number.get(printed.get(text(billid), ""))
                       or invoices_by_number.get(number))
                if inv is None:
                    stats[f"waiting for the sales bill ({sr})"] += 1
                    continue
                if inv.voucher_id or (inv.number, T.SALES) in existing:
                    stats["sales bills already booked"] += 1
                    continue
                vtype, doc, narration = T.SALES, inv, f"Sales invoice {inv.number} (CMC)"
                number = inv.number  # AG bills print as B2/26-27/01205 (NPB.BILL_NO), not AG/26-27/1205
            elif sr in NOTES:
                vtype = NOTES[sr]
                doc = loaded_notes.get(sr, num(cc_no), when)
                if doc is not None:
                    number = doc.number
                else:
                    doc = sales_notes.get(number) or (returns.get(number) if sr == "D2" else None)
                if (number, vtype) in existing or (doc is not None and doc.voucher_id):
                    stats["notes already booked"] += 1
                    continue
                narration = f"{'Credit' if vtype == T.CREDIT_NOTE else 'Debit'} note {number} (CMC): {rows[0][2]}"
            else:
                key = (fy.pk, sr)
                if key not in series_of:
                    series_of[key] = cmc_series(company, fy, sr, DocType.JOURNAL_VOUCHER, modes.get(sr, "Y"), "Bank / journal vouchers")
                series = series_of[key]
                if AccountVoucher.objects.filter(company=company, series=series, number=number).exists():
                    stats["bank / journal vouchers already loaded"] += 1
                    continue
                self._account_voucher(company, fy, series, number, when, rows, rp_yn, chq_no, chq_dt, utr)
                used[series.pk].append((when, num(cc_no)))
                stats[f"bank / journal vouchers made ({sr})"] += 1
                diff_total, diff_count = diff_total + total, diff_count + bool(total)
                continue

            voucher = Voucher(company=company, financial_year=fy, voucher_type=vtype, number=number, date=when,
                              narration=narration[:300], source_model=doc._meta.label if doc is not None else VMAS_SOURCE,
                              source_id=doc.pk if doc is not None else num(vmid))
            vlines = [VoucherLine(account=a, debit=max(amt, ZERO), credit=max(-amt, ZERO), narration=n[:200]) for a, amt, n in rows]
            pending.append((voucher, vlines, doc))
            existing.add((number, vtype))
            stats[f"vouchers made ({vtype.label})"] += 1
            diff_total, diff_count = diff_total + total, diff_count + bool(total)
            if len(pending) >= BATCH:
                self._flush(pending)
        self._flush(pending)
        for series in series_of.values():
            bump_after(series, used[series.pk])
        stats["vouchers out of balance in CMC (difference to CMCDIFF)"] = diff_count
        stats["CMCDIFF total (debit +)"] = -diff_total

    def _flush(self, pending):
        if not pending:
            return
        Voucher.objects.bulk_create([v for v, _, _ in pending], batch_size=BATCH)
        lines = []
        for voucher, vlines, _ in pending:
            for line in vlines:
                line.voucher = voucher
                lines.append(line)
        VoucherLine.objects.bulk_create(lines, batch_size=BATCH * 3)
        by_model = defaultdict(list)
        for voucher, _, doc in pending:
            if doc is not None:
                doc.voucher = voucher
                by_model[type(doc)].append(doc)
        for model, docs in by_model.items():
            model.objects.bulk_update(docs, ["voucher"], batch_size=BATCH)
        pending.clear()

    def _account_voucher(self, company, fy, series, number, when, rows, rp_yn, chq_no, chq_dt, utr):
        utr, chq_no = text(utr), text(chq_no)
        av = AccountVoucher.objects.create(
            company=company, financial_year=fy, series=series, kind=AccountVoucher.Kind.JOURNAL, number=number, date=when,
            mode=AccountVoucher.Mode.NEFT if utr else AccountVoucher.Mode.CHEQUE if chq_no else "",
            cheque_no=chq_no[:20], cheque_date=day(chq_dt), utr_no=utr[:40], narration=rows[0][2][:300],
            status=AccountVoucher.Status.POSTED, posted_at=timezone.now(),
        )
        AccountVoucherLine.objects.bulk_create(
            AccountVoucherLine(voucher=av, line_no=n, account=a, debit=max(amt, ZERO), credit=max(-amt, ZERO), narration=narr[:200])
            for n, (a, amt, narr) in enumerate(rows, 1)
        )
        vtype = {"R": T.RECEIPT, "P": T.PAYMENT}.get(text(rp_yn), T.JOURNAL)
        voucher = Voucher.objects.create(company=company, financial_year=fy, voucher_type=vtype, number=number, date=when,
                                         narration=(av.narration or f"CMC voucher {number}")[:300],
                                         source_model=av._meta.label, source_id=av.pk)
        VoucherLine.objects.bulk_create(
            VoucherLine(voucher=voucher, account=a, debit=max(amt, ZERO), credit=max(-amt, ZERO), narration=narr[:200])
            for a, amt, narr in rows
        )
        av.voucher = voucher
        av.save(update_fields=["voucher"])
        return av
