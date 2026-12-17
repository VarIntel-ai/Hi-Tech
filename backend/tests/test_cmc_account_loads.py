"""LOAD-07: the CMC account loads (ledgers, purchase bills, vouchers, open items and knock-offs, rate list) on real
High Tech rows exported from CMC (EM25) into tests/fixtures/cmc_accounts (same SELECTs as the command docstrings).

The fixture is customer SD00046 SIGMA AUTOMOTIVE with 8 of its CJ bills, bank receipt B2 25449 (pushed from Unit-1,
6 bills set off), credit note 02/25-26/24 (VMID 11889) and the header-only JV 27921 setting off bills, debit note
D3/26-27/3; the one-sided bank voucher B2 32718 (Rockman, 5,40,140.40 on account); B2 32723 paying supplier
SC00002's bills 738 and 741; and purchase / service bills 732 (TDS 194C), 941 (TDS 194I), 247 (a supplier CMC keeps
no bill-wise item for) and 434 (CMC charged CGST + SGST to a supplier registered in Rajasthan).

Every expected figure is CMC's: ACMAS.OP_BAL + VDATA for ledgers, NPB + NPDATA for what is outstanding.
"""

import csv
import os
from datetime import date
from decimal import Decimal as D
from io import StringIO

from django.core.management import call_command
from django.test import TestCase

from apps.accounts.models import AccountVoucher, Adjustment, AdjustmentLine, Allocation, LedgerAccount, OpenItem, Voucher
from apps.core.models import Company, DocType, FinancialYear, NumberSeries
from apps.masters.models import Item, Location, Party
from apps.purchase.models import PurchaseBill
from apps.sales.models import DocStatus, SalesInvoice

FIXTURES = os.path.join(os.path.dirname(__file__), "fixtures", "cmc_accounts")


def run(name, *args):
    out = StringIO()
    call_command(name, "--dir", FIXTURES, "--company", "HT1", *args, stdout=out)
    return out.getvalue()


def counts():
    return {m.__name__: m.objects.count() for m in (Voucher, OpenItem, Allocation, AdjustmentLine, PurchaseBill, AccountVoucher, Party,
                                                     LedgerAccount)}


def setup_company():
    call_command("seed_demo", stdout=StringIO())
    company = Company.objects.get(code="HT1")
    for start in (2025, 2026):
        FinancialYear.objects.get_or_create(company=company, name=f"{start}-{str(start + 1)[2:]}",
                                            defaults={"start_date": date(start, 4, 1), "end_date": date(start + 1, 3, 31)})
    return company


def add_cj_bills(company):
    """The CJ bills as the CJ import left them in the app: posted, no voucher, no open item."""
    fy = FinancialYear.objects.get(company=company, name="2025-26")
    series, _ = NumberSeries.objects.get_or_create(company=company, financial_year=fy, doc_type=DocType.SALES_INVOICE, code="CJ",
                                                   defaults={"name": "CJ", "prefix": "CJ/25-26/", "padding": 0})
    location = Location.objects.filter(company=company).first()
    with open(os.path.join(FIXTURES, "npb.tsv"), newline="") as fh:
        rows = list(csv.reader(fh, delimiter="\t", quoting=csv.QUOTE_NONE))[1:]
    for npid, billid, _mbid, _vd, _sr, bill_no, bill_date, ac, t_bamt, _due in rows:
        if billid != "0":
            SalesInvoice.objects.create(company=company, financial_year=fy, series=series, number=bill_no,
                                        date=date.fromisoformat(bill_date), status=DocStatus.POSTED,
                                        party=Party.objects.get(company=company, code=ac), location=location,
                                        grand_total=D(t_bamt), remarks=f"Loaded from CMC (BILLID {billid})")


class CmcAccountLoadTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.company = setup_company()
        cls.out = {"ledgers": run("load_cmc_ledgers")}
        add_cj_bills(cls.company)
        for step in ("load_cmc_purchase_bills", "load_cmc_vouchers", "load_cmc_open_items"):
            cls.out[step] = run(step)

    def item(self, number, **kw):
        return OpenItem.objects.get(company=self.company, doc_number=number, is_cancelled=False, **kw)

    def test_every_ledger_and_party_equals_cmc(self):
        out = run("compare_cmc_balances", "--upto", "2026-12-10", "--outstanding")
        self.assertIn("differ: 0; app-only", out, out)
        self.assertIn("parties equal: 6; differ: 0", out, out)
        # The one-sided CMC voucher is the only thing outside CMC's ledgers.
        self.assertIn("not in CMC  CMCDIFF", out)
        self.assertEqual(LedgerAccount.objects.get(company=self.company, code="CMCDIFF").balance(), D("540140.40"))

    def test_parties_matched_or_made_from_acmas(self):
        self.assertIn("parties created:", self.out["ledgers"])
        sigma = Party.objects.get(company=self.company, code="SD00046")
        self.assertEqual(sigma.ledger.code, "P-SD00046")
        self.assertEqual(sigma.state.code, sigma.gstin[:2])
        # EL, Unit-1's account in this unit's books, sits under Branch / Divisions.
        self.assertEqual(LedgerAccount.objects.get(company=self.company, code="EL").group.name, "Branch / Divisions")

    def test_service_bill_with_tds_posted_by_app_rules_with_cmc_number(self):
        bill = PurchaseBill.objects.get(company=self.company, remarks__startswith="CMC MBID 732;")
        self.assertEqual(bill.number, "S1/26-27/04/24")
        self.assertEqual(bill.voucher.number, "S1/26-27/04/24")
        self.assertEqual((bill.grand_total, bill.tds_amount, bill.net_payable), (D("10597.00"), D("89.80"), D("10507.20")))
        self.assertEqual(bill.tds_section.code, "194C")
        rent = PurchaseBill.objects.get(company=self.company, remarks__startswith="CMC MBID 941;")
        self.assertEqual((rent.tds_section.code, rent.tds_amount, rent.net_payable), ("194I", D("139.60"), D("8097.40")))
        item = OpenItem.objects.get(source_model="purchase.PurchaseBill", source_id=bill.pk)
        self.assertEqual((item.side, item.amount, item.settled), ("P", D("10507.20"), D("0")))
        # Monthly series S1 carries on after CMC's last number of the month (941 is S1/26-27/04/79).
        self.assertEqual(rent.number, "S1/26-27/04/79")
        self.assertEqual(bill.series.next_for(date(2026, 4, 28)), 80)

    def test_bill_of_party_not_kept_billwise_has_no_open_item(self):
        bill = PurchaseBill.objects.get(company=self.company, remarks__startswith="CMC MBID 247;")
        self.assertFalse(OpenItem.objects.filter(source_model="purchase.PurchaseBill", source_id=bill.pk).exists())
        self.assertEqual(bill.voucher.lines.get(account__code="P-SD00096").credit, D("47200.00"))

    def test_bill_the_app_cannot_tax_like_cmc_is_booked_from_cmcs_voucher(self):
        self.assertFalse(PurchaseBill.objects.filter(remarks__startswith="CMC MBID 434;").exists())
        self.assertIn("MBID 434 S1/25-26/11/44: CMC charged CGST+SGST", self.out["load_cmc_purchase_bills"])
        voucher = Voucher.objects.get(company=self.company, number="S1/25-26/11/44", voucher_type="PUR")
        self.assertEqual(voucher.source_model, "cmc.VMAS")
        self.assertEqual(voucher.lines.get(account__code="P-SD00118").credit, D("56663.60"))
        self.assertEqual(self.item("2508030088").amount, D("56663.60"))

    def test_sales_bills_get_cmcs_voucher_and_open_item(self):
        inv = SalesInvoice.objects.get(company=self.company, number="CJ/25-26/02846")
        self.assertEqual(inv.voucher.number, inv.number)
        self.assertEqual(inv.voucher.lines.get(account__code="P-SD00046").debit, D("40561.92"))
        item = OpenItem.objects.get(source_model="sales.SalesInvoice", source_id=inv.pk)
        self.assertEqual((item.amount, item.due_date), (D("40561.92"), date(2025, 8, 6)))

    def test_bank_receipt_from_unit1_sets_off_bills(self):
        av = AccountVoucher.objects.get(company=self.company, number="B2/25-26/09/83")
        self.assertEqual(av.status, "P")
        self.assertEqual(av.voucher.voucher_type, "RCT")
        sigma_line = av.lines.get(account__code="P-SD00046")
        self.assertEqual(sigma_line.credit, D("98927.12"))
        self.assertEqual(av.lines.get(account__code="EL").debit, D("98927.12"))
        self.assertEqual(sigma_line.allocations.count(), 6)
        self.assertEqual(self.item("CJ/25-26/02788").settled, D("11110.40"))
        self.assertEqual(self.item("CJ/25-26/02846").outstanding, D("894.00"))

    def test_credit_note_and_header_only_journal_set_off_by_adjustment(self):
        note = Adjustment.objects.get(company=self.company, remarks="CMC knock-off 02/25-26/24")
        self.assertEqual(sum(l.amount for l in note.lines.all()), 0)
        self.assertEqual(self.item("CJ/25-26/02956").outstanding, D("819.16"))  # 7,326.14 - 6,506.98
        Voucher.objects.get(company=self.company, number="02/25-26/24", voucher_type="CRN")
        self.assertTrue(Adjustment.objects.filter(remarks="CMC knock-off JV/25-26/0812/1").exists())
        self.assertEqual(self.item("CJ/25-26/05072").outstanding, D("10296.16"))  # 14,636.16 - 4,340

    def test_one_sided_voucher_balances_through_cmcdiff_and_leaves_an_advance(self):
        av = AccountVoucher.objects.get(company=self.company, number="B2/26-27/05/233")
        self.assertEqual(av.utr_no, "NEFT*HDFC0000240*HDFCH01018372")
        line = av.lines.get(account__code="P-SD00139")
        self.assertEqual(av.lines.get(account__code="CMCDIFF").debit, D("540140.40"))
        self.assertEqual((line.on_account_item.doc_type, line.on_account_item.amount), ("OA", D("-540140.40")))

    def test_payment_to_supplier_settles_purchase_bills(self):
        av = AccountVoucher.objects.get(company=self.company, number="B2/26-27/05/242")
        self.assertEqual(av.voucher.voucher_type, "PMT")
        for mbid in (738, 741):
            bill = PurchaseBill.objects.get(remarks__startswith=f"CMC MBID {mbid};")
            item = OpenItem.objects.get(source_model="purchase.PurchaseBill", source_id=bill.pk)
            self.assertEqual(item.outstanding, 0)

    def test_debit_note_open_item(self):
        item = self.item("D3/26-27/3")
        self.assertEqual((item.doc_type, item.amount, item.source_model), ("DN", D("187513.03"), "accounts.Voucher"))

    def test_second_run_changes_nothing(self):
        before = counts()
        settled = dict(OpenItem.objects.exclude(source_model="cmc.KNOCKOFF").values_list("pk", "settled"))
        for step in ("load_cmc_ledgers", "load_cmc_purchase_bills", "load_cmc_vouchers", "load_cmc_open_items"):
            run(step)
        self.assertEqual(counts(), before)
        self.assertEqual(dict(OpenItem.objects.exclude(source_model="cmc.KNOCKOFF").values_list("pk", "settled")), settled)
        self.assertIn("parties equal: 6; differ: 0", run("compare_cmc_balances", "--outstanding"))


class CmcLoadDryRunAndWaitTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.company = setup_company()

    def test_dry_run_writes_nothing(self):
        before = counts()
        out = run("load_cmc_ledgers", "--dry-run")
        self.assertIn("Dry run: nothing written.", out)
        self.assertEqual(counts(), before)

    def test_sales_bills_not_in_the_app_wait(self):
        run("load_cmc_ledgers")
        out = run("load_cmc_vouchers")
        self.assertIn("waiting for the sales bill (CJ): 8", out)
        out = run("load_cmc_open_items")
        self.assertIn("waiting for the sales bill (not in the app yet: AG): 8", out)
        self.assertIn("knock-offs waiting (bill not in the app): 8", out)

    def test_rate_list_goes_to_item_sale_rate(self):
        some = Item.objects.filter(company=self.company).first()
        for code in ("0001-107", "M-5102-000 (RE-WORK)"):
            Item.objects.create(company=self.company, code=code, name=code, uom=some.uom, hsn=some.hsn)
        out = run("load_cmc_rate_list")
        self.assertEqual(Item.objects.get(company=self.company, code="0001-107").sale_rate, D("26.32"))
        self.assertEqual(Item.objects.get(company=self.company, code="M-5102-000 (RE-WORK)").sale_rate, 0)
        self.assertIn("left out: no rate / 0.0001 placeholder: 1", out)
        self.assertIn("left out: item not in the app: 2", out)


class CmcLoadedSalesNoteTests(TestCase):
    """A note the sales load made (numbered as the IRP has it, tagged with its BILLMAS_DC id) gets CMC's voucher under
    its own number; the open item follows it."""

    @classmethod
    def setUpTestData(cls):
        from apps.sales.models import SalesNote

        cls.company = setup_company()
        run("load_cmc_ledgers")
        fy = FinancialYear.objects.get(company=cls.company, name="2026-27")
        series, _ = NumberSeries.objects.get_or_create(company=cls.company, financial_year=fy, doc_type=DocType.DEBIT_NOTE,
                                                       code="D3", defaults={"name": "D3", "prefix": "D3/2026-27/", "padding": 5})
        cls.note = SalesNote.objects.create(
            company=cls.company, financial_year=fy, series=series, number="D3/2026-27/00003", date=date(2026, 10, 9),
            status=DocStatus.POSTED, note_type=SalesNote.NoteType.DEBIT, party=Party.objects.get(company=cls.company, code="SD00046"),
            grand_total=D("187513.03"), remarks="Loaded from CMC (BILLMAS_DC 300)")
        add_cj_bills(cls.company)
        run("load_cmc_vouchers")
        run("load_cmc_open_items")

    def test_note_voucher_takes_the_notes_number(self):
        self.note.refresh_from_db()
        self.assertEqual((self.note.voucher.number, self.note.voucher.voucher_type), ("D3/2026-27/00003", "DBN"))
        self.assertFalse(Voucher.objects.filter(company=self.company, number="D3/26-27/3").exists())
        item = OpenItem.objects.get(company=self.company, doc_number="D3/2026-27/00003")
        self.assertEqual((item.doc_type, item.amount, item.source_id), ("DN", D("187513.03"), self.note.voucher_id))

    def test_second_run_books_nothing_twice(self):
        before = counts()
        self.assertIn("notes already booked: 2", run("load_cmc_vouchers"))
        run("load_cmc_open_items")
        self.assertEqual(counts(), before)
