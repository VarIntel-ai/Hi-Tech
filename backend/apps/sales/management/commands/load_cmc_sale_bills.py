"""Load High Tech's CMC domestic sale bills (series AG), credit / debit notes (BILLMAS_DC) and typed e-way bill
numbers (BILLMAS.ST38_NO) into the app (LOAD-06).

They go in the way the CJ job work bills were loaded (plan-data/tools/import_cj.py): POSTED documents with CMC's own
numbers, amounts, IRN and stock entries; no accounting vouchers and no open items (CMC's vouchers, receipts and
knock-offs are loaded separately, LOAD-07). Cancelled CMC documents (party CANCEL) go in cancelled, without lines.

- Number: the document number registered on the IRP (DocNo in CMC's signed QR, e.g. B2/25-26/00019,
  H2/26-27/00045, D3/2026-27/00001). A document without a QR takes the pattern of the nearest number of its series
  and year. Series (AG, 01, 02, D2, D3) are added per financial year, not default, numbering on from CMC.
- Amounts: every line's tax is worked out again with the app's own tax code (sales.tax: half a paise to even on
  bills, up on notes; round-off off) on CMC's taxable value B_AMT and rate (R_SED x 2 or R_BED). Where CMC's own
  line differs (CMC rounded the other way on 2 AG bills and 1 note) CMC's amounts are kept and counted. Document
  totals = sum of the lines + CMC's RND_AMT, and are checked against CMC's T_BAS / T_CGST / T_SGST / T_IGST / T_BAMT.
- Rate: CMC's RATE when qty x RATE gives B_AMT, else B_AMT / QNTY to 4 places (the app keeps 4).
- Due date = bill date + the bill's credit days (BILLMAS.CR_DAYS).
- Bills: remarks "Loaded from CMC (BILLID n)" (as CJ), so load_cmc_sales_extras (boxes) and load_cmc_order_links
  (order lines) work on them too. Stock out of store STR for stocked items, as a posted bill does.
- Notes: remarks "Loaded from CMC (BILLMAS_DC n)". DC_NOTE gives credit / debit; D_TYPE S -> wrong bill (WRONG),
  J and L -> rejection (REJ), R -> rate difference (RATE); REASON_FOR '07-Others' -> GST reason 07; DNCN_NO / DNCN_DT
  -> customer's debit note no. / date; REF_BILLDATAID -> the bill line it corrects (and its bill = against invoice,
  when it is the same customer's). J lines name a store (L_CODE): their parts come back into stock there, as
  posting a rejection note does; L and S lines carry no store in CMC, so no stock entry.
- IRN: an EInvoice (generated, recorded) per document with EINV_IRN, as the CJ load. E-way bill: EWB_NO from the
  e-way bill API, else the number typed in ST38_NO (ewb.tsv, spaces removed, 12 digits), filled only when blank -
  ewb.tsv covers the CJ bills already loaded too.
- Items / customers missing from the app are added from items.tsv / parties.tsv (CMC NITEM / ACMAS).

Idempotent: a document already loaded (same remarks) is left as it is; an e-way number already set is kept.

Reads tab-separated files from --dir (a header row is optional), exported from High Tech's CMC database (EM25):

  bills.tsv
    SELECT m.BILLID, m.CC_NO, CONVERT(varchar(10),m.T_DATE,23), m.AC_CODE, m.T_BAS, ISNULL(m.T_CGST,0),
           ISNULL(m.T_SGST,0), ISNULL(m.T_IGST,0), ISNULL(m.RND_AMT,0), m.T_BAMT, ISNULL(m.FREIGHT,0),
           ISNULL(m.CR_DAYS,0), REPLACE(ISNULL(m.VEH_NO,''),' ',''), ISNULL(m.TRANSPORT,''),
           ISNULL(CONVERT(varchar(19),m.EDATE,120),''), ISNULL(m.EINV_IRN,''), ISNULL(m.EINV_ACKNO,''),
           ISNULL(CONVERT(varchar(19),m.EINV_ACKDT,120),''), ISNULL(m.EWB_NO,''),
           ISNULL(CONVERT(varchar(19),m.EWB_DT,120),''), ISNULL(CONVERT(varchar(19),m.EWB_VALIDTILL,120),''),
           ISNULL(m.EINV_QRCODEDATA,'')
    FROM BILLMAS m WHERE m.SR_CODE = 'AG'
  bill_lines.tsv
    SELECT d.ID, d.BILLID, ROW_NUMBER() OVER (PARTITION BY d.BILLID ORDER BY ISNULL(d.SNO,0), d.ID), d.ITEM_CODE,
           d.QNTY, d.RATE, d.B_AMT, ISNULL(d.R_SED,0), ISNULL(d.R_BED,0), ISNULL(d.SED_AMT,0), ISNULL(d.SHE_AMT,0),
           ISNULL(d.BED_AMT,0), ISNULL(d.SH_NO,''), ISNULL(d.HSN_CODE,'')
    FROM BILLDATA d JOIN BILLMAS m ON m.BILLID = d.BILLID WHERE m.SR_CODE = 'AG'
  notes.tsv
    SELECT m.BILLID, m.SR_CODE, m.CC_NO, CONVERT(varchar(10),m.T_DATE,23), m.AC_CODE, m.DC_NOTE, ISNULL(m.D_TYPE,''),
           ISNULL(m.REASON_FOR,''), ISNULL(m.DNCN_NO,''), ISNULL(CONVERT(varchar(10),m.DNCN_DT,23),''), m.T_BAS,
           ISNULL(m.T_CGST,0), ISNULL(m.T_SGST,0), ISNULL(m.T_IGST,0), ISNULL(m.RND_AMT,0), m.T_BAMT,
           ISNULL(m.CR_DAYS,0), ISNULL(CONVERT(varchar(19),m.EDATE,120),''), ISNULL(m.EINV_IRN,''),
           ISNULL(m.EINV_ACKNO,''), ISNULL(CONVERT(varchar(19),m.EINV_ACKDT,120),''), ISNULL(m.EINV_QRCODEDATA,'')
    FROM BILLMAS_DC m
  note_lines.tsv
    SELECT d.ID, d.BILLID, ROW_NUMBER() OVER (PARTITION BY d.BILLID ORDER BY ISNULL(d.SNO,0), d.ID), d.ITEM_CODE,
           d.QNTY, d.RATE, d.B_AMT, ISNULL(d.R_SED,0), ISNULL(d.R_BED,0), ISNULL(d.SED_AMT,0), ISNULL(d.SHE_AMT,0),
           ISNULL(d.BED_AMT,0), ISNULL(d.SH_NO,''), ISNULL(d.HSN_CODE,''), ISNULL(b.BILLID,0), ISNULL(b.LN,0),
           ISNULL(d.L_CODE,'')
    FROM BILLDATA_DC d LEFT JOIN (SELECT ID, BILLID, ROW_NUMBER() OVER (PARTITION BY BILLID
         ORDER BY ISNULL(SNO,0), ID) LN FROM BILLDATA) b ON b.ID = d.REF_BILLDATAID
  ewb.tsv
    SELECT BILLID, REPLACE(ST38_NO, CHAR(9), ' ') FROM BILLMAS WHERE ISNULL(ST38_NO,'') <> ''
    (CMC has some typed with a leading tab; a tab left in still works, the loader joins the cells back)
  items.tsv (optional)
    SELECT ITEM_CODE, MAX(ITEM_NAME), MAX(ISNULL(UNIT,'NOS')) FROM NITEM WHERE ITEM_CODE IN
      (SELECT d.ITEM_CODE FROM BILLDATA d JOIN BILLMAS m ON m.BILLID = d.BILLID WHERE m.SR_CODE = 'AG'
       UNION SELECT ITEM_CODE FROM BILLDATA_DC) GROUP BY ITEM_CODE
  parties.tsv (optional)
    SELECT AC_CODE, AC_NAME, ISNULL(GST_TIN_NO,''), ISNULL(PAN_NO,''),
           REPLACE(REPLACE(REPLACE(ISNULL(PARTY_ADD1,''),CHAR(13),' '),CHAR(10),' '),CHAR(9),' '), ISNULL(CITY,''),
           ISNULL(PIN_CODE,''), ISNULL(CR_DAYS,0)
    FROM ACMAS WHERE COMP_CD = 'EM' AND AC_CODE IN (SELECT AC_CODE FROM BILLMAS WHERE SR_CODE = 'AG'
                                                   UNION SELECT AC_CODE FROM BILLMAS_DC)

  python manage.py load_cmc_sale_bills --dir <folder> --company HT1 --dry-run
"""

