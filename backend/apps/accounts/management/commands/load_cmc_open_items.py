"""Step 4 of the CMC account load: bill-wise open items (NPB, 29,955 rows) and their knock-offs (NPDATA, 4,249 rows).

Open items (accounts.OpenItem). Side R = customer owes us (amount = NPB.T_BAMT), side P = we owe the supplier
(amount = -NPB.T_BAMT); due date = NPB.P_DO when CMC has one.

- Sales bills (NPB.BILLID): the SalesInvoice already in the app (by number = NPB.BILL_NO, or remarks
  "Loaded from CMC (BILLID n)"). A bill the app has an open item for already keeps it (its due date is set). A bill
  not in the app yet (AG while the sales load is pending) is counted under "waiting for the sales bill"; run this
  command again after it is loaded.
- Purchase bills (NPB.MBID): the open item post_bill made for the bill (step 2) gets CMC's due date. CMC keeps no
  bill-wise item for the 697 bills of parties it does not track bill-wise (ACMAS.DREF_YN); their app open items are
  removed, as in CMC (the ledger balance is unchanged).
- On-account rows of bank vouchers (NPB.VMDATAID, 24 rows): an on-account item ("OA") on the voucher line (step 3).
- The other 7 rows are credit / debit notes (02 / D3 with CC_NO = BILL_NO): an item "CN" / "DN" on the note's voucher.

Knock-offs (NPDATA: which voucher paid how much of which NPB item; P_AMT is in the bill's own sign, so the app
settles -P_AMT on side R and P_AMT on side P):

- On a CMC bank / journal voucher that has a line for the bill's party: an Allocation on that line (as the voucher
  screen's "Against Ref").
- Otherwise (credit / debit notes 02 and D2 set against bills, JV entries with no ledger lines, receipts booked to
  another party code): an Adjustment "CMC knock-off <voucher no>" setting the bills against one counter item of that
  voucher (CN / DN / OA, amount = minus the total set off, so it nets to zero, source cmc.KNOCKOFF).
- Rows whose bill is not in the app (AG waiting) are counted and done on the next run.

Idempotent: every run first removes the allocations and adjustments it made before, then sets them again, and finally
recomputes OpenItem.settled from all allocations and adjustments (so the app's own ones are kept).

Reads from --dir (tab-separated, header row; C(x) = text with CR/LF/TAB replaced by spaces, D(x) = CONVERT(varchar(10),x,23)):

  series.tsv, vmas.tsv, vdata.tsv, dcnotes.tsv   (see load_cmc_vouchers)
  npb.tsv     NPID BILLID MBID VMDATAID SR_CODE BILL_NO BILL_DATE AC_CODE T_BAMT P_DO
      SELECT NPID, ISNULL(BILLID,0), ISNULL(MBID,0), ISNULL(VMDATAID,0), ISNULL(SR_CODE,''), C(BILL_NO), D(BILL_DATE),
             AC_CODE, ISNULL(T_BAMT,0), D(P_DO)
      FROM NPB WHERE COMP_CD='EM' ORDER BY NPID
  npdata.tsv  ID VMID NPID P_AMT
      SELECT ID, VMID, NPID, ISNULL(P_AMT,0) FROM NPDATA ORDER BY ID

Run with --dry-run first: it prints what would change and writes nothing.
"""

from collections import Counter, defaultdict

from django.core.management.base import BaseCommand
from django.db import transaction
from django.db.models import Sum

from apps.accounts.models import (
    AccountVoucher, AccountVoucherLine, Adjustment, AdjustmentLine, Allocation, OpenItem, Voucher,
)
from apps.purchase.models import PurchaseBill
from apps.sales.models import DocStatus, SalesInvoice

from ._cmc import (
    KO_REMARK, KO_SOURCE, ZERO, Ledgers, SalesNotes, Years, cmc_number, company_from, dec, day, num, read, report, series_modes,
    text,
)
from .load_cmc_vouchers import NOTES, vdata_by_vmid

