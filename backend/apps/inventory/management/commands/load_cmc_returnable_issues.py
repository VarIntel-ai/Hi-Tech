"""Load CMC's returnable issues (series A0, MIMAS / MIDATA) as posted stock issues, so stock goes out (LOAD-08).

In CMC, A0 sends goods out to be worked on and brought back: customer parts to Dakshika Sandblasting (SC01464562,
61 issues, 75 lines, 39,855 parts) and machine parts out for repair (SC0299, SC014641, SC0111). The goods come back
on JA returnable receipts (CMDATA.MIID = MIDATA.ID), which the app already holds as purchase material receipts
("CMC JA-<n>") with stock in. The A0 side was never loaded, so every part that went out and came back is counted
in stock twice. CMC has 79 A0 issues (94 lines, Apr-Aug 2025) and keeps no other stock-out record for them.

The smallest correct record is the app's own stock issue document (inventory.StockIssue), posted, one per A0 issue,
numbered A0/<yy-yy>/<CMC no.> in an "A0" series: it takes the stock out of the store the goods left from, shows on
the stock ledger with its own number, and can be cancelled like any issue. (The app has no returnable issue
document yet, STK-01; these can move to it when it exists.) Value per line as CMC: rate = round(A_VAL / I_QTY, 2).
Lines whose item is not in the app are left out and counted (MAIN0013 / MAIN0014, two machine parts that never
came back on a JA); an issue whose party is not in the app keeps the CMC party code in its remarks. Stock is not
checked (as the other CMC loads): the issue went out in CMC.

Parts that never came back (20004261 x 315, MAIN0002 x 7, MAIN0005 x 1) did leave, but as the app has no opening
stock for them their stock goes below zero; --returned-only loads only the lines a JA brought back (needs
returned.tsv) if High Tech would rather not see that.

A second run finds the issues by number and changes nothing.

File in --dir (tab separated, first row = header), exported from EM25:

  returnable_issues.tsv  MIID CC_NO T_DATE AC_CODE REMARK V_NO ID LINE_NO ITEM_CODE I_QTY A_VAL L_CODE EDATE
      SELECT m.MIID, m.CC_NO, CONVERT(char(10),m.T_DATE,23) T_DATE, m.AC_CODE, ISNULL(m.REMARK,'') REMARK,
             ISNULL(m.V_NO,'') V_NO, d.ID, ROW_NUMBER() OVER (PARTITION BY m.MIID ORDER BY d.ID) LINE_NO, d.ITEM_CODE,
             d.I_QTY, d.A_VAL, ISNULL(d.L_CODE,'') L_CODE, CONVERT(char(19),m.EDATE,120) EDATE
      FROM MIMAS m JOIN MIDATA d ON d.MIID=m.MIID WHERE m.COMP_CD='EM' AND m.SR_CODE='A0'

  returned.tsv  MIDATA_ID          (only for --returned-only: A0 lines a JA receipt brought back)
      SELECT DISTINCT d.MIID FROM CMDATA d JOIN CMMAS m ON m.CMID=d.CMID
      WHERE m.COMP_CD='EM' AND m.SR_CODE='JA' AND d.MIID IS NOT NULL

Run with --dry-run first.
"""

from collections import Counter, OrderedDict
from datetime import datetime

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone

from apps.core.models import DocType, FinancialYear, NumberSeries
from apps.gate.cmc_import import ZERO, ItemFinder, company_from, day, dec, fy_label, money, moment, qty3, read, text
from apps.masters.models import Location, Party

from ...models import StockDocStatus, StockIssue, StockIssueLine, StockMovement


