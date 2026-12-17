"""Phase 3 loads of High Tech's CMC data (LOAD-01, LOAD-03, LOAD-05, LOAD-08), checked on real CMC rows (EM25).

- LOAD-01 load_cmc_job_work_receipts: APJ Unit 3 / Anand CY receipts the first load left out, against their gate
  entries already in the app (JR-153, JR-154, JR-915..922; JR-288 is an empty CANCEL header; GE-129 was received by
  hand in the app since).
- load_cmc_job_work_returns: bill CJ/25-26/975 (BILLID 1152) takes 138 + 95 parts off JR-915..922 in CMC.
- LOAD-05 --opening: SD00097's carried-forward challans F57 816 / 830 / 833 (CMC dates 25..29-Mar-2025).
- LOAD-03 load_cmc_nrgp_lines: NG/25-26/1 (GPID 1) sent 1 + 7 + 11 bins back against those three challans; CMC
  value 1,900.00, CGST = SGST 114.00 at 6%.
- LOAD-08 load_cmc_returnable_issues: A0-1 (840 x 20005721 to Dakshika "for sandblasting", A_VAL 84,000) and A0-2.
"""

import os
import tempfile
from datetime import date, datetime
from decimal import Decimal as D
from io import StringIO

from django.core.management import call_command
from django.test import TestCase
from django.utils import timezone

from apps.core.models import Company, FinancialYear, NumberSeries, State
from apps.gate.models import GateEntry, GateEntryLine, JobWorkReceipt, JobWorkReceiptLine, NrgpChallan
from apps.gate.services import returned_by_receipt_line
from apps.inventory.models import StockIssue, StockMovement, stock_on_hand
from apps.masters.models import Hsn, Item, Location, Party, Uom
from apps.sales.models import DocStatus, JobWorkReturn, SalesInvoice, SalesInvoiceLine

RECEIPTS_H = ["MRID", "CC_NO", "T_DATE", "AC_CODE", "EDATE"]
LINES_H = ["MRID", "LINE_NO", "ID", "GE_SR", "GE_CC_NO", "GE_DATE", "JITEM_CODE", "CH_NO", "CH_DT", "CH_QTY", "F57_NO", "F57_DT",
           "R_QTY", "A_QTY", "A_VAL", "RATE", "L_CODE", "RACK_CODE", "P_TYPE", "INS_STS", "T_CASES", "V_NO", "T_NAME", "RRGR_NO",
           "RRGR_DT"]

# MRMAST rows (as exported: MRID CC_NO T_DATE AC_CODE EDATE)
RECEIPTS = [
    [111809, 129, "2025-04-06", "SD98137", "2025-04-06 15:53:54"],
    [111833, 153, "2025-04-07", "SD98137", "2025-04-07 23:46:17"],
    [111834, 154, "2025-04-07", "SD98137", "2025-04-07 23:47:04"],
    [111968, 288, "2025-04-12", "CANCEL", "2025-04-14 09:52:22"],
    [112596, 915, "2025-05-02", "SD011058", "2025-05-02 13:49:01"],
    [112597, 916, "2025-05-02", "SD011058", "2025-05-02 13:49:29"],
    [112598, 917, "2025-05-02", "SD011058", "2025-05-02 13:50:01"],
    [112599, 918, "2025-05-02", "SD011058", "2025-05-02 13:50:20"],
    [112602, 921, "2025-05-02", "SD011058", "2025-05-02 13:51:36"],
    [112603, 922, "2025-05-02", "SD011058", "2025-05-02 13:51:55"],
    # carried-forward (opening) challans: CMC dates before 1-Apr-2025, entered on 1-Apr-2025
    [111593, 11767, "2025-03-25", "SD00097", "2025-04-01 09:49:02"],
    [111627, 11873, "2025-03-28", "SD00097", "2025-04-01 09:49:02"],
    [111650, 11916, "2025-03-29", "SD00097", "2025-04-01 09:49:02"],
]


def _line(mrid, n, mid, ge, ge_dt, item, ch_no, ch_dt, f57, f57_dt, qty, a_val="0.00", rate="0.00"):
    return [mrid, n, mid, "GE" if ge else "", ge or "NULL", ge_dt or "NULL", item, ch_no, ch_dt, ".00000", f57, f57_dt,
            qty, qty, a_val, rate, "STR", "STR", "NORMAL", "OK", 0, "", "", "", "NULL"]


