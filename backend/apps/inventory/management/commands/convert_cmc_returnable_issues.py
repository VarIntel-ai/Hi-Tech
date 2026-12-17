"""Turn CMC's returnable issues (series A0, MIMAS / MIDATA) into the app's returnable issue document (STK-01).

Phase 3 (load_cmc_returnable_issues, LOAD-08) loaded the 79 A0 issues as plain posted stock issues A0/25-26/<no.>,
because the app had no returnable issue then. This command replaces each of those with a posted ReturnableIssue of
the same number (series A0 of type "Returnable issue"): supplier, department (D_CODE), vehicle, purpose (REMARK),
expected return date (EX_DATE, set on 2), lines with their store, value (A_VAL), GST rate (R_SED + R_SHE, or R_BED)
and tax worked out per line as CMC does, and the requisition line each was issued against (MIDATA.REQDATAID, to the
indents load_cmc_issue_requisitions made: RQ/25-26/<no.> or RI/25-26/<no.>). The stock issue and its movements go;
the new document takes the goods out of the store into the "sent out" store (OUT), so stock in the store is as
before and the goods show as out with the supplier until link_cmc_returnable_receipts brings the JA receipts against
them. An A0 issue that Phase 3 did not load (items not in the app then) is made new if its items are there now.

The tax the app works out is checked against CMC's SED_AMT / SHE_AMT / BED_AMT and any line that differs is counted
(none on High Tech's 94 lines). An issue whose party is not in the app stays as it is (a stock issue, the party in its
remarks) and is counted: a returnable issue needs the supplier. Requisitions fully issued are closed. Stock is not
checked (the goods went out in CMC). A second run finds the issues by number and changes nothing.

Run load_cmc_departments and load_cmc_issue_requisitions first.

File in --dir (tab separated, first row = header), exported from EM25:

  returnable_issues_full.tsv  MIID CC_NO T_DATE AC_CODE D_CODE V_NO REMARK EX_DATE EDATE ID LINE_NO ITEM_CODE I_QTY A_VAL
                              RATE L_CODE R_SED R_SHE R_BED SED_AMT SHE_AMT BED_AMT REQ_SRC REQ_CC_NO REQ_LINE_NO LINE_REMARK
      WITH rq AS (SELECT d.ID, d.RQID, d.ITEM_CODE, m.CC_NO, ROW_NUMBER() OVER (PARTITION BY d.RQID ORDER BY d.ID) LN
                  FROM REQDATA d JOIN REQMAS m ON m.RQID=d.RQID WHERE m.COMP_CD='EM'),
           ri AS (the same from REQDATARI / REQMASRI)
      SELECT m.MIID, m.CC_NO, CONVERT(char(10),m.T_DATE,23), m.AC_CODE, ISNULL(m.D_CODE,''), ISNULL(m.V_NO,''),
             ISNULL(REPLACE(m.REMARK,CHAR(9),' '),''), ISNULL(CONVERT(char(10),m.EX_DATE,23),''), CONVERT(char(19),m.EDATE,120),
             d.ID, ROW_NUMBER() OVER (PARTITION BY m.MIID ORDER BY d.ID), d.ITEM_CODE, d.I_QTY, d.A_VAL, ISNULL(d.RATE,0),
             ISNULL(d.L_CODE,''), ISNULL(d.R_SED,0), ISNULL(d.R_SHE,0), ISNULL(d.R_BED,0), ISNULL(d.SED_AMT,0),
             ISNULL(d.SHE_AMT,0), ISNULL(d.BED_AMT,0),
             CASE WHEN ri.ID IS NOT NULL THEN 'RI' WHEN rq.ID IS NOT NULL THEN 'RQ' ELSE '' END,
             ISNULL(ri.CC_NO, rq.CC_NO), ISNULL(ri.LN, rq.LN), ISNULL(REPLACE(d.REMARK,CHAR(9),' '),'')
      FROM MIMAS m JOIN MIDATA d ON d.MIID=m.MIID
      LEFT JOIN ri ON ri.ID=d.REQDATAID AND ri.RQID=d.RQID AND ri.ITEM_CODE=d.ITEM_CODE
      LEFT JOIN rq ON rq.ID=d.REQDATAID AND rq.ITEM_CODE=d.ITEM_CODE AND ri.ID IS NULL
      WHERE m.COMP_CD='EM' AND m.SR_CODE='A0' ORDER BY m.MIID, d.ID
      (CMC keeps only RQID / REQDATAID: they point into REQDATARI when that row has the same requisition and item.)

Run with --dry-run first.
"""