import re
from collections import Counter, defaultdict
from datetime import datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal

from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone

from apps.core.models import DocType, FinancialYear, NumberSeries, State
from apps.gst.models import EInvoice
from apps.inventory.models import StockMovement
from apps.masters.models import Hsn, HsnRate, Item, Location, Party, Uom
from apps.sales import tax
from apps.sales.models import DocStatus, SalesInvoice, SalesInvoiceLine, SalesNote, SalesNoteLine
from apps.sales.services import default_invoice_type, fill_buyer, fill_seller

from ._cmc import ZERO, company_from, dec, day, doc_no, fy_short, gst_rate, loaded_bills, moment, read, text

Q4 = Decimal("0.0001")
NOTE_REMARK = re.compile(r"^Loaded from CMC \(BILLMAS_DC (\d+)\)")
REASONS = {"S": SalesNote.Reason.WRONG, "J": SalesNote.Reason.REJECTION, "L": SalesNote.Reason.REJECTION,
           "R": SalesNote.Reason.RATE}
SERIES_NAMES = {"AG": "Domestic sale (CMC AG)", "01": "Credit note (CMC 01)", "02": "Credit note Bawal (CMC 02)",
                "D2": "Debit note (CMC D2)", "D3": "Debit note (CMC D3)"}


def line_rate(qty, rate, amount):
    """CMC's RATE when qty x RATE gives the amount, else amount / qty to the app's 4 places (CMC keeps corrupt rates:
    negative, or 0 with a typed amount)."""
    rate4 = rate.quantize(Q4, rounding=ROUND_HALF_UP)
    if rate4 >= 0 and tax.q2(qty * rate4) == amount:
        return rate4, False
    if not qty:
        return ZERO, True
    return (amount / qty).quantize(Q4, rounding=ROUND_HALF_UP), True