# MRMAS rows (real values; CH_QTY is 0 in CMC, A_QTY = R_QTY on all of these)
LINES = [
    _line(111809, 1, 205174, 129, "2025-04-06", "MCONS00011", "000003", "2025-04-05", 3, "2025-04-05", "18.00000"),
    _line(111833, 1, 205229, 157, "2025-04-07", "5691-107W", "4", "2025-04-07", 4, "2025-04-07", "2320.00000", "137669.00", "59.34"),
    _line(111834, 1, 205231, 158, "2025-04-07", "MCONS00011", "000016", "2025-04-07", 16, "2025-04-07", "5.00000"),
    _line(112596, 1, 206673, 941, "2025-05-02", "6580701-59", "004", "2025-04-22", 4, "2025-04-22", "20.00000"),
    _line(112597, 1, 206674, 942, "2025-05-02", "6580701-59", "006", "2025-04-23", 6, "2025-04-23", "26.00000"),
    _line(112598, 1, 206675, 943, "2025-05-02", "6580701-59", "007", "2025-04-24", 7, "2025-04-24", "45.00000"),
    _line(112599, 1, 206676, 944, "2025-05-02", "6580701-59", "008", "2025-04-25", 8, "2025-04-25", "47.00000"),
    _line(112602, 1, 206679, 947, "2025-05-02", "6580702-59", "013", "2025-04-29", 13, "2025-05-02", "30.00000"),
    _line(112603, 1, 206681, 948, "2025-05-02", "6580702-59", "015", "2025-05-01", 15, "2025-05-01", "7.00000"),
    _line(111593, 1, 204791, None, None, "CO0900338", "RG-24-0816", "2025-03-25", 816, "2025-03-25", "1.00000", "1000.00", "50.00"),
    _line(111627, 1, 204827, None, None, "CO0900338", "0830.", "2025-03-28", 830, "2025-03-28", "7.00000", "350.00", "50.00"),
    _line(111650, 1, 204857, None, None, "CO0900338", "0833.", "2025-03-29", 833, "2025-03-29", "16.00000", "800.00", "50.00"),
]

# MRDATA rows of bill CJ/25-26/975 (BILLID 1152): BILLID LINE_NO MRDATAID I_QTY
BILL_LINKS = [[1152, 1, 206673, "20.00000"], [1152, 1, 206674, "26.00000"], [1152, 1, 206675, "45.00000"],
              [1152, 1, 206676, "47.00000"], [1152, 2, 206677, "20.00000"], [1152, 2, 206678, "45.00000"],
              [1152, 2, 206679, "23.00000"], [1152, 2, 206681, "7.00000"]]

NRGP_H = ["GPID", "CC_NO", "T_DATE", "AC_CODE", "GPDATAID", "ITEM_CODE", "QNTY", "O_RATE", "B_AMT", "HSN", "R_SED", "R_BED",
          "SED_AMT", "SHE_AMT", "BED_AMT", "L_CODE", "MRDATAID", "I_QTY", "F57_NO", "F57_DT", "CH_NO", "CH_DT", "JITEM_CODE"]
NRGP = [  # NG/25-26/1: one GPDATA line of 19 bins, three receipt links
    [1, 1, "2025-04-01", "SD00097", 1, "CO0900338", "19.00000", "100.00000", "1900.00", "998898", "6.00", ".00", "114.00",
     "114.00", ".00", "", 204791, "1.00000", 816, "2025-03-25", "RG-24-0816", "2025-03-25", "CO0900338"],
    [1, 1, "2025-04-01", "SD00097", 1, "CO0900338", "19.00000", "100.00000", "1900.00", "998898", "6.00", ".00", "114.00",
     "114.00", ".00", "", 204827, "7.00000", 830, "2025-03-28", "0830.", "2025-03-28", "CO0900338"],
    [1, 1, "2025-04-01", "SD00097", 1, "CO0900338", "19.00000", "100.00000", "1900.00", "998898", "6.00", ".00", "114.00",
     "114.00", ".00", "", 204857, "11.00000", 833, "2025-03-29", "0833.", "2025-03-29", "CO0900338"],
]

