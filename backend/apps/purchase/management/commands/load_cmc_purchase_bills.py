"""Step 2 of the CMC account load: the 1,410 purchase / service bills (MBMAS + MBDATA), posted with the app's own rules.

Each CMC bill becomes a PurchaseBill and is posted by purchase.services.post_bill (the Phase 2 rules: a ledger per
line, round off folded into the main ledger, TDS in paise credited to the section's ledger), so its voucher, open item
and GST figures are the app's. The bill keeps CMC's voucher number (S1/25-26/07/1, P3/26-27/0305/2, P4/26-27/05/14:
the app's monthly / daily format) and remarks "CMC MBID <n>;" so a second run skips it.

- Series S1 (service, monthly), P3 (purchase, daily) and P4 (purchase, monthly) per year, made if missing; after the
  load each month's / day's counter is one past CMC's last number.
- Supplier = Party.code = MBMAS.AC_CODE (load_cmc_ledgers first). Line ledger = MBDATA.SAC_CODE, bill ledger =
  PAC_CODE (CMC codes, mapped as in _cmc.Ledgers).
- Service bills (MB_TYPE R): type E (expense) when every line names a ledger, else S. Material bills (MB_TYPE M) stay
  type M with the item's own HSN rate when that rate equals CMC's on every line; otherwise they go in as type S with
  CMC's rate typed on the line (counted in the report; load the HSN rate history first to avoid it).
- GST rate of a line = the standard rate nearest to (CGST x 2 + IGST) / value, as CMC billed it. ITC claimed unless
  CMC took no credit (M_SED / M_BED = 0 with tax on the bill). Non-GST bills (IS_NONGST) carry no GST.
- Quantity and rate are CMC's when qty x rate gives CMC's line value; else value / qty, else 1 x value.
- Lines worth 0 are left out. A supplier's bill date after the voucher date (5 CMC bills) is set to the voucher date.
- Items not in the app (service items ID01A006 ADMIN COST, ID01A015, ...) are made as non-stocked service items.
- A bill whose GST type (IGST vs CGST + SGST) disagrees with the supplier's state in the app is not loaded; it is
  listed so the party can be corrected and the command run again.

Checked: P2 posted all 1,410 this way; 1,406 vouchers equal CMC's ledger by ledger. MBID 504, 751, 875, 1419 differ
(CMC data slips: SGST only, hand-edited header, no ITC despite the flag); the report lists every bill whose total,
TDS or net payable differs from CMC's.

Reads from --dir (tab-separated, header row; C(x) = text with CR/LF/TAB replaced by spaces, D(x) = CONVERT(varchar(10),x,23)):

  series.tsv  SR_CODE YMD SR_NAME
      SELECT SR_CODE, ISNULL(YMD,'Y'), C(SR_NAME) FROM SERIES WHERE COMP_CD='EM'
  mbmas.tsv   MBID SR_CODE CC_NO T_DATE BILL_NO BILL_DATE AC_CODE PAC_CODE MB_TYPE T_BAS T_SED T_BED M_SED M_BED RND_AMT
              O_ADD BADD2 O_LESS BLESS1 T_FRT T_BAMT TDS_BAS TDS_RATE TDS_AMT NET_AMT IS_NONGST TDS_ACC1 VEH_NO RRGR_NO
              RRGR_DT REMARK
      SELECT MBID, SR_CODE, CC_NO, D(T_DATE), C(BILL_NO), D(BILL_DATE), AC_CODE, ISNULL(PAC_CODE,''), ISNULL(MB_TYPE,''),
             ISNULL(T_BAS,0), ISNULL(T_SED,0), ISNULL(T_BED,0), ISNULL(M_SED,0), ISNULL(M_BED,0), ISNULL(RND_AMT,0),
             ISNULL(O_Add,0), ISNULL(BADD2,0), ISNULL(O_Less,0), ISNULL(BLESS1,0), ISNULL(T_FRT,0), ISNULL(T_BAMT,0),
             ISNULL(TDS_BAS,0), ISNULL(TDS_RATE,0), ISNULL(TDS_AMT,0), ISNULL(NET_AMT,0), ISNULL(CAST(IS_NONGST AS int),0),
             ISNULL(TDS_ACC1,''), C(VEH_NO), C(RRGR_NO), D(RRGR_DT), C(REMARK)
      FROM MBMAS WHERE COMP_CD='EM' ORDER BY MBID
  mbdata.tsv  MBID ID ITEM_CODE ITEM_NAME R_QTY RATE B_AMT SED_AMTI BED_AMTI SAC_CODE
      SELECT d.MBID, d.ID, ISNULL(d.ITEM_CODE,''), C(i.ITEM_NAME), ISNULL(d.R_QTY,0), ISNULL(d.RATE,0), ISNULL(d.B_AMT,0),
             ISNULL(d.SED_AMTI,0), ISNULL(d.BED_AMTI,0), ISNULL(d.SAC_CODE,'')
      FROM MBDATA d JOIN MBMAS m ON m.MBID=d.MBID AND m.COMP_CD='EM'
      LEFT JOIN (SELECT ITEM_CODE, MAX(ITEM_NAME) ITEM_NAME FROM NITEM GROUP BY ITEM_CODE) i ON i.ITEM_CODE=d.ITEM_CODE
      ORDER BY d.MBID, d.ID

Run with --dry-run first (everything is posted inside a transaction that is rolled back).
"""