R, P = OpenItem.Side.RECEIVABLE, OpenItem.Side.PAYABLE
INVOICE = SalesInvoice._meta.label
BILL = PurchaseBill._meta.label
VOUCHER = Voucher._meta.label
ACCOUNT_VOUCHER = AccountVoucher._meta.label


def side_of(ac_code):
    return P if text(ac_code).startswith("SC") else R


def signed(side, t_bamt):
    """App amount of an NPB item: what the customer owes (R) or what we owe (P)."""
    return t_bamt if side == R else -t_bamt


class Command(BaseCommand):
    help = "Load CMC bill-wise open items and knock-offs (idempotent). Step 4 of the CMC account load."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with series.tsv, vmas.tsv, vdata.tsv, npb.tsv, npdata.tsv")
        parser.add_argument("--company", default="", help="Company code (default: the only company)")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        company = company_from(opts)
        folder = opts["dir"]
        stats, notes = Counter(), []
        with transaction.atomic():
            self._load(company, folder, stats, notes)
            if opts["dry_run"]:
                transaction.set_rollback(True)
        report(self, stats, opts["dry_run"], notes)

    # ------------------------------------------------------------------ setup

    def _load(self, company, folder, stats, notes):
        self.company, self.stats, self.notes = company, stats, notes
        years = Years(company)
        modes = series_modes(folder)
        self.ledgers = Ledgers(company)
        self.party_ledger = {p.pk: p.ledger_id for p in self.ledgers.parties.values()}
        self.vdata = vdata_by_vmid(folder)
        self.vm = {}
        self.note_vmid = {}  # (SR, CC_NO, date) -> VMID
        self.mb_vmid = {}  # MBID -> VMID
        loaded_notes = SalesNotes(company, folder, years)
        for row in read(folder, "vmas.tsv"):
            row += [""] * (11 - len(row))
            vmid, sr, cc_no, t_date = row[0], row[1], num(row[2]), day(row[3])
            number = cmc_number(sr, modes.get(sr, "Y"), cc_no, t_date, years(t_date))
            note = loaded_notes.get(sr, cc_no, t_date) if sr in NOTES else None
            if note is not None:
                number = note.number  # step 3 gave the voucher the loaded SalesNote's number (H2/26-27/00085)
            self.vm[vmid] = {"sr": sr, "date": t_date, "number": number, "billid": num(row[4]), "mbid": num(row[5])}
            if sr in NOTES:
                self.note_vmid[(sr, cc_no, t_date)] = vmid
            if num(row[5]):
                self.mb_vmid[num(row[5])] = vmid
        self.vdata_line = {}  # VDATA.ID -> (VMID, line_no on the CMC voucher made in step 3)
        for vmid, rows in self.vdata.items():
            for n, (vid, *_rest) in enumerate(rows, 1):
                self.vdata_line[vid] = (vmid, n)

        self.invoices_by_number, self.invoices_by_billid = {}, {}
        for inv in SalesInvoice.objects.filter(company=company).exclude(number="").only("pk", "number", "remarks", "date", "party_id", "status"):
            self.invoices_by_number[inv.number] = inv
            if inv.remarks.startswith("Loaded from CMC (BILLID "):
                self.invoices_by_billid[int(inv.remarks.split("BILLID ", 1)[1].split(")", 1)[0])] = inv
        self.bills = {}
        for bill in PurchaseBill.objects.filter(company=company, remarks__startswith="CMC MBID ").only("pk", "remarks"):
            self.bills[int(bill.remarks.split(";", 1)[0].split()[2])] = bill
        numbers = {v["number"] for v in self.vm.values() if not v["billid"] and not v["mbid"] and v["sr"] not in NOTES}
        self.account_vouchers = {av.number: av for av in AccountVoucher.objects.filter(
            company=company, number__in=numbers, status=AccountVoucher.Status.POSTED)}
        self.lines = defaultdict(list)
        for line in AccountVoucherLine.objects.filter(voucher__in=self.account_vouchers.values()).order_by("voucher_id", "line_no"):
            self.lines[line.voucher_id].append(line)
        self.gl = {(v.number, v.voucher_type): v for v in Voucher.objects.filter(
            company=company, voucher_type__in=set(NOTES.values()) | {Voucher.VoucherType.PURCHASE}).only("pk", "number", "voucher_type")}

        self._clear()
        items = self._open_items(read(folder, "npb.tsv"))
        self._knock_offs(read(folder, "npdata.tsv"), items)
        self._settle()

    def _clear(self):
        """Remove what an earlier run made, so it can be made again."""
        gone = Allocation.objects.filter(line__voucher__in=self.account_vouchers.values()).delete()[0]
        adjustments = Adjustment.objects.filter(company=self.company, remarks__startswith=KO_REMARK)
        gone += AdjustmentLine.objects.filter(adjustment__in=adjustments).delete()[0]
        gone += adjustments.delete()[0]
        gone += OpenItem.objects.filter(company=self.company, source_model=KO_SOURCE).delete()[0]
        if gone:
            self.stats["records of an earlier run replaced"] = gone

    # ------------------------------------------------------------------ open items

    def _open_items(self, npb):
        company, stats = self.company, self.stats
        existing = {(i.source_model, i.source_id): i for i in OpenItem.objects.filter(
            company=company, is_cancelled=False).exclude(source_model=KO_SOURCE)}
        items, new, changed, cmc_total = {}, [], {}, Counter()
        seen_bills = set()
        for row in npb:
            row += [""] * (10 - len(row))
            npid, billid, mbid, vmdataid, _sr, bill_no, bill_date, ac, t_bamt, p_do = row[:10]
            t_bamt, due = dec(t_bamt), day(p_do)
            stats["CMC open items (NPB)"] += 1
            if num(billid):
                inv = self.invoices_by_billid.get(num(billid)) or self.invoices_by_number.get(text(bill_no))
                if inv is None:
                    stats["waiting for the sales bill (not in the app yet: AG)"] += 1
                    continue
                if inv.status == DocStatus.CANCELLED:
                    stats["sales bills cancelled in the app (no open item)"] += 1
                    continue
                item = existing.get((INVOICE, inv.pk))
                if item is None:
                    item = OpenItem(company=company, side=R, party_id=inv.party_id, doc_type="SI", doc_number=inv.number[:20],
                                    doc_date=inv.date, due_date=due or inv.date, amount=t_bamt, source_model=INVOICE, source_id=inv.pk)
                    new.append(item)
                    stats["open items made: sales bills"] += 1
                else:
                    self._check(item, t_bamt, f"sales bill {inv.number}")
                    stats["open items kept: sales bills"] += 1
            elif num(mbid):
                bill = self.bills.get(num(mbid))
                if bill is None:
                    item = self._cmc_bill_item(num(mbid), bill_no, bill_date, ac, t_bamt, due, existing)
                    if item is None:
                        continue
                    items[text(npid)] = item
                    cmc_total[item.side] += signed(item.side, t_bamt)
                    continue
                seen_bills.add(bill.pk)
                item = existing.get((BILL, bill.pk))
                if item is None:
                    stats["purchase bill without an open item (skipped)"] += 1
                    continue
                self._check(item, -t_bamt, f"purchase bill MBID {num(mbid)}")
                stats["open items kept: purchase bills"] += 1
            elif num(vmdataid):
                item = self._on_account(num(vmdataid), ac, t_bamt, due)
                if item is None:
                    continue
            else:
                item = self._note_item(bill_no, bill_date, ac, t_bamt, due, existing)
                if item is None:
                    continue
            if due and item.due_date != due and item.pk:
                item.due_date = due
                changed[item.pk] = item
            items[text(npid)] = item
            cmc_total[item.side] += signed(item.side, t_bamt)
        OpenItem.objects.bulk_create(new, batch_size=2000)
        OpenItem.objects.bulk_update(list(changed.values()), ["due_date"], batch_size=2000)
        stats["due dates set from CMC"] = len(changed)

        # Purchase bills of parties CMC does not track bill-wise: no open item, as in CMC.
        loaded = {b.pk for b in self.bills.values()}
        drop = [i for (model, pk), i in existing.items() if model == BILL and pk in loaded
                and pk not in seen_bills and not i.allocations.exists() and not i.adjustments.exists()]
        if drop:
            OpenItem.objects.filter(pk__in=[i.pk for i in drop]).delete()
        stats["open items removed: purchase bills CMC keeps no bill-wise item for"] = len(drop)
        self.cmc_total = cmc_total
        return items

    def _check(self, item, amount, label):
        if item.amount != amount:
            self.stats["open item amount differs from CMC"] += 1
            self.notes.append(f"  {label}: app {item.amount} CMC {amount}")

    def _on_account(self, vmdataid, ac, t_bamt, due):
        where = self.vdata_line.get(vmdataid)
        av = self.account_vouchers.get(self.vm[where[0]]["number"]) if where else None
        line = next((l for l in self.lines.get(av.pk, []) if l.line_no == where[1]), None) if av else None
        party = self.ledgers.party(ac)
        if line is None or party is None or not t_bamt:
            self.stats["on-account rows skipped (voucher line or party missing, or 0)"] += 1
            return None
        side = side_of(ac)
        values = dict(company=self.company, side=side, party=party, doc_type="OA", doc_number=av.number[:20], doc_date=av.date,
                      due_date=due or av.date, amount=signed(side, t_bamt), source_model=ACCOUNT_VOUCHER, source_id=av.pk)
        item = line.on_account_item
        if item is None:
            item = OpenItem.objects.create(**values)
            AccountVoucherLine.objects.filter(pk=line.pk).update(on_account_item=item)
            line.on_account_item = item
            self.stats["open items made: on account"] += 1
        else:
            for k, v in values.items():
                setattr(item, k, v)
            item.save()
            self.stats["open items kept: on account"] += 1
        return item

    def _cmc_bill_item(self, mbid, bill_no, bill_date, ac, t_bamt, due, existing):
        """Open item of a purchase bill booked from CMC's voucher by step 3 (not a bill in the app)."""
        v = self.vm.get(self.mb_vmid.get(mbid))
        gl = self.gl.get((v["number"], Voucher.VoucherType.PURCHASE)) if v else None
        party = self.ledgers.party(ac)
        if gl is None or party is None:
            self.stats["purchase bill not in the app (step 2 / 3)"] += 1
            return None
        if (VOUCHER, gl.pk) in existing:
            self.stats["open items kept: purchase bills booked from CMC's voucher"] += 1
            return existing[(VOUCHER, gl.pk)]
        self.stats["open items made: purchase bills booked from CMC's voucher"] += 1
        return OpenItem.objects.create(company=self.company, side=P, party=party, doc_type="PB", doc_number=text(bill_no)[:20],
                                       doc_date=day(bill_date) or v["date"], due_date=due or v["date"], amount=-t_bamt,
                                       source_model=VOUCHER, source_id=gl.pk)

    def _note_item(self, bill_no, bill_date, ac, t_bamt, due, existing):
        when = day(bill_date)
        vmid = next((self.note_vmid[k] for k in ((sr, num(bill_no), when) for sr in NOTES) if k in self.note_vmid), None)
        party = self.ledgers.party(ac)
        if vmid is None or party is None:
            self.stats["note rows skipped (voucher or party missing)"] += 1
            self.notes.append(f"  NPB bill {bill_no} {bill_date} {ac}: no CMC note voucher found")
            return None
        v = self.vm[vmid]
        gl = self.gl.get((v["number"], NOTES[v["sr"]]))
        side = side_of(ac)
        if gl is not None and (VOUCHER, gl.pk) in existing:
            self.stats["open items kept: notes"] += 1
            return existing[(VOUCHER, gl.pk)]
        item = OpenItem.objects.create(
            company=self.company, side=side, party=party, doc_type="CN" if NOTES[v["sr"]] == Voucher.VoucherType.CREDIT_NOTE else "DN",
            doc_number=v["number"][:20], doc_date=v["date"], due_date=due or v["date"], amount=signed(side, t_bamt),
            source_model=VOUCHER if gl else "", source_id=gl.pk if gl else None)
        self.stats["open items made: notes"] += 1
        return item

    # ------------------------------------------------------------------ knock-offs

    def _knock_offs(self, npdata, items):
        stats = self.stats
        allocations, buckets = [], defaultdict(list)
        npb_waiting = set()
        for row in npdata:
            _id, vmid, npid, p_amt = row[:4]
            stats["CMC knock-offs (NPDATA)"] += 1
            item = items.get(text(npid))
            if item is None:
                stats["knock-offs waiting (bill not in the app)"] += 1
                npb_waiting.add(text(npid))
                continue
            amount = -dec(p_amt) if item.side == R else dec(p_amt)
            self.cmc_total[item.side] -= amount
            v = self.vm.get(text(vmid))
            if v is None:
                stats["knock-offs skipped (voucher not in CMC export)"] += 1
                continue
            av = self.account_vouchers.get(v["number"])
            line = None
            if av is not None:
                ledger_id = self.party_ledger.get(item.party_id)
                line = next((l for l in self.lines.get(av.pk, []) if l.account_id == ledger_id), None)
            if line is not None:
                allocations.append(Allocation(line=line, open_item=item, amount=amount))
                stats["knock-offs as allocations on voucher lines"] += 1
            else:
                buckets[(text(vmid), item.party_id, item.side)].append((item, amount))
                stats["knock-offs as adjustments"] += 1
        Allocation.objects.bulk_create(allocations, batch_size=2000)

        adj_lines = []
        for (vmid, party_id, side), rows in buckets.items():
            v = self.vm[vmid]
            total = sum((a for _, a in rows), ZERO)
            kind = NOTES.get(v["sr"])
            counter = OpenItem.objects.create(
                company=self.company, side=side, party_id=party_id,
                doc_type="CN" if kind == Voucher.VoucherType.CREDIT_NOTE else "DN" if kind else "OA",
                doc_number=v["number"][:20], doc_date=v["date"], due_date=v["date"], amount=-total, settled=-total,
                source_model=KO_SOURCE, source_id=int(vmid))
            adj = Adjustment.objects.create(company=self.company, party_id=party_id, side=side, date=v["date"],
                                            remarks=f"{KO_REMARK}{v['number']}"[:200])
            adj_lines += [AdjustmentLine(adjustment=adj, open_item=i, amount=a) for i, a in rows]
            adj_lines.append(AdjustmentLine(adjustment=adj, open_item=counter, amount=-total))
        AdjustmentLine.objects.bulk_create(adj_lines, batch_size=2000)
        stats["adjustments made"] = len(buckets)

    def _settle(self):
        """OpenItem.settled = allocations on vouchers not cancelled + lines of adjustments not cancelled."""
        totals = defaultdict(lambda: ZERO)
        for pk, amount in (Allocation.objects.filter(open_item__company=self.company)
                           .exclude(line__voucher__status=AccountVoucher.Status.CANCELLED)
                           .values_list("open_item").annotate(s=Sum("amount"))):
            totals[pk] += amount
        for pk, amount in (AdjustmentLine.objects.filter(open_item__company=self.company, adjustment__is_cancelled=False)
                           .values_list("open_item").annotate(s=Sum("amount"))):
            totals[pk] += amount
        changed = []
        for item in OpenItem.objects.filter(company=self.company).only("pk", "settled"):
            want = totals.get(item.pk, ZERO)
            if item.settled != want:
                item.settled = want
                changed.append(item)
        OpenItem.objects.bulk_update(changed, ["settled"], batch_size=2000)
        self.stats["open items whose settled amount changed"] = len(changed)
        out = (OpenItem.objects.filter(company=self.company, is_cancelled=False).values_list("side")
               .annotate(a=Sum("amount"), s=Sum("settled")))
        for side, amount, settled in out:
            self.stats[f"outstanding side {side}: app"] = (amount or ZERO) - (settled or ZERO)
        for side, amount in self.cmc_total.items():
            self.stats[f"outstanding side {side}: CMC (items in the app)"] = amount