class Command(BaseCommand):
    help = "Load CMC returnable issues (A0) as posted stock issues so their returns stop double-counting stock."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True, help="Folder with returnable_issues.tsv")
        parser.add_argument("--company", default="", help="Company code, e.g. HT1")
        parser.add_argument("--returned-only", action="store_true", help="Only lines a JA receipt brought back (returned.tsv)")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        company = company_from(opts)
        stats = Counter()
        items = ItemFinder(company)
        parties = {p.code: p for p in Party.objects.filter(company=company)}
        locations = {l.code: l for l in Location.objects.filter(company=company)}
        returned = {text(f[0]) for f in read(opts["dir"], "returned.tsv")} if opts["returned_only"] else None
        issues = OrderedDict()
        for f in read(opts["dir"], "returnable_issues.tsv"):
            f = f + [""] * (13 - len(f))
            head = issues.setdefault(f[0], {"cc": text(f[1]), "date": day(f[2]), "party": text(f[3]), "remark": text(f[4]),
                                            "v_no": text(f[5]), "edate": moment(f[12]), "lines": []})
            if returned is not None and text(f[6]) not in returned:
                stats["lines left out: never came back (--returned-only)"] += 1
                continue
            head["lines"].append({"line_no": int(dec(f[7])), "item": text(f[8]), "qty": qty3(dec(f[9])), "value": dec(f[10]),
                                  "l_code": text(f[11])})

        with transaction.atomic():
            series = {}
            for miid, head in sorted(issues.items(), key=lambda kv: (kv[1]["date"], int(kv[1]["cc"] or 0))):
                fy = FinancialYear.for_date(company, head["date"])
                number = f"A0/{fy_label(head['date'])}/{head['cc']}"
                if StockIssue.objects.filter(company=company, financial_year=fy, number=number).exists():
                    stats["issues already in the app"] += 1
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
                    stats["issues left out: no line to load (item not in the app or never came back)"] += 1
                    continue
                if fy.pk not in series:
                    series[fy.pk] = self._series(company, fy, issues)
                party = parties.get(head["party"])
                remarks = f"Returnable issue (CMC A0-{head['cc']}, MIID {miid})"
                if head["remark"]:
                    remarks += f": {head['remark']}"
                if party is None:
                    remarks += f"; party {head['party']} (not in the app)"
                    stats["issues whose party is not in the app (kept in remarks)"] += 1
                on = head["date"]
                issue = StockIssue.objects.create(
                    company=company, financial_year=fy, series=series[fy.pk], number=number, date=on, party=party,
                    reason=StockIssue.Reason.OTHER, vehicle_no=head["v_no"][:15], remarks=remarks[:300],
                    status=StockDocStatus.POSTED,
                    posted_at=head["edate"] or timezone.make_aware(datetime(on.year, on.month, on.day, 12)),
                )
                for n, (c, item, location) in enumerate(lines, 1):
                    rate = money(c["value"] / c["qty"]) if c["qty"] else ZERO
                    StockIssueLine.objects.create(issue=issue, line_no=n, item=item, location=location, qty=c["qty"], rate=rate)
                    if item.is_stocked:
                        StockMovement.objects.create(
                            company=company, item=item, location=location, date=on, qty_out=c["qty"], rate=rate,
                            reference=f"Returnable issue {number}"[:60], source_model=issue._meta.label, source_id=issue.pk,
                        )
                        stats["parts taken out of stock"] += c["qty"]
                    stats["lines added"] += 1
                stats["issues added"] += 1
            if opts["dry_run"]:
                transaction.set_rollback(True)
        for key in sorted(stats):
            self.stdout.write(f"{key}: {stats[key]}")
        self.stdout.write("Dry run: nothing written." if opts["dry_run"] else "Done.")

    @staticmethod
    def _series(company, fy, issues):
        label = fy_label(fy.start_date)
        series, _ = NumberSeries.objects.get_or_create(
            company=company, financial_year=fy, doc_type=DocType.STOCK_ISSUE, code="A0",
            defaults=dict(name="Returnable issue (CMC A0)", prefix=f"A0/{label}/", padding=0, is_default=False, is_active=True),
        )
        top = max((int(h["cc"]) for h in issues.values() if h["date"] and fy.start_date <= h["date"] <= fy.end_date), default=0)
        if series.next_number <= top:
            series.next_number = top + 1
            series.save(update_fields=["next_number"])
        return series