from collections import Counter, defaultdict
from decimal import ROUND_HALF_UP, Decimal

from django.core.exceptions import ValidationError
from django.core.management.base import BaseCommand
from django.db import transaction

from apps.accounts.management.commands._cmc import (
    ZERO, Ledgers, Years, bump_after, cmc_number, cmc_series, company_from, dec, day, num, read, report,
    series_modes, set_next, text,
)
from apps.accounts.models import Voucher
from apps.core.models import DocType
from apps.masters.models import Hsn, HsnRate, Item, Uom
from apps.purchase.models import BillStatus, PurchaseBill, PurchaseBillLine
from apps.purchase.services import post_bill, supply_kind
from apps.sales import tax

RATES = [Decimal(r) for r in ("0", "0.1", "0.25", "1", "1.5", "3", "5", "6", "7.5", "12", "18", "28")]
Q2, Q3, Q4 = Decimal("0.01"), Decimal("0.001"), Decimal("0.0001")
NAMES = {"S1": "Service bills", "P3": "Purchase bills", "P4": "Purchase bills"}


def tag(mbid):
    return f"CMC MBID {mbid};"


def nearest_rate(value, tax_amount):
    if not value:
        return ZERO
    raw = tax_amount / value * 100
    return min(RATES, key=lambda r: abs(r - raw))


def qty_rate(qty, rate, value):
    """(qty, rate) that give CMC's line value under the app's rounding (qty to 3 and rate to 4 decimals, qty x rate
    to paise). CMC keeps 5 decimals of quantity (106.83357 x 228.75 = 24,438.18; 106.834 x 228.75 = 24,438.28), so
    the rate is then worked back from the value."""
    qty = qty.quantize(Q3, ROUND_HALF_UP)
    if qty > 0 and (qty * rate).quantize(Q2, ROUND_HALF_UP) == value:
        return qty, rate
    if qty > 0:
        r = (value / qty).quantize(Q4, ROUND_HALF_UP)
        for cand in (r, r - Q4, r + Q4):
            if (qty * cand).quantize(Q2, ROUND_HALF_UP) == value:
                return qty, cand
    return Decimal(1), value