def line_amounts(f, rounding):
    """(rate, gst_rate, taxable, cgst, sgst, igst, cmc_kept, rate_changed) for a CMC line row
    [ID, BILLID, LINE_NO, ITEM_CODE, QNTY, RATE, B_AMT, R_SED, R_BED, SED_AMT, SHE_AMT, BED_AMT, ...]."""
    qty, amount = dec(f[4]), dec(f[6])
    rate, rate_changed = line_rate(qty, dec(f[5]), amount)
    g = gst_rate(f[7], f[8])
    kind = tax.INTER if dec(f[8]) or dec(f[11]) else tax.INTRA
    # The app's own arithmetic on CMC's taxable value (qty 1 x amount keeps a value the 4-place rate can't give).
    out = tax.compute_line(tax.LineIn(Decimal(1), amount, g), kind, rounding)
    cmc = (amount, dec(f[9]), dec(f[10]), dec(f[11]))
    mine = (out.taxable_value, out.cgst_amount, out.sgst_amount, out.igst_amount)
    kept = mine != cmc
    taxable, cg, sg, ig = cmc if kept else mine
    return rate, g, taxable, cg, sg, ig, kept, rate_changed


class Command(BaseCommand):
    help = "Load CMC domestic sale bills (AG), credit/debit notes and typed e-way bill numbers (idempotent)."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True)
        parser.add_argument("--company", default="", help="Company code (default: the only company)")
        parser.add_argument("--store", default="STR", help="Store the bills issue from (default STR, as the CJ load)")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        folder = opts["dir"]
        self.company = company = company_from(opts)
        self.stats = Counter()
        self.money = Counter()
        self.store = Location.objects.get(company=company, code=opts["store"])
        self.locations = {l.code: l for l in Location.objects.filter(company=company)}
        with transaction.atomic():
            self._masters(folder)
            self.series, self.series_made = {}, set()
            self._bills(folder)
            self._notes(folder)
            self._eway(folder)
            if opts["dry_run"]:
                transaction.set_rollback(True)
        for key in sorted(self.stats):
            self.stdout.write(f"{key}: {self.stats[key]}")
        for key in sorted(self.money):
            self.stdout.write(f"{key}: {self.money[key]:.2f}")
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")

    # ------------------------------------------------------------------ masters

    def _masters(self, folder):
        c = self.company
        self.parties = {p.code: p for p in Party.objects.filter(company=c).select_related("state")}
        self.items = {i.code: i for i in Item.objects.filter(company=c).select_related("hsn")}
        states = {s.code: s for s in State.objects.all()}
        for code, name, gstin, pan, address, city, pin, cr_days, *_ in read(folder, "parties.tsv", required=False, header="AC_CODE"):
            if code in self.parties:
                continue
            gstin = text(gstin).upper()
            state = states.get(gstin[:2]) or c.state
            self.parties[code] = Party.objects.create(
                company=c, code=code, name=text(name)[:200], party_type=Party.PartyType.CUSTOMER,
                registration=Party.Registration.REGULAR if gstin else Party.Registration.UNREGISTERED, gstin=gstin,
                pan=(text(pan) or gstin[2:12])[:10], address1=text(address)[:100] or text(city)[:100] or ".",
                city=text(city)[:60] or ".", pincode=text(pin)[:6] if text(pin).isdigit() else "", state=state,
                credit_days=int(dec(cr_days)), approval_status=Party.Approval.APPROVED,
            )
            self.stats["customers added"] += 1
        self.new_items = {r[0]: r for r in read(folder, "items.tsv", required=False, header="ITEM_CODE")}

    def _item(self, code, hsn_code, rate):
        """The app item for a CMC code; one missing from the app is added from items.tsv (not stocked)."""
        if code in self.items:
            return self.items[code]
        row = self.new_items.get(code)
        if row is None:
            return None
        c = self.company
        hsn_code = text(hsn_code) or "998898"
        hsn = Hsn.objects.filter(company=c, code=hsn_code).first()
        if hsn is None:
            hsn = Hsn.objects.create(company=c, code=hsn_code, description=f"HSN {hsn_code} (from CMC)")
            HsnRate.objects.create(hsn=hsn, effective_from=datetime(2017, 7, 1).date(), gst_rate=rate)
            self.stats["HSN codes added"] += 1
        unit = (text(row[2]) if len(row) > 2 else "") or "NOS"
        uom = Uom.objects.filter(company=c, code=unit).first() or Uom.objects.get(company=c, code="NOS")
        self.items[code] = Item.objects.create(
            company=c, code=code, name=(text(row[1]) if len(row) > 1 else "") or code, uom=uom, hsn=hsn,
            item_type=Item.ItemType.FINISHED, is_stocked=False,
        )
        self.stats["items added"] += 1
        return self.items[code]

    # ------------------------------------------------------------------ numbers and series

    def _numbers(self, heads, sr_of, cc_of, date_of, qr_of):
        """{CMC id: document number}: the IRP's DocNo, else the nearest numbered document's pattern."""
        known = defaultdict(list)
        numbers = {}
        for h in heads:
            no = doc_no(qr_of(h))
            if no and len(no) <= 16:
                numbers[h[0]] = no
                m = re.match(r"^(.*?)(\d+)$", no)
                if m:
                    known[(sr_of(h), fy_short(date_of(h)))].append((int(cc_of(h)), m.group(1), len(m.group(2))))
        for h in heads:
            if h[0] in numbers:
                continue
            sr, fy, cc = sr_of(h), fy_short(date_of(h)), int(cc_of(h))
            near = sorted(known.get((sr, fy), []), key=lambda k: abs(k[0] - cc))
            # No numbered neighbour (D2 was never e-invoiced): CMC's series pattern, e.g. D2/2026-27/00001 as D3.
            y = date_of(h).year if date_of(h).month >= 4 else date_of(h).year - 1
            prefix, width = (near[0][1], near[0][2]) if near else (f"{sr}/{y}-{(y + 1) % 100:02d}/", 5)
            numbers[h[0]] = f"{prefix}{cc:0{width}d}"[:16]
            self.stats["numbers made from the series pattern (no QR)"] += 1
        return numbers

    def _series(self, sr_code, doc_type, on, number, cc):
        fy = FinancialYear.for_date(self.company, on)
        key = (sr_code, doc_type, fy.pk)
        s = self.series.get(key)
        if s is None:
            m = re.match(r"^(.*?)(\d+)$", number)
            s, made = NumberSeries.objects.get_or_create(
                company=self.company, financial_year=fy, doc_type=doc_type, code=sr_code,
                defaults=dict(name=SERIES_NAMES.get(sr_code, f"CMC {sr_code}"), prefix=(m.group(1) if m else "")[:12],
                              padding=len(m.group(2)) if m else 0, gstin=self.company.gstin, is_default=False, is_active=True),
            )
            self.stats["series added"] += made
            self.series[key] = s
            if made:
                self.series_made.add(s.pk)
        if cc + 1 > s.next_number:
            s.next_number = cc + 1
            fields = ["next_number"]
            m = re.match(r"^(.*?)(\d+)$", number)
            if s.pk in self.series_made and m:
                # A series this load added numbers on like its latest document (02 went H1/24-25/ -> H1/25-26/).
                s.prefix, s.padding = m.group(1)[:12], len(m.group(2))
                fields += ["prefix", "padding"]
            s.save(update_fields=fields)
        return fy, s

    # ------------------------------------------------------------------ bills

    def _bills(self, folder):
        c = self.company
        heads = read(folder, "bills.tsv")
        lines = defaultdict(list)
        for f in read(folder, "bill_lines.tsv"):
            lines[f[1]].append(f)
        done = set(loaded_bills(c))
        numbers = self._numbers(heads, lambda h: "AG", lambda h: h[1], lambda h: day(h[2]), lambda h: h[21])
        source = SalesInvoice._meta.label
        for h in heads:
            billid = h[0]
            self.stats["bills in CMC"] += 1
            if billid in done:
                self.stats["bills already loaded"] += 1
                continue
            on, cc, code = day(h[2]), int(dec(h[1])), text(h[3])
            party = self.parties.get(code)
            if party is None:
                self.stats["bills skipped: customer not in the app"] += 1
                continue
            cancelled = code == "CANCEL"
            number = numbers[billid]
            fy, series = self._series("AG", DocType.SALES_INVOICE, on, number, cc)
            if SalesInvoice.objects.filter(company=c, financial_year=fy, number=number).exists():
                self.stats["bills skipped: number already used"] += 1
                continue
            at = moment(h[14]) or timezone.make_aware(datetime(on.year, on.month, on.day, 12))
            inv = SalesInvoice(
                company=c, financial_year=fy, series=series, number=number, date=on, party=party, location=self.store,
                status=DocStatus.CANCELLED if cancelled else DocStatus.POSTED, invoice_type=default_invoice_type(party),
                job_work=False, freight_amount=dec(h[10]), vehicle_no=text(h[12])[:15], transporter_name=text(h[13])[:100],
                remarks=f"Loaded from CMC (BILLID {billid})", posted_at=at, removal_at=at,
                cancelled_at=at if cancelled else None, cancel_reason="Cancelled in CMC" if cancelled else "",
                due_date=on + timedelta(days=int(dec(h[11]))),
            )
            fill_seller(inv)
            fill_buyer(inv)
            rows = sorted(lines.get(billid, []), key=lambda f: int(f[2]))
            built = [] if cancelled else self._lines(rows, tax.BILL_TAX_ROUNDING, "bill")
            if built is None:
                self.stats["bills skipped: item not in the app"] += 1
                continue
            self._totals(inv, built, dec(h[8]))
            inv.save()
            self._check(inv, h[4:10], "bill")
            for n, (f, item, values) in enumerate(built, 1):
                line = SalesInvoiceLine.objects.create(invoice=inv, line_no=n, item=item, **values)
                if item.is_stocked and line.qty > 0:
                    StockMovement.objects.create(
                        company=c, item=item, location=self.store, date=on, qty_out=line.qty, rate=line.rate,
                        reference=f"Invoice {number}", source_model=source, source_id=inv.pk,
                        owner_id=inv.party_id if inv.job_work else None,
                    )
                    self.stats["bill stock entries"] += 1
            if not cancelled and text(h[15]):
                EInvoice.objects.create(
                    company=c, invoice=inv, status=EInvoice.Status.GENERATED, irn=text(h[15]), ack_no=text(h[16])[:20],
                    ack_date=moment(h[17]), signed_qr=text(h[21]), ewb_no=re.sub(r"\D", "", text(h[18]))[:12],
                    ewb_date=moment(h[19]), ewb_valid_until=moment(h[20]), ewb_vehicle_no=text(h[12])[:20],
                    recorded=True, attempts=0,
                )
                self.stats["bill IRNs"] += 1
            self.stats["bills loaded (cancelled)" if cancelled else "bills loaded"] += 1
            self.money["bills loaded: total"] += inv.grand_total

    def _lines(self, rows, rounding, kind):
        built = []
        for f in rows:
            g = gst_rate(f[7], f[8])
            item = self._item(text(f[3]), text(f[12]) or text(f[13]), g)
            if item is None:
                self.stats[f"{kind} lines: item not in the app ({text(f[3])})"] += 1
                return None
            rate, g, taxable, cg, sg, ig, kept, rate_changed = line_amounts(f, rounding)
            self.stats[f"{kind} lines"] += 1
            self.stats[f"{kind} lines: CMC's tax kept (CMC rounded half a paise the other way)"] += kept
            self.stats[f"{kind} lines: rate = amount / qty (CMC rate unusable)"] += rate_changed
            built.append((f, item, dict(
                description=item.name[:300], hsn_code=(text(f[12]) or text(f[13]) or item.hsn.code)[:8],
                uqc=item.uom.gst_uqc if item.uom_id else "NOS", qty=dec(f[4]), rate=rate, taxable_value=taxable,
                gst_rate=g, cgst_amount=cg, sgst_amount=sg, igst_amount=ig, line_total=taxable + cg + sg + ig,
            )))
        return built

    def _totals(self, doc, built, round_off):
        doc.taxable_value = sum((v["taxable_value"] for _, _, v in built), ZERO)
        doc.cgst_amount = sum((v["cgst_amount"] for _, _, v in built), ZERO)
        doc.sgst_amount = sum((v["sgst_amount"] for _, _, v in built), ZERO)
        doc.igst_amount = sum((v["igst_amount"] for _, _, v in built), ZERO)
        doc.round_off = round_off
        doc.grand_total = doc.taxable_value + doc.cgst_amount + doc.sgst_amount + doc.igst_amount + round_off

    def _check(self, doc, cmc, kind):
        bas, cg, sg, ig, rnd, total = (dec(x) for x in cmc)
        mine = (doc.taxable_value, doc.cgst_amount, doc.sgst_amount, doc.igst_amount, doc.grand_total)
        if doc.status == DocStatus.CANCELLED or mine == (bas, cg, sg, ig, total):
            self.stats[f"{kind}s equal to CMC to the paise"] += 1
        else:
            self.stats[f"{kind}s NOT equal to CMC (header differs from its lines)"] += 1
            self.stdout.write(f"  {kind} {doc.number}: CMC header {bas} {cg} {sg} {ig} {total}, lines give {' '.join(map(str, mine))}")

    # ------------------------------------------------------------------ notes

    def _notes(self, folder):
        c = self.company
        heads = read(folder, "notes.tsv")
        lines = defaultdict(list)
        for f in read(folder, "note_lines.tsv"):
            lines[f[1]].append(f)
        done = set()
        for remarks in SalesNote.objects.filter(company=c, remarks__startswith="Loaded from CMC (BILLMAS_DC ").values_list("remarks", flat=True):
            m = NOTE_REMARK.match(remarks)
            if m:
                done.add(m.group(1))
        bills = loaded_bills(c)
        bill_lines = {}
        for pk, invoice_id, line_no in SalesInvoiceLine.objects.filter(invoice_id__in=bills.values()).values_list("pk", "invoice_id", "line_no"):
            bill_lines[(invoice_id, line_no)] = pk
        invoices = SalesInvoice.objects.in_bulk(list(bills.values()))
        numbers = self._numbers(heads, lambda h: h[1], lambda h: h[2], lambda h: day(h[3]), lambda h: h[21])
        source = SalesNote._meta.label
        for h in heads:
            billid = h[0]
            self.stats["notes in CMC"] += 1
            if billid in done:
                self.stats["notes already loaded"] += 1
                continue
            sr, cc, on, code = text(h[1]), int(dec(h[2])), day(h[3]), text(h[4])
            party = self.parties.get(code)
            if party is None:
                self.stats["notes skipped: party not in the app"] += 1
                continue
            cancelled = code == "CANCEL"
            credit = "DEBIT" not in text(h[5]).upper()
            number = numbers[billid]
            doc_type = DocType.CREDIT_NOTE if credit else DocType.DEBIT_NOTE
            fy, series = self._series(sr, doc_type, on, number, cc)
            if SalesNote.objects.filter(company=c, financial_year=fy, number=number).exists():
                self.stats["notes skipped: number already used"] += 1
                continue
            rows = sorted(lines.get(billid, []), key=lambda f: int(f[2]))
            reason = REASONS.get(text(h[6]), SalesNote.Reason.OTHER)
            gst_reason = text(h[7])[:2] if text(h[7])[:2] in SalesNote.GstReason.values else ""
            # The bill it corrects: the one its lines point at, when it is this customer's.
            refs = Counter(bills.get(text(f[14])) for f in rows if text(f[14]) not in ("", "0"))
            refs.pop(None, None)
            inv = invoices.get(refs.most_common(1)[0][0]) if refs else None
            if inv is not None and inv.party_id != party.pk:
                self.stats["notes: bill pointed at is another customer's (not linked)"] += 1
                inv = None
            self.stats["notes: lines point at more than one bill"] += len(refs) > 1
            store = None
            if reason == SalesNote.Reason.REJECTION:
                store = next((self.locations.get(text(f[16])) for f in rows if self.locations.get(text(f[16]))), None)
            at = moment(h[17]) or timezone.make_aware(datetime(on.year, on.month, on.day, 12))
            note = SalesNote(
                company=c, financial_year=fy, series=series, number=number, date=on, party=party,
                status=DocStatus.CANCELLED if cancelled else DocStatus.POSTED, invoice_type=default_invoice_type(party),
                note_type=SalesNote.NoteType.CREDIT if credit else SalesNote.NoteType.DEBIT, against_invoice=inv,
                reason=reason, gst_reason=gst_reason, customer_ref_no=text(h[8])[:30], customer_ref_date=day(h[9]),
                location=store, remarks=f"Loaded from CMC (BILLMAS_DC {billid})", posted_at=at,
                cancelled_at=at if cancelled else None, cancel_reason="Cancelled in CMC" if cancelled else "",
            )
            if inv is not None:
                note.invoice_type, note.place_of_supply = inv.invoice_type, inv.place_of_supply
            fill_seller(note)
            fill_buyer(note)
            built = [] if cancelled else self._lines(rows, tax.NOTE_TAX_ROUNDING, "note")
            if built is None:
                self.stats["notes skipped: item not in the app"] += 1
                continue
            self._totals(note, built, dec(h[14]))
            if not cancelled and not note.gst_reason:
                note.gst_reason = note.get_gst_reason()
            note.save()
            self._check(note, h[10:16], "note")
            for n, (f, item, values) in enumerate(built, 1):
                against = None
                if inv is not None and bills.get(text(f[14])) == inv.pk:
                    against = bill_lines.get((inv.pk, int(dec(f[15]))))
                line = SalesNoteLine.objects.create(note=note, line_no=n, item=item, against_line_id=against, **values)
                self.stats["note lines linked to their bill line"] += against is not None
                here = self.locations.get(text(f[16]))
                if credit and reason == SalesNote.Reason.REJECTION and here and item.is_stocked and line.qty > 0:
                    StockMovement.objects.create(
                        company=c, item=item, location=here, date=on, qty_in=line.qty, rate=line.rate,
                        reference=f"Credit note {number}", source_model=source, source_id=note.pk,
                        owner_id=inv.party_id if inv is not None and inv.job_work else None,
                    )
                    self.stats["note stock entries (rejected parts back in store)"] += 1
            if not cancelled and text(h[18]):
                EInvoice.objects.create(
                    company=c, note=note, status=EInvoice.Status.GENERATED, irn=text(h[18]), ack_no=text(h[19])[:20],
                    ack_date=moment(h[20]), signed_qr=text(h[21]), recorded=True, attempts=0,
                )
                self.stats["note IRNs"] += 1
            kind = "credit" if credit else "debit"
            self.stats[f"{kind} notes loaded (cancelled)" if cancelled else f"{kind} notes loaded"] += 1
            self.money[f"{kind} notes loaded: total"] += note.grand_total

    # ------------------------------------------------------------------ typed e-way bill numbers

    def _eway(self, folder):
        bills = loaded_bills(self.company)
        einvoices = {e.invoice_id: e for e in EInvoice.objects.filter(invoice_id__in=bills.values())}
        for billid, *typed in read(folder, "ewb.tsv"):
            typed = " ".join(typed)
            self.stats["typed e-way numbers in CMC"] += 1
            number = re.sub(r"\D", "", typed)
            if not typed.strip():
                self.stats["typed e-way numbers skipped: only spaces typed"] += 1
                continue
            if len(number) != 12:
                self.stats["typed e-way numbers skipped: not 12 digits"] += 1
                continue
            inv_id = bills.get(billid)
            if inv_id is None:
                self.stats["typed e-way numbers skipped: bill not loaded"] += 1
                continue
            einv = einvoices.get(inv_id)
            if einv is None:
                self.stats["typed e-way numbers skipped: bill has no e-invoice"] += 1
                continue
            if einv.ewb_no:
                self.stats["typed e-way numbers already set"] += 1
                continue
            einv.ewb_no = number
            einv.save(update_fields=["ewb_no", "updated_at"])
            self.stats["typed e-way numbers set"] += 1