A0_H = ["MIID", "CC_NO", "T_DATE", "AC_CODE", "REMARK", "V_NO", "ID", "LINE_NO", "ITEM_CODE", "I_QTY", "A_VAL", "L_CODE", "EDATE"]
A0 = [
    [15, 1, "2025-04-01", "SC01464562", "for sandblasting", "", 20, 1, "20005721", "840.00000", "84000.00", "STR", "2025-04-01 10:00:00"],
    [68, 2, "2025-04-03", "SC01464562", "", "", 104, 1, "20005721", "700.00000", "70000.00", "STR", "2025-04-03 10:00:00"],
    [68, 2, "2025-04-03", "SC01464562", "", "", 105, 2, "20005747", "500.00000", "10000.00", "STR", "2025-04-03 10:00:00"],
    [400, 9, "2025-06-02", "SC014641", "for repairing", "", 900, 1, "MAIN0013", "1.00000", "600000.00", "STR", "2025-06-02 10:00:00"],
]


def write(folder, name, header, rows):
    with open(os.path.join(folder, name), "w", encoding="utf-8") as fh:
        for row in [header] + rows:
            fh.write("\t".join(str(c) for c in row) + "\n")


class CmcGateLoadTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        state = State.objects.get_or_create(code="06", defaults={"name": "Haryana"})[0]
        c = cls.company = Company.objects.create(code="HTX", name="High Tech test", address1="Plot 1", city="Bawal",
                                                 state=state, pincode="123501")
        cls.fy = FinancialYear.objects.create(company=c, name="2025-26", start_date=date(2025, 4, 1), end_date=date(2026, 3, 31))
        series = {}
        for doc_type, code in (("JR", "JR"), ("GE", "GE"), ("NG", "NG"), ("SI", "CJ")):
            series[code] = NumberSeries.objects.create(company=c, financial_year=cls.fy, doc_type=doc_type, code=code, name=code,
                                                       prefix=f"{code}/25-26/", is_default=True)
        NumberSeries.objects.filter(pk=series["JR"].pk).update(next_number=14899)
        cls.series = series
        cls.store = Location.objects.create(company=c, code="STR", name="Store")
        uom = Uom.objects.create(company=c, code="NOS", name="Numbers")
        hsn = Hsn.objects.create(company=c, code="998898", description="Job work")
        cls.items = {code: Item.objects.create(company=c, code=code, name=code, uom=uom, hsn=hsn)
                     for code in ("MCONS00011", "5691-107W", "6580701-59", "6580702-59", "CO0900338", "20005721", "20005747")}
        cls.parties = {code: Party.objects.create(company=c, code=code, name=code, address1="x", city="Bawal", state=state)
                       for code in ("SD98137", "SD011058", "SD00097", "SC01464562", "CANCEL")}

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        write(self.dir, "receipts.tsv", RECEIPTS_H, RECEIPTS)
        write(self.dir, "receipt_lines.tsv", LINES_H, LINES)
        write(self.dir, "bill_links.tsv", ["BILLID", "LINE_NO", "MRDATAID", "I_QTY"], BILL_LINKS)
        write(self.dir, "nrgp.tsv", NRGP_H, NRGP)
        write(self.dir, "returnable_issues.tsv", A0_H, A0)
        # Gate entries the first load brought in ("CMC GE-<no>/25-26"), still awaiting receipt
        self.entries = {}
        for ge, party, item, qty, day in [(129, "SD98137", "MCONS00011", 18, 6), (157, "SD98137", "5691-107W", 2320, 7),
                                          (158, "SD98137", "MCONS00011", 5, 7), (941, "SD011058", "6580701-59", 20, 2),
                                          (942, "SD011058", "6580701-59", 26, 2), (943, "SD011058", "6580701-59", 45, 2),
                                          (944, "SD011058", "6580701-59", 47, 2), (947, "SD011058", "6580702-59", 30, 2),
                                          (948, "SD011058", "6580702-59", 7, 2)]:
            month = 4 if ge < 900 else 5
            entry = GateEntry.objects.create(
                company=self.company, financial_year=self.fy, series=self.series["GE"], number=f"GE/25-26/{ge:05d}",
                entry_at=timezone.make_aware(datetime(2025, month, day, 10)), party=self.parties[party], remarks=f"CMC GE-{ge}/25-26")
            GateEntryLine.objects.create(gate_entry=entry, line_no=1, item=self.items[item], challan_qty=qty)
            self.entries[ge] = entry

    def run_cmd(self, name, **opts):
        out = StringIO()
        call_command(name, dir=self.dir, company="HTX", stdout=out, **opts)
        return out.getvalue()

    def hand_receipt_on_ge129(self):
        """GE-129 was received by hand in the app (JR/26-27/12329 on the shared data)."""
        e = self.entries[129]
        r = JobWorkReceipt.objects.create(company=self.company, financial_year=self.fy, series=self.series["JR"], number="JR/25-26/0001",
                                          date=date(2025, 4, 6), gate_entry=e, party=e.party, status=JobWorkReceipt.Status.AUTHORISED)
        GateEntry.objects.filter(pk=e.pk).update(status=GateEntry.Status.RECEIVED)
        return r

    # ------------------------------------------------------------------------------------------------ LOAD-01

    def test_missing_receipts_are_made_against_their_gate_entries_and_authorised(self):
        self.hand_receipt_on_ge129()
        out = self.run_cmd("load_cmc_job_work_receipts", dry_run=True)
        self.assertIn("receipts added: 8", out)
        self.assertFalse(JobWorkReceipt.objects.filter(remarks__startswith="CMC JR-").exists())  # dry run wrote nothing
        self.assertEqual(GateEntry.objects.get(pk=self.entries[158].pk).status, GateEntry.Status.OPEN)

        out = self.run_cmd("load_cmc_job_work_receipts")
        self.assertIn("receipts added: 8", out)
        self.assertIn("receipt lines added: 8", out)
        self.assertIn("receipts skipped: gate entry already received or cancelled: 1", out)  # GE-129
        self.assertIn("receipts with no lines in CMC (skipped): 1", out)  # JR-288, CANCEL
        self.assertNotIn("opening", out)  # the carried-forward challans need --opening

        r = JobWorkReceipt.objects.get(remarks="CMC JR-154 (MRID 111834)")
        self.assertEqual((r.number, r.date, r.status, r.party.code), ("JR/25-26/14900", date(2025, 4, 7), "A", "SD98137"))
        self.assertEqual((r.challan_no, r.f57_no, r.f57_date), ("000016", "16", date(2025, 4, 7)))
        self.assertEqual(r.authorised_at, timezone.make_aware(datetime(2025, 4, 7, 23, 47, 4)))
        line = r.lines.get()
        self.assertEqual((line.received_qty, line.accepted_qty, line.value, line.rate), (D(5), D(5), D(0), D(0)))
        self.assertEqual(line.gate_line, self.entries[158].lines.get())
        self.assertEqual(GateEntry.objects.get(pk=self.entries[158].pk).status, GateEntry.Status.RECEIVED)

        # value as CMC typed it, rate = value / qty to the paisa (JR-153: 2,320 parts, A_VAL 1,37,669.00)
        l153 = JobWorkReceiptLine.objects.get(receipt__remarks="CMC JR-153 (MRID 111833)")
        self.assertEqual((l153.value, l153.rate), (D("137669.00"), D("59.34")))
        self.assertEqual(stock_on_hand(self.items["5691-107W"], self.store), D(2320))
        self.assertEqual(stock_on_hand(self.items["6580701-59"], self.store), D(138))

        again = self.run_cmd("load_cmc_job_work_receipts")
        self.assertNotIn("receipts added", again)
        self.assertIn("receipts already in the app: 8", again)
        self.assertEqual(StockMovement.objects.filter(source_model="gate.JobWorkReceipt").count(), 8)

    def test_bills_are_rematched_to_cmc_challans_once_they_are_in_the_app(self):
        self.run_cmd("load_cmc_job_work_receipts")
        bill = SalesInvoice.objects.create(
            company=self.company, financial_year=self.fy, series=self.series["CJ"], number="CJ/25-26/975", date=date(2025, 5, 2),
            party=self.parties["SD011058"], location=self.store, status=DocStatus.POSTED, job_work=True,
            remarks="Loaded from CMC (BILLID 1152)")
        l1 = SalesInvoiceLine.objects.create(invoice=bill, line_no=1, item=self.items["6580701-59"], qty=138, rate=1)
        l2 = SalesInvoiceLine.objects.create(invoice=bill, line_no=2, item=self.items["6580702-59"], qty=95, rate=1)
        # what the first load's oldest-first fallback did: all of line 1 off one challan
        wrong = JobWorkReceiptLine.objects.get(receipt__remarks="CMC JR-918 (MRID 112599)")
        JobWorkReturn.objects.create(invoice=bill, invoice_line=l1, receipt_line=wrong, qty=47)

        out = self.run_cmd("load_cmc_job_work_returns")
        self.assertIn("bill lines re-matched to CMC's challans: 1", out)
        self.assertIn("bill lines left: a CMC challan is not in the app: 1", out)  # line 2: JR-919 / 920 not in the test
        got = {r.receipt_line.receipt.remarks.split()[1]: r.qty for r in JobWorkReturn.objects.filter(invoice_line=l1)}
        self.assertEqual(got, {"JR-915": D(20), "JR-916": D(26), "JR-917": D(45), "JR-918": D(47)})
        self.assertFalse(JobWorkReturn.objects.filter(invoice_line=l2).exists())
        sent = returned_by_receipt_line(self.company, party_ids=[bill.party_id], item_ids=[self.items["6580701-59"].pk])
        self.assertEqual(sum(sent.values()), D(138))

        again = self.run_cmd("load_cmc_job_work_returns")
        self.assertIn("bills changed: 0", again)
        self.assertIn("bill lines already as CMC: 1", again)

    # ------------------------------------------------------------------------------------------- LOAD-05 / 03

    def test_opening_challans_come_in_on_1_april_with_their_customer_challan_dates(self):
        out = self.run_cmd("load_cmc_job_work_receipts", opening=True)
        self.assertIn("opening receipts added: 3", out)
        self.assertIn("opening gate entries added: 3", out)
        self.assertNotIn("receipts added: 8", out)  # LOAD-01 receipts are not touched by --opening
        r = JobWorkReceipt.objects.get(remarks__startswith="CMC JR-11767 (MRID 111593)")
        self.assertEqual((r.date, r.f57_no, r.f57_date, r.challan_no, r.status), (date(2025, 4, 1), "816", date(2025, 3, 25), "RG-24-0816", "A"))
        self.assertEqual(r.gate_entry.status, GateEntry.Status.RECEIVED)
        self.assertIn("dated 25-03-2025", r.gate_entry.remarks)
        self.assertEqual(stock_on_hand(self.items["CO0900338"], self.store), D(24))  # 1 + 7 + 16 carried forward
        self.assertIn("receipts already in the app: 3", self.run_cmd("load_cmc_job_work_receipts", opening=True))

    def test_opening_used_only_keeps_lines_cmc_knocked_off_since(self):
        out = self.run_cmd("load_cmc_job_work_receipts", opening=True, used_only=True, dry_run=True)
        self.assertIn("opening receipts added: 3", out)  # all three went back on NG/25-26/1
        write(self.dir, "nrgp.tsv", NRGP_H, NRGP[:1])  # had only F57 816 gone back since
        out = self.run_cmd("load_cmc_job_work_receipts", opening=True, used_only=True)
        self.assertIn("opening receipts added: 1", out)
        self.assertIn("opening receipts not used since (skipped, --used-only): 2", out)
        self.assertEqual(list(JobWorkReceipt.objects.values_list("f57_no", flat=True)), ["816"])

    def _empty_ng1(self):
        return NrgpChallan.objects.create(
            company=self.company, financial_year=self.fy, series=self.series["NG"], number="NG/25-26/1", date=date(2025, 4, 1),
            party=self.parties["SD00097"], status=NrgpChallan.Status.POSTED, value=D("1900.00"), cgst_amount=D("114.00"),
            sgst_amount=D("114.00"), gst_rate=12)

    def test_nrgp_lines_without_the_receipt_keep_the_customer_challan_and_link_once_it_is_loaded(self):
        ng = self._empty_ng1()
        out = self.run_cmd("load_cmc_nrgp_lines")
        self.assertIn("empty challans given their lines: 1", out)
        self.assertIn("lines added with only the customer challan no.: 3", out)
        lines = list(ng.lines.order_by("line_no"))
        self.assertEqual([(l.qty, l.value, l.cgst_amount, l.sgst_amount, l.source_challan_no, l.source_challan_date) for l in lines], [
            (D(1), D("100.00"), D("6.00"), D("6.00"), "816", date(2025, 3, 25)),
            (D(7), D("700.00"), D("42.00"), D("42.00"), "830", date(2025, 3, 28)),
            (D(11), D("1100.00"), D("66.00"), D("66.00"), "833", date(2025, 3, 29)),
        ])
        self.assertEqual(sum(l.value for l in lines), ng.value)  # adds up to CMC's 1,900.00 / 114.00
        self.assertEqual(sum(l.cgst_amount for l in lines), D("114.00"))
        self.assertEqual({(l.hsn_code, l.gst_rate, l.rate) for l in lines}, {("998898", D(12), D(100))})
        self.assertEqual(stock_on_hand(self.items["CO0900338"], self.store), D(-19))  # the bins went out
        self.assertIn("challans already as CMC: 1", self.run_cmd("load_cmc_nrgp_lines"))

        # LOAD-05 later: the same run links the lines to the opening receipts; stock nets to 24 - 19
        self.run_cmd("load_cmc_job_work_receipts", opening=True)
        self.assertIn("lines linked to a receipt loaded since: 3", self.run_cmd("load_cmc_nrgp_lines"))
        lines = list(ng.lines.order_by("line_no").select_related("receipt_line__receipt"))
        self.assertEqual([l.receipt_line.receipt.f57_no for l in lines], ["816", "830", "833"])
        self.assertEqual([l.source_challan_no for l in lines], ["", "", ""])
        self.assertEqual(stock_on_hand(self.items["CO0900338"], self.store), D(5))
        sent = returned_by_receipt_line(self.company, party_ids=[ng.party_id], item_ids=[self.items["CO0900338"].pk])
        self.assertEqual(sorted(sent[l.receipt_line_id] for l in lines), [D(1), D(7), D(11)])  # 833 keeps 5 open, as in CMC
        self.assertIn("challans already as CMC: 1", self.run_cmd("load_cmc_nrgp_lines"))

    def test_partly_loaded_nrgp_gets_only_its_missing_lines(self):
        self.run_cmd("load_cmc_job_work_receipts", opening=True)
        ng = self._empty_ng1()
        rl = JobWorkReceiptLine.objects.get(receipt__f57_no="830")
        ng.lines.create(line_no=1, receipt_line=rl, item=rl.item, qty=7, rate=100, value=700)  # what the first NG load made
        out = self.run_cmd("load_cmc_nrgp_lines", dry_run=True)
        self.assertIn("challans given their missing lines: 1", out)
        self.assertEqual(ng.lines.count(), 1)
        self.run_cmd("load_cmc_nrgp_lines")
        self.assertEqual([(l.line_no, l.qty, l.receipt_line.receipt.f57_no) for l in ng.lines.order_by("line_no")],
                         [(1, D(7), "830"), (2, D(1), "816"), (3, D(11), "833")])
        self.assertIn("challans already as CMC: 1", self.run_cmd("load_cmc_nrgp_lines"))

    def test_challan_with_a_line_cmc_does_not_have_is_left_alone(self):
        ng = self._empty_ng1()
        ng.lines.create(line_no=1, item=self.items["MCONS00011"], qty=3)
        self.assertIn("challans with lines CMC does not have (left as they are): 1", self.run_cmd("load_cmc_nrgp_lines"))
        self.assertEqual(ng.lines.count(), 1)

    # ------------------------------------------------------------------------------------------------ LOAD-08

    def test_returnable_issues_take_stock_out_as_posted_issues(self):
        out = self.run_cmd("load_cmc_returnable_issues", dry_run=True)
        self.assertIn("issues added: 2", out)
        self.assertFalse(StockIssue.objects.exists())
        out = self.run_cmd("load_cmc_returnable_issues")
        self.assertIn("issues added: 2", out)
        self.assertIn("lines left out: item not in the app (MAIN0013): 1", out)
        self.assertIn("parts taken out of stock: 2040", out)
        a1 = StockIssue.objects.get(number="A0/25-26/1")
        self.assertEqual((a1.status, a1.date, a1.party.code, a1.remarks), ("P", date(2025, 4, 1), "SC01464562",
                                                                          "Returnable issue (CMC A0-1, MIID 15): for sandblasting"))
        self.assertEqual([(l.item.code, l.qty, l.rate) for l in a1.lines.all()], [("20005721", D(840), D(100))])
        self.assertEqual(stock_on_hand(self.items["20005721"], self.store), D(-1540))
        self.assertEqual(stock_on_hand(self.items["20005747"], self.store), D(-500))
        self.assertEqual(NumberSeries.objects.get(company=self.company, code="A0").next_number, 10)  # after CMC's A0-9, left out
        again = self.run_cmd("load_cmc_returnable_issues")
        self.assertIn("issues already in the app: 2", again)
        self.assertNotIn("issues added", again)

    def test_returned_only_leaves_out_what_never_came_back(self):
        write(self.dir, "returned.tsv", ["MIDATA_ID"], [[20], [104]])
        out = self.run_cmd("load_cmc_returnable_issues", returned_only=True)
        self.assertIn("lines left out: never came back (--returned-only): 2", out)
        self.assertEqual(stock_on_hand(self.items["20005747"], self.store), D(0))
        self.assertEqual(stock_on_hand(self.items["20005721"], self.store), D(-1540))