from collections import Counter, OrderedDict
from datetime import datetime
from decimal import Decimal

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone

from apps.core.models import DocType, FinancialYear, NumberSeries
from apps.gate.cmc_import import ItemFinder, company_from, day, dec, fy_label, money, moment, qty3, read, text
from apps.masters.models import Department, Location, Party
from apps.purchase.models import IndentLine

from ...models import ReturnableIssue, ReturnableIssueLine, StockDocStatus, StockIssue, StockMovement
from ...returnables import move_out, out_location, recalculate, refresh_indents

H = 26


class Command(BaseCommand):
    help = "Replace the Phase 3 A0 stock issues with returnable issues (STK-01), keeping their numbers."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with returnable_issues_full.tsv")
        parser.add_argument("--company", default="", help="Company code, e.g. HT1")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        company = company_from(opts)
        stats = Counter()
        issues = OrderedDict()
        for f in read(opts["dir"], "returnable_issues_full.tsv"):
            f = f + [""] * (H - len(f))
            head = issues.setdefault(f[0], {
                "cc": text(f[1]), "date": day(f[2]), "party": text(f[3]), "dept": text(f[4]).upper(), "v_no": text(f[5]),
                "remark": text(f[6]), "ex_date": day(f[7]), "edate": moment(f[8]), "lines": []})
            r_sed, r_she, r_bed = dec(f[16]), dec(f[17]), dec(f[18])
            head["lines"].append({
                "line_no": int(dec(f[10])), "item": text(f[11]), "qty": qty3(dec(f[12])), "value": money(dec(f[13])), "rate": dec(f[14]),
                "l_code": text(f[15]), "gst_rate": r_bed if r_bed else r_sed + r_she,
                "cmc_tax": (money(dec(f[19])), money(dec(f[20])), money(dec(f[21]))), "req": (text(f[22]), text(f[23]), text(f[24])),
                "remark": text(f[25]),
            })
        items = ItemFinder(company)
        parties = {p.code: p for p in Party.objects.filter(company=company).select_related("state")}
        locations = {l.code: l for l in Location.objects.filter(company=company)}
        depts = {d.code: d for d in Department.objects.filter(company=company)}

        with transaction.atomic():
            out = out_location(company)
            series, touched = {}, set()
            for miid, head in sorted(issues.items(), key=lambda kv: (kv[1]["date"], int(kv[1]["cc"] or 0))):
                fy = FinancialYear.for_date(company, head["date"])
                number = f"A0/{fy_label(head['date'])}/{head['cc']}"
                if ReturnableIssue.objects.filter(company=company, financial_year=fy, number=number).exists():
                    stats["returnable issues already in the app"] += 1
                    continue
                party = parties.get(head["party"])
                old = StockIssue.objects.filter(company=company, financial_year=fy, number=number).first()
                if party is None:
                    stats[f"issues left as they are: party not in the app ({head['party']})"] += 1
                    continue
                lines = []
                for c in head["lines"]:
                    item = items.get(c["item"])
                    if item is None or c["qty"] <= 0:
                        stats[f"lines left out: item not in the app ({c['item']})"] += 1
                        continue
                    location = locations.get(c["l_code"]) or locations.get("STR")
                    if location is None:
                        raise CommandError(f"No store {c['l_code'] or 'STR'} in {company.code}.")
                    lines.append((c, item, location))
                if not lines:
                    stats["issues left out: no line to load (item not in the app)"] += 1
                    continue
                if old is not None:
                    if old.status != StockDocStatus.POSTED:
                        stats["issues left as they are: the Phase 3 stock issue was changed by hand (not posted)"] += 1
                        continue
                    moved = StockMovement.objects.filter(source_model=old._meta.label, source_id=old.pk)
                    stats["Phase 3 stock movements removed"] += moved.count()
                    moved.delete()
                    old.lines.all().delete()
                    old.delete()
                    stats["Phase 3 stock issues replaced"] += 1
                else:
                    stats["issues not loaded before, made new"] += 1
                if fy.pk not in series:
                    series[fy.pk] = self._series(company, fy, issues)
                dept = depts.get(head["dept"]) if head["dept"] else None
                if head["dept"] and dept is None:
                    stats[f"department not in the app ({head['dept']}): run load_cmc_departments"] += 1
                on = head["date"]
                issue = ReturnableIssue.objects.create(
                    company=company, financial_year=fy, series=series[fy.pk], number=number, date=on, party=party, department=dept,
                    out_location=out, vehicle_no=head["v_no"][:15], expected_return_date=head["ex_date"], purpose=head["remark"][:200],
                    remarks=f"CMC A0-{head['cc']} (MIID {miid})", status=StockDocStatus.POSTED,
                    posted_at=head["edate"] or timezone.make_aware(datetime(on.year, on.month, on.day, 12)),
                )
                typed = {}
                for c, item, location in lines:
                    rate = c["rate"] if c["rate"] else (c["value"] / c["qty"]).quantize(Decimal("0.0001"))
                    ReturnableIssueLine.objects.create(
                        issue=issue, line_no=c["line_no"], item=item, location=location, qty=c["qty"], rate=rate, value=c["value"],
                        indent_line=self._indent_line(company, c["req"], item, stats), remarks=c["remark"][:200])
                    typed[c["line_no"]] = c["gst_rate"]
                recalculate(issue, gst_rates=typed)
                created = list(issue.lines.select_related("item", "location", "indent_line__indent"))
                for line, (c, _, _) in zip(created, lines):
                    if (line.cgst_amount, line.sgst_amount, line.igst_amount) != c["cmc_tax"]:
                        stats["lines whose GST differs from CMC (party state?)"] += 1
                    else:
                        stats["lines with GST as CMC"] += 1
                    stats["parts out with the supplier"] += line.qty
                    if line.indent_line_id:
                        touched.add(line.indent_line.indent)
                move_out(issue, created)
                stats["returnable issues added"] += 1
                stats["lines added"] += len(created)
            refresh_indents(touched)
            stats["requisitions linked"] = len(touched)
            # The Phase 3 "A0" stock issue series is not used any more once all its issues moved.
            NumberSeries.objects.filter(company=company, doc_type=DocType.STOCK_ISSUE, code="A0").exclude(
                pk__in=StockIssue.objects.filter(company=company).values("series")).update(is_active=False)
            if opts["dry_run"]:
                transaction.set_rollback(True)
        for key in sorted(stats):
            self.stdout.write(f"{key}: {stats[key]}")
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")

    @staticmethod
    def _indent_line(company, req, item, stats):
        src, cc, line_no = req
        if not (src and cc and line_no):
            return None
        found = IndentLine.objects.filter(indent__company=company, indent__number__startswith=f"{src}/", indent__number__endswith=f"/{cc}",
                                          line_no=int(line_no), item=item).select_related("indent").first()
        if found is None:
            stats["lines whose requisition is not in the app"] += 1
        return found

    @staticmethod
    def _series(company, fy, issues):
        label = fy_label(fy.start_date)
        series, _ = NumberSeries.objects.get_or_create(
            company=company, financial_year=fy, doc_type=DocType.RETURNABLE_ISSUE, code="A0",
            defaults=dict(name="Returnable issue (CMC A0)", prefix=f"A0/{label}/", padding=0, is_default=False, is_active=True),
        )
        top = max((int(h["cc"]) for h in issues.values() if h["date"] and fy.start_date <= h["date"] <= fy.end_date), default=0)
        if series.next_number <= top:
            series.next_number = top + 1
            series.save(update_fields=["next_number"])
        return series
