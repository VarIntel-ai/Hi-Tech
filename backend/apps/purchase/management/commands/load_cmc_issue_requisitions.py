"""Load CMC's issue requisitions (REQMAS / REQDATA and REQMASRI / REQDATARI, series RQ) as issue indents (GAT-05).

In CMC the store raises a requisition before a returnable issue (A0): 77 REQMAS requisitions (Apr-Jun 2025, 91
lines, 67 "for sandblasting", all department ST01) for customer parts sent to Dakshika, and 3 REQMASRI ones
(Jul-Aug 2025, machine parts MAIN0013 / MAIN0014 "for repairing", with a rate per unit). Both CMC tables number
from 1 in series RQ, so the app keeps them apart: REQMAS as RQ/25-26/<no.> and REQMASRI as RI/25-26/<no.>, each an
Indent with purpose ISSUE, department from D_CODE, store from L_CODE (else STR), line rate from REQDATARI.RATE.

They load approved (CMC issued against all of them; it set A_YN on only 4); convert_cmc_returnable_issues then
links the issue lines to them and closes the ones fully issued. Lines whose item is not in the app are left out and
counted; a requisition with no line left is skipped. Run load_cmc_departments first. A second run changes nothing.

File in --dir (tab separated, first row = header), exported from EM25:

  requisitions.tsv  SRC RQID CC_NO T_DATE D_CODE L_CODE REMARK A_YN EDATE ID LINE_NO ITEM_CODE I_QTY RATE LINE_REMARK
      SELECT 'RQ', m.RQID, m.CC_NO, CONVERT(char(10),m.T_DATE,23), ISNULL(m.D_CODE,''), ISNULL(m.L_CODE,''),
             ISNULL(REPLACE(m.REMARK,CHAR(9),' '),''), ISNULL(CAST(m.A_YN AS int),0), CONVERT(char(19),m.EDATE,120), d.ID,
             ROW_NUMBER() OVER (PARTITION BY d.RQID ORDER BY d.ID), d.ITEM_CODE, d.I_QTY, 0, ISNULL(REPLACE(d.REMARK,CHAR(9),' '),'')
      FROM REQMAS m JOIN REQDATA d ON d.RQID=m.RQID WHERE m.COMP_CD='EM'
      UNION ALL
      SELECT 'RI', ... the same from REQMASRI m JOIN REQDATARI d ..., with ISNULL(d.RATE,0) for the rate
      ORDER BY 1, 2, 10

Run with --dry-run first.
"""

from collections import Counter, OrderedDict

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from apps.core.models import DocType, FinancialYear, NumberSeries
from apps.gate.cmc_import import ItemFinder, company_from, day, dec, fy_label, moment, qty3, read, text
from apps.masters.models import Department, Location

from ...models import Indent, IndentLine

NAMES = {"RQ": "Issue requisition (CMC RQ)", "RI": "Repair issue requisition (CMC REQMASRI)"}


class Command(BaseCommand):
    help = "Load CMC issue requisitions (REQMAS / REQMASRI) as approved issue indents."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with requisitions.tsv")
        parser.add_argument("--company", default="", help="Company code, e.g. HT1")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        company = company_from(opts)
        stats = Counter()
        heads = OrderedDict()
        for f in read(opts["dir"], "requisitions.tsv"):
            f = f + [""] * (15 - len(f))
            head = heads.setdefault((text(f[0]), f[1]), {
                "src": text(f[0]), "cc": text(f[2]), "date": day(f[3]), "dept": text(f[4]).upper(), "l_code": text(f[5]),
                "remark": text(f[6]), "edate": moment(f[8]), "lines": []})
            head["lines"].append({"line_no": int(dec(f[10])), "item": text(f[11]), "qty": qty3(dec(f[12])), "rate": dec(f[13]),
                                  "remark": text(f[14])})
        items = ItemFinder(company)
        locations = {l.code: l for l in Location.objects.filter(company=company)}
        with transaction.atomic():
            depts = {d.code: d for d in Department.objects.filter(company=company)}
            series = {}
            for (src, _), head in sorted(heads.items(), key=lambda kv: (kv[1]["src"], kv[1]["date"], int(kv[1]["cc"] or 0))):
                fy = FinancialYear.for_date(company, head["date"])
                number = f"{src}/{fy_label(head['date'])}/{head['cc']}"
                if Indent.objects.filter(company=company, financial_year=fy, number=number).exists():
                    stats["requisitions already in the app"] += 1
                    continue
                lines = []
                for c in head["lines"]:
                    item = items.get(c["item"])
                    if item is None or c["qty"] <= 0:
                        stats[f"lines left out: item not in the app ({c['item']})"] += 1
                        continue
                    lines.append((c, item))
                if not lines:
                    stats["requisitions left out: no line to load"] += 1
                    continue
                dept = depts.get(head["dept"] or "ST01")
                if dept is None:
                    dept = depts[head["dept"]] = Department.objects.create(company=company, code=head["dept"][:10], name=head["dept"])
                    stats[f"departments added ({head['dept']}, run load_cmc_departments for its name)"] += 1
                location = locations.get(head["l_code"]) or locations.get("STR")
                if location is None:
                    raise CommandError(f"No store {head['l_code'] or 'STR'} in {company.code}.")
                key = (src, fy.pk)
                if key not in series:
                    series[key] = self._series(company, fy, src, heads)
                indent = Indent.objects.create(
                    company=company, financial_year=fy, series=series[key], number=number, date=head["date"],
                    purpose=Indent.Purpose.ISSUE, department=dept, location=location,
                    remarks=(f"CMC {src}-{head['cc']}" + (f": {head['remark']}" if head["remark"] else ""))[:300],
                    status=Indent.Status.APPROVED, approved_at=head["edate"],
                )
                for n, (c, item) in enumerate(lines, 1):
                    IndentLine.objects.create(indent=indent, line_no=c["line_no"], item=item, qty=c["qty"], rate=c["rate"],
                                              purpose=c["remark"][:200])
                    stats["lines added"] += 1
                stats[f"requisitions added ({src})"] += 1
            if opts["dry_run"]:
                transaction.set_rollback(True)
        for key in sorted(stats):
            self.stdout.write(f"{key}: {stats[key]}")
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")

    @staticmethod
    def _series(company, fy, src, heads):
        label = fy_label(fy.start_date)
        series, _ = NumberSeries.objects.get_or_create(
            company=company, financial_year=fy, doc_type=DocType.INDENT, code=src,
            defaults=dict(name=NAMES[src], prefix=f"{src}/{label}/", padding=0, is_default=False, is_active=True),
        )
        top = max((int(h["cc"]) for (s, _), h in heads.items() if s == src and h["date"] and fy.start_date <= h["date"] <= fy.end_date),
                  default=0)
        if series.next_number <= top:
            series.next_number = top + 1
            series.save(update_fields=["next_number"])
        return series