class Command(BaseCommand):
    help = "Load and post CMC purchase / service bills with CMC numbers (idempotent). Step 2 of the CMC account load."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with series.tsv, mbmas.tsv, mbdata.tsv")
        parser.add_argument("--company", default="", help="Company code (default: the only company)")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        company = company_from(opts)
        folder = opts["dir"]
        stats, notes = Counter(), []
        lines = defaultdict(list)
        for row in read(folder, "mbdata.tsv"):
            lines[text(row[0])].append(row)
        bills = read(folder, "mbmas.tsv")
        with transaction.atomic():
            self._load(company, folder, bills, lines, stats, notes)
            if opts["dry_run"]:
                transaction.set_rollback(True)
        report(self, stats, opts["dry_run"], notes)

    def _item(self, company, code, name, cache, stats):
        code = code or "CMC-SERVICE"
        if code not in cache:
            item = Item.objects.filter(company=company, code=code).first()
            if item is None:
                hsn = Hsn.objects.filter(company=company, code="998898").first()
                if hsn is None:
                    hsn = Hsn.objects.create(company=company, code="998898", description="Other services", is_service=True)
                    HsnRate.objects.get_or_create(hsn=hsn, effective_from="2017-07-01", defaults={"gst_rate": 18})
                uom = Uom.objects.filter(company=company, code="NOS").first() or Uom.objects.filter(company=company).first()
                item = Item.objects.create(company=company, code=code[:30], name=(name or code)[:200], item_type=Item.ItemType.SERVICE,
                                           uom=uom, hsn=hsn, is_stocked=False)
                stats["service items created"] += 1
            cache[code] = item
        return cache[code]

    def _load(self, company, folder, bills, lines_by_bill, stats, notes):
        years = Years(company)
        modes = series_modes(folder)
        ledgers = Ledgers(company)
        done = {r.split(";", 1)[0] + ";" for r in PurchaseBill.objects.filter(company=company, remarks__startswith="CMC MBID ")
                .values_list("remarks", flat=True)}
        items = {}
        used = defaultdict(list)  # series pk -> [(date, number)]
        series_of = {}
        for row in sorted(bills, key=lambda r: (day(r[3]), num(r[2]), num(r[0]))):
            row += [""] * (31 - len(row))
            (mbid, sr, cc_no, t_date, bill_no, bill_date, ac, pac, mb_type, t_bas, t_sed, t_bed, m_sed, m_bed, rnd, o_add,
             badd2, o_less, bless1, t_frt, t_bamt, tds_bas, tds_rate, tds_amt, net, nongst, tds_acc, veh, rrgr, rrgr_dt,
             remark) = row[:31]
            stats["CMC bills"] += 1
            if tag(mbid) in done:
                stats["already loaded"] += 1
                continue
            when, fy = day(t_date), years(day(t_date))
            number = cmc_number(sr, modes.get(sr, "Y"), num(cc_no), when, fy)
            party = ledgers.party(ac)
            if party is None:
                notes.append(f"  MBID {mbid} {number}: supplier {ac} not in the app (run load_cmc_ledgers)")
                stats["not loaded: supplier missing"] += 1
                continue
            non_gst = num(nongst) == 1
            inter = dec(t_bed) != 0
            kind = supply_kind(company, party)
            if not non_gst and (dec(t_sed) or dec(t_bed)) and (kind == tax.NIL or (kind == tax.INTER) != inter):
                notes.append(f"  MBID {mbid} {number}: CMC charged {'IGST' if inter else 'CGST+SGST'} but {ac} "
                             f"({party.state.name}, {party.get_registration_display()}) gives {kind}")
                stats["not loaded: GST type differs from the supplier's state"] += 1
                continue
            if Voucher.objects.filter(company=company, number=number, voucher_type=Voucher.VoucherType.PURCHASE).exists():
                notes.append(f"  MBID {mbid} {number}: CMC's voucher was booked by load_cmc_vouchers; cancel it to post the bill")
                stats["not loaded: booked from CMC's voucher already"] += 1
                continue
            key = (fy.pk, sr)
            if key not in series_of:
                series_of[key] = cmc_series(company, fy, sr, DocType.PURCHASE_BILL, modes.get(sr, "Y"), NAMES.get(sr, "Purchase bills"))
            series = series_of[key]

            rows = [l for l in lines_by_bill.get(mbid, []) if dec(l[6])]
            if not rows:
                notes.append(f"  MBID {mbid} {number}: no lines with a value in CMC")
                stats["not loaded: no lines"] += 1
                continue
            built = []
            for l in rows:
                value = dec(l[6])
                rate = ZERO if non_gst else nearest_rate(value, dec(l[7]) * 2 + dec(l[8]))
                q, r = qty_rate(dec(l[4]), dec(l[5]), value)
                built.append((l, self._item(company, text(l[2]), text(l[3]), items, stats), q, r, rate, ledgers(l[9])))
            material = mb_type == "M"
            if material:
                for _, item, _, _, rate, _ in built:
                    try:
                        hsn_rate = item.hsn.rate_on(when).gst_rate
                    except Exception:  # noqa: BLE001 - no rate on that date
                        hsn_rate = None
                    if non_gst or hsn_rate != rate:
                        material = False
                        stats["material bills typed as service (item HSN rate differs from CMC)"] += 1
                        break
            bill_type = PurchaseBill.BillType.MATERIAL if material else (
                PurchaseBill.BillType.EXPENSE if all(text(l[9]) for l in rows) else PurchaseBill.BillType.SERVICE)
            section = ledgers.section(tds_acc) if dec(tds_amt) else None
            bill = PurchaseBill.objects.create(
                company=company, financial_year=fy, series=series, date=when, party=party, bill_no=(bill_no or "-")[:30],
                bill_date=min(day(bill_date) or when, when), bill_type=bill_type, non_gst=non_gst,
                itc_eligible=not ((dec(t_sed) and not dec(m_sed)) or (dec(t_bed) and not dec(m_bed))),
                purchase_account=ledgers(pac), round_off=dec(rnd), other_add=dec(o_add) + dec(badd2),
                other_less=dec(o_less) + dec(bless1), freight=dec(t_frt), tds_section=section,
                tds_rate=dec(tds_rate) if dec(tds_amt) else 0, tds_basic=dec(tds_bas) if dec(tds_amt) else 0,
                vehicle_no=text(veh)[:15], rrgr_no=text(rrgr)[:30], rrgr_date=day(rrgr_dt),
                remarks=f"{tag(mbid)} {text(remark)}".strip()[:300],
            )
            PurchaseBillLine.objects.bulk_create(
                PurchaseBillLine(bill=bill, line_no=n, item=item, description=item.name[:300], qty=q, rate=r,
                                 typed_gst_rate=None if material else rate, account=account)
                for n, (l, item, q, r, rate, account) in enumerate(built, 1)
            )
            set_next(series, when, num(cc_no))
            try:
                with transaction.atomic():
                    post_bill(bill)
            except ValidationError as e:
                notes.append(f"  MBID {mbid} {number}: not posted: {'; '.join(e.messages)[:200]}")
                stats["not loaded: refused by posting"] += 1
                PurchaseBillLine.objects.filter(bill=bill).delete()
                bill.delete()
                continue
            bill.refresh_from_db()
            if bill.number != number:  # the counter was set to CMC's number, so this only guards against surprises
                PurchaseBill.objects.filter(pk=bill.pk).update(number=number)
                Voucher.objects.filter(pk=bill.voucher_id).update(number=number)
            used[series.pk].append((when, num(cc_no)))
            stats[f"posted ({bill.get_bill_type_display()})"] += 1
            for label, app, cmc in (("total", bill.grand_total, dec(t_bamt)), ("TDS", bill.tds_amount, dec(tds_amt)),
                                    ("net payable", bill.net_payable, dec(net))):
                if app != cmc:
                    stats[f"{label} differs from CMC"] += 1
                    notes.append(f"  MBID {mbid} {number}: {label} app {app} CMC {cmc}")
        for (fy_pk, sr), series in series_of.items():
            bump_after(series, used[series.pk])
        stats["posted bills in the app (CMC)"] = PurchaseBill.objects.filter(
            company=company, remarks__startswith="CMC MBID ", status=BillStatus.POSTED).count()
