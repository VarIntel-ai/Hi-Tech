"""Phase 4 accounts: not-bill-wise ledgers (ACC-04), depreciation (ACC-06), group codes and balance-sheet schedules
(ACC-07), PO line close and credit days (ACC-08), ledger 'Particulars' (ACC-09), series book ledger and entry mode
(SYS-02), party code numbering per group (SYS-07), and their CMC loads on real rows exported from High Tech's CMC
(EM25) into tests/fixtures/cmc_p4_accounts (same SELECTs as the command docstrings)."""

import os
from datetime import date
from decimal import Decimal as D
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts import depreciation
from apps.accounts.models import AccountGroup, AccountVoucher, LedgerAccount, OpenItem
from apps.accounts.services import create_voucher
from apps.core.models import Company, DocType, FinancialYear, NumberSeries, State
from apps.masters.models import Item, Location, Party
from apps.purchase.models import PurchaseOrder, PurchaseOrderLine
from apps.purchase.pdf import _payment_line

K = LedgerAccount.SystemKey
FIXTURES = os.path.join(os.path.dirname(__file__), "fixtures", "cmc_p4_accounts")


def run(name, *args):
    out = StringIO()
    call_command(name, "--dir", FIXTURES, "--company", "HT1", *args, stdout=out)
    return out.getvalue()


class P4Base(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        c = cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")
        cls.fy = FinancialYear.objects.get(company=c, name="2026-27")
        cls.haryana = State.objects.get(code="06")
        cls.sales = LedgerAccount.objects.get(company=c, system_key=K.SALES)
        cls.purchase = LedgerAccount.objects.get(company=c, system_key=K.PURCHASE)
        cls.ocgst = LedgerAccount.objects.get(company=c, system_key=K.OUTPUT_CGST)
        cls.osgst = LedgerAccount.objects.get(company=c, system_key=K.OUTPUT_SGST)
        cls.icgst = LedgerAccount.objects.get(company=c, system_key=K.INPUT_CGST)
        cls.isgst = LedgerAccount.objects.get(company=c, system_key=K.INPUT_SGST)
        cls.bank = LedgerAccount.objects.get(company=c, code="BANK01")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))

    def _ok(self, res, code=200):
        self.assertEqual(res.status_code, code, getattr(res, "data", res.content))
        return res.data

    def party(self, code, name, party_type="C"):
        return Party.objects.create(company=self.company, code=code, name=name, party_type=party_type, registration="URP",
                                    address1="Bawal", city="Rewari", state=self.haryana)

    def bill(self, party, amount, number, when=date(2026, 11, 1)):
        create_voucher(company=self.company, financial_year=self.fy, voucher_type="SAL", number=number, date=when,
                       narration=number, lines=[(party.ledger, amount, 0, ""), (self.sales, 0, amount, "")])
        return OpenItem.objects.create(company=self.company, side="R", party=party, doc_type="SI", doc_number=number,
                                       doc_date=when, due_date=when, amount=amount)


# ---------------------------------------------------------------- loader (ACC-04, ACC-06, ACC-07, SYS-07, SYS-02)


class AccountFlagLoadTests(P4Base):
    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cls.samvardhana = Party.objects.create(company=cls.company, code="SD000046", name="SAMVARDHANA MOTHERSON AUTO COMPONENT PVT. LTD",
                                               registration="URP", address1="x", city="x", state=cls.haryana)
        cls.talbros = Party.objects.create(company=cls.company, code="SD00078B", name="TALBROS AUTOMOTIVE COMPONENTS  LIMITED",
                                           registration="URP", address1="x", city="x", state=cls.haryana)
        # TALBROS is DREF_YN in CMC but CMC still keeps its bills (NPB); here it has an open CJ bill (CJ 11506).
        OpenItem.objects.create(company=cls.company, side="R", party=cls.talbros, doc_type="SI", doc_number="CJ/26-27/11506",
                                doc_date=date(2026, 12, 10), due_date=date(2026, 12, 10), amount=D("84706.34"))
        b2 = NumberSeries.objects.create(company=cls.company, financial_year=cls.fy, doc_type=DocType.JOURNAL_VOUCHER, code="B2",
                                         name="Bank / journal vouchers (CMC B2)", prefix="B2/26-27/")
        ag = NumberSeries.objects.create(company=cls.company, financial_year=cls.fy, doc_type=DocType.SALES_INVOICE, code="AG",
                                         name="Domestic sale (CMC AG)", prefix="AG/26-27/")
        cls.b2, cls.ag = b2, ag
        cls.dry = run("load_cmc_account_flags", "--dry-run")
        cls.out = run("load_cmc_account_flags")

    def group(self, name):
        return AccountGroup.objects.get(company=self.company, name=name)

    def test_dry_run_writes_nothing_and_counts(self):
        self.assertIn("Dry run: nothing written.", self.dry)
        self.assertIn("groups updated: 13", self.out)
        self.assertIn("CMC groups folded into another app group (no code of their own): 12", self.out)
        self.assertIn("schedule codes skipped (CMC placeholder text): 1", self.out)

    def test_group_codes_and_party_numbering(self):
        debtors, creditors, fixed, cash = (self.group(n) for n in ("Sundry Debtors", "Sundry Creditors", "Fixed Assets", "Cash-in-hand"))
        self.assertEqual((debtors.code, debtors.code_prefix, debtors.code_digits, debtors.code_typed), ("SD01", "SD01", 4, False))
        self.assertEqual((creditors.code, creditors.code_prefix, creditors.code_digits, creditors.code_typed), ("SC01", "SC", 4, False))
        self.assertEqual((fixed.code, fixed.code_typed, fixed.schedule), ("FAS", True, ""))  # SCH_CODE is placeholder text
        self.assertEqual((cash.code, cash.code_digits), ("CH01", 0))
        self.assertTrue(debtors.numbers_codes)
        self.assertFalse(fixed.numbers_codes)

    def test_not_billwise_and_depreciation_flags(self):
        self.assertFalse(self.samvardhana.ledger.__class__.objects.get(pk=self.samvardhana.ledger_id).billwise)
        self.assertTrue(LedgerAccount.objects.get(pk=self.talbros.ledger_id).billwise)  # has open bills: kept
        self.assertIn("DREF_YN parties with open bills kept bill-wise: 1", self.out)
        software = LedgerAccount.objects.get(company=self.company, code="C001")
        self.assertEqual((software.name, software.group.name, software.depreciable, software.depreciation_rate, software.billwise),
                         ("COMPUTER SOFTWARE", "Fixed Assets", True, D("40.00"), False))
        building = LedgerAccount.objects.get(company=self.company, code="FASB02")
        self.assertEqual((building.depreciable, building.depreciation_rate, building.billwise), (True, D("10.00"), True))
        self.assertIn("fixed-asset ledgers created: 3", self.out)
        self.assertIn("flagged CMC ledgers not in the app: 2", self.out)  # BANS001, SD00096

    def test_series_book_and_entry_mode(self):
        self.ag.refresh_from_db()
        self.b2.refresh_from_db()
        self.assertEqual(self.ag.book_ledger, self.sales)  # SA01S005 SALE GST = the app's sales ledger
        self.assertEqual(self.b2.entry_mode, "D")
        self.assertIn("series B1 (BA01S008): not in the app", self.out)
        self.assertIn("series B5 (AXISODA01): not in the app", self.out)

    def test_second_run_changes_nothing(self):
        out = run("load_cmc_account_flags")
        self.assertIn("groups already set: 13", out)
        self.assertNotIn("groups updated", out)
        self.assertNotIn("fixed-asset ledgers created", out)

    def test_include_open_flags_talbros(self):
        out = run("load_cmc_account_flags", "--include-open")
        self.assertNotIn("kept bill-wise", out)
        self.assertFalse(LedgerAccount.objects.get(pk=self.talbros.ledger_id).billwise)


# ---------------------------------------------------------------- SYS-07 party code numbering


class PartyCodeTests(P4Base):
    def setUp(self):
        super().setUp()
        AccountGroup.objects.filter(company=self.company, name="Sundry Debtors").update(code="SD01", code_prefix="SD01", code_digits=4)
        AccountGroup.objects.filter(company=self.company, name="Sundry Creditors").update(code="SC01", code_prefix="SC", code_digits=4)

    def new(self, party_type, code=""):
        return self.client.post("/api/masters/parties/", {"code": code, "name": f"New {party_type}", "party_type": party_type,
                                                          "registration": "URP", "address1": "Bawal", "city": "Rewari",
                                                          "state": self.haryana.pk}, format="json")

    def test_next_code_follows_cmc(self):
        # CMC's last SD01 code is SD011112 (9-Dec-2026); other SD codes (SD00078B, SD98188) are not prefix + 4 digits.
        for code in ("SD011111", "SD011112", "SD00078B", "SD98188"):
            self.party(code, code)
        self.assertEqual(self._ok(self.client.get("/api/masters/parties/next-code/?party_type=C"))["code"], "SD011113")
        self.assertEqual(self._ok(self.new("C"), 201)["code"], "SD011113")
        self.assertEqual(self._ok(self.new("C"), 201)["code"], "SD011114")
        # Suppliers: SC + 4 digits (SC0626, SC9766 in CMC); 5-digit SC06846 is not counted.
        for code in ("SC0626", "SC9766", "SC06846"):
            self.party(code, code, "S")
        self.assertEqual(self._ok(self.new("S"), 201)["code"], "SC9767")

    def test_typed_code_kept_and_typed_groups_need_one(self):
        self.assertEqual(self._ok(self.new("C", "MYCODE"), 201)["code"], "MYCODE")
        AccountGroup.objects.filter(company=self.company, name="Sundry Debtors").update(code_typed=True)
        res = self.new("C")
        self.assertEqual(res.status_code, 400)
        self.assertIn("code", res.data)
        self.assertEqual(self._ok(self.client.get("/api/masters/parties/next-code/?party_type=C"))["code"], "")

    def test_group_screen_saves_numbering(self):
        g = AccountGroup.objects.get(company=self.company, name="Indirect Expenses")
        data = self._ok(self.client.patch(f"/api/accounts/account-groups/{g.pk}/", {"code": "ie01", "code_prefix": "ie", "code_digits": 3},
                                          format="json"))
        self.assertEqual((data["code"], data["code_prefix"], data["code_digits"]), ("IE01", "IE", 3))
        res = self.client.patch(f"/api/accounts/account-groups/{g.pk}/", {"code": "SD01"}, format="json")
        self.assertEqual(res.status_code, 400)


# ---------------------------------------------------------------- ACC-04 not bill-wise


class NotBillwiseTests(P4Base):
    def setUp(self):
        super().setUp()
        self.kept = self.party("SD00001", "Bill-wise customer")
        self.flat = self.party("SD000046", "SAMVARDHANA MOTHERSON AUTO COMPONENT PVT. LTD")
        LedgerAccount.objects.filter(pk=self.flat.ledger_id).update(billwise=False)
        self.flat.ledger.refresh_from_db()
        self.bill(self.kept, D("1000"), "T/1")
        self.flat_bill = self.bill(self.flat, D("2000"), "T/2")

    def test_left_out_of_outstanding_and_ageing(self):
        rows = self._ok(self.client.get("/api/accounts/outstanding/"))
        rows = rows["results"] if isinstance(rows, dict) else rows
        self.assertEqual({r["party"] for r in rows if r["party"] in (self.kept.pk, self.flat.pk)}, {self.kept.pk})
        ageing = self._ok(self.client.get("/api/accounts/outstanding/ageing/"))
        self.assertNotIn(self.flat.pk, [r["party"] for r in ageing])
        self.assertIn(self.kept.pk, [r["party"] for r in ageing])

    def test_voucher_asks_no_bills_and_keeps_no_advance(self):
        bills = self._ok(self.client.get(f"/api/accounts/party-bills/?ledger={self.flat.ledger_id}"))
        self.assertEqual((bills["party"]["billwise"], bills["bills"]), (False, []))
        series = NumberSeries.objects.get(company=self.company, doc_type="BV", financial_year=self.fy)
        body = {"series": series.pk, "kind": "B", "date": timezone.localdate().isoformat(), "book": self.bank.pk, "mode": "NEFT",
                "lines": [{"account": self.flat.ledger_id, "debit": "0", "credit": "2000",
                           "allocations": [{"open_item": self.flat_bill.pk, "amount": "2000"}]}]}
        v = self._ok(self.client.post("/api/accounts/account-vouchers/", body, format="json"), 400)
        self.assertIn("not kept bill by bill", str(v))
        body["lines"][0]["allocations"] = []
        v = self._ok(self.client.post("/api/accounts/account-vouchers/", body, format="json"), 201)
        v = self._ok(self.client.post(f"/api/accounts/account-vouchers/{v['id']}/post/"))
        self.assertIsNone(v["lines"][0]["on_account_amount"])
        self.assertFalse(OpenItem.objects.filter(party=self.flat, doc_type="OA").exists())


# ---------------------------------------------------------------- ACC-09 particulars


class ParticularsTests(P4Base):
    def test_other_side_as_cmc_fills_vdata_particular(self):
        talbros = self.party("SD00078B", "TALBROS AUTOMOTIVE COMPONENTS  LIMITED")
        sunrays = self.party("SD00096", "SUNRAYS ENGINEERS LIMITED.", "B")
        # CMC CJ 11506 (VMID 43821, 10-Dec-2026): party Dr 84,706.34; SALE GST Cr 71,785.04; CGST / SGST Cr 6,460.65 each.
        create_voucher(company=self.company, financial_year=self.fy, voucher_type="SAL", number="CJ/26-27/11506",
                       date=date(2026, 12, 10), narration="CJ 11506",
                       lines=[(talbros.ledger, D("84706.34"), 0, ""), (self.sales, 0, D("71785.04"), ""),
                              (self.ocgst, 0, D("6460.65"), ""), (self.osgst, 0, D("6460.65"), "")])
        # CMC S1/16 (VMID 43522, 31-Jul-2026): supplier Cr 5,204; CGST / SGST input Dr 396.90 each; PURCHASE Dr 4,410.20.
        create_voucher(company=self.company, financial_year=self.fy, voucher_type="PUR", number="S1/26-27/07/16",
                       date=date(2026, 7, 31), narration="S1 16",
                       lines=[(sunrays.ledger, 0, D("5204.00"), ""), (self.icgst, D("396.90"), 0, ""),
                              (self.isgst, D("396.90"), 0, ""), (self.purchase, D("4410.20"), 0, "")])
        row = self._ok(self.client.get(f"/api/accounts/ledgers/{talbros.ledger_id}/statement/?from=2026-04-01"))["rows"][0]
        self.assertEqual(row["particulars"], self.sales.name)  # CMC: SALE GST
        row = self._ok(self.client.get(f"/api/accounts/ledgers/{self.ocgst.pk}/statement/?from=2026-04-01"))["rows"][0]
        self.assertEqual(row["particulars"], "TALBROS AUTOMOTIVE COMPONENTS  LIMITED")
        row = self._ok(self.client.get(f"/api/accounts/ledgers/{sunrays.ledger_id}/statement/?from=2026-04-01"))["rows"][0]
        self.assertEqual(row["particulars"], self.purchase.name)  # CMC: PURCHASE SGST & CGST
        row = self._ok(self.client.get(f"/api/accounts/ledgers/{self.icgst.pk}/statement/?from=2026-04-01"))["rows"][0]
        self.assertEqual(row["particulars"], "SUNRAYS ENGINEERS LIMITED.")

    def test_one_sided_voucher_shows_as_per_details(self):
        # CMC B2 276 (VMID 35118) was pushed one-sided; a voucher with no line on the other side shows 'As per details'.
        from apps.accounts.models import Voucher, VoucherLine

        v = Voucher.objects.create(company=self.company, financial_year=self.fy, voucher_type="JRN", number="B2/26-27/06/276",
                                   date=date(2026, 6, 30))
        VoucherLine.objects.create(voucher=v, account=self.bank, debit=D("219041"))
        row = self._ok(self.client.get(f"/api/accounts/ledgers/{self.bank.pk}/statement/?from=2026-04-01"))["rows"]
        self.assertEqual([r["particulars"] for r in row if r["number"] == "B2/26-27/06/276"], ["As per details"])


# ---------------------------------------------------------------- ACC-07 balance sheet by schedule


class ScheduleTests(P4Base):
    def test_balance_sheet_orders_and_labels_by_schedule(self):
        AccountGroup.objects.filter(company=self.company, name="Bank Accounts").update(schedule="Cash and cash equivalents", schedule_order=20)
        AccountGroup.objects.filter(company=self.company, name="Cash-in-hand").update(schedule="Cash and cash equivalents", schedule_order=20)
        AccountGroup.objects.filter(company=self.company, name="Sundry Debtors").update(schedule="Trade receivables", schedule_order=10)
        customer = self.party("SD00001", "Customer")
        self.bill(customer, D("5000"), "T/9")
        data = self._ok(self.client.get("/api/accounts/reports/balance-sheet/?as_on=2027-03-31"))
        names = [g["group"] for g in data["assets"]]
        self.assertEqual(names[:2], ["Trade receivables", "Cash and cash equivalents"])
        cash_eq = next(g for g in data["assets"] if g["group"] == "Cash and cash equivalents")
        self.assertEqual(D(cash_eq["total"]), sum(D(l["amount"]) for l in cash_eq["ledgers"]))
        self.assertIn("Demo Bank Current A/c (placeholder)", [l["name"] for l in cash_eq["ledgers"]])


# ---------------------------------------------------------------- ACC-06 depreciation


class DepreciationTests(P4Base):
    def setUp(self):
        super().setUp()
        fixed = AccountGroup.objects.get(company=self.company, name="Fixed Assets")
        # CMC ledger C001 COMPUTER SOFTWARE, DEP_YN 1, DEP_RATE 40 (no entries in CMC, so the amounts are made up).
        self.software = LedgerAccount.objects.create(company=self.company, code="C001", name="COMPUTER SOFTWARE", group=fixed,
                                                     opening_balance=D("100000"), depreciable=True, depreciation_rate=D("40"))
        self.blower = LedgerAccount.objects.create(company=self.company, code="FASA01", name="AIR BLOWER", group=fixed,
                                                   depreciable=True, depreciation_rate=D("10"))
        for when, account, dr, cr in ((date(2026, 5, 10), self.software, D("50000"), 0), (date(2026, 12, 1), self.software, D("20000"), 0),
                                      (date(2026, 8, 1), self.software, 0, D("10000")), (date(2026, 10, 3), self.blower, D("30000"), 0),
                                      (date(2026, 10, 4), self.blower, D("30000"), 0)):
            create_voucher(company=self.company, financial_year=self.fy, voucher_type="JRN", number=f"T/{when}", date=when, narration="asset",
                           lines=[(account, dr, cr, ""), (self.bank, cr, dr, "")])

    def test_wdv_with_half_rate_under_180_days(self):
        self.assertEqual(depreciation.days_in_use(date(2026, 10, 3), self.fy), 180)
        data = self._ok(self.client.get(f"/api/accounts/reports/depreciation/?year={self.fy.pk}"))
        rows = {r["code"]: r for r in data["rows"]}
        sw = rows["C001"]
        # (1,00,000 + 50,000 - 10,000) x 40% + 20,000 (in use 121 days) x 20% = 56,000 + 4,000
        self.assertEqual((D(sw["opening"]), D(sw["additions_full"]), D(sw["additions_half"]), D(sw["disposals"]), D(sw["depreciation"]),
                          D(sw["closing"])), (D("100000"), D("50000"), D("20000"), D("10000"), D("60000"), D("100000")))
        bl = rows["FASA01"]
        # 3-Oct is in use 180 days (full 10%), 4-Oct 179 days (half): 3,000 + 1,500
        self.assertEqual((D(bl["additions_full"]), D(bl["additions_half"]), D(bl["depreciation"])), (D("30000"), D("30000"), D("4500")))
        self.assertEqual(D(data["totals"]["depreciation"]), D("64500"))

    def test_make_journal_drafts_jv_once(self):
        v = self._ok(self.client.post("/api/accounts/reports/depreciation/journal/", {"year": self.fy.pk}, format="json"), 201)
        voucher = AccountVoucher.objects.get(pk=v["id"])
        self.assertEqual((voucher.kind, voucher.status, voucher.date), ("J", "D", date(2027, 3, 31)))
        lines = [(l.account.code, l.debit, l.credit) for l in voucher.lines.select_related("account")]
        self.assertEqual(lines, [("DEPRECIATION", D("64500"), D("0")), ("C001", D("0"), D("60000")), ("FASA01", D("0"), D("4500"))])
        self._ok(self.client.post("/api/accounts/reports/depreciation/journal/", {"year": self.fy.pk}, format="json"), 400)
        # Posted, the schedule reads the same (the year's own journal is left out) and shows the journal.
        from apps.accounts.vouchers import post_account_voucher

        AccountVoucher.objects.filter(pk=voucher.pk).update(date=date(2026, 12, 15))  # a year-end date is in the future here
        post_account_voucher(voucher)
        data = self._ok(self.client.get(f"/api/accounts/reports/depreciation/?year={self.fy.pk}"))
        self.assertEqual(D(data["totals"]["depreciation"]), D("64500"))
        self.assertEqual(data["journal"]["status"], "P")
        self.assertEqual(self.software.balance(), D("100000"))


# ---------------------------------------------------------------- SYS-02 series book ledger and entry mode


class SeriesBookTests(P4Base):
    def setUp(self):
        super().setUp()
        self.series = NumberSeries.objects.get(company=self.company, doc_type="BV", financial_year=self.fy)
        bank_group = AccountGroup.objects.get(company=self.company, name="Bank Accounts")
        self.sbi = LedgerAccount.objects.create(company=self.company, code="BA01S008", name="STATE BANK OF INDIA 41975336888 CURRUNT A/C",
                                                group=bank_group, opening_balance=D("100000"))
        self.customer = self.party("SD00001", "Customer")

    def body(self, lines, book=None):
        return {"series": self.series.pk, "kind": "B", "date": timezone.localdate().isoformat(), "book": (book or self.bank).pk,
                "mode": "NEFT", "lines": lines}

    def test_series_book_is_used_and_locked(self):
        NumberSeries.objects.filter(pk=self.series.pk).update(book_ledger=self.sbi)
        data = self._ok(self.client.get(f"/api/number-series/{self.series.pk}/"))
        self.assertEqual(data["book_ledger_name"], self.sbi.name)
        v = self._ok(self.client.post("/api/accounts/account-vouchers/", self.body(
            [{"account": self.customer.ledger_id, "debit": "0", "credit": "500"}], book=self.bank), format="json"), 201)
        self.assertEqual(v["book"], self.sbi.pk)  # the series' bank, whatever the screen sent
        AccountVoucher.objects.filter(pk=v["id"]).update(book=self.bank)
        res = self.client.post(f"/api/accounts/account-vouchers/{v['id']}/post/")
        self.assertEqual(res.status_code, 400)
        self.assertIn("always uses", str(res.data))

    def test_double_entry_takes_both_sides(self):
        NumberSeries.objects.filter(pk=self.series.pk).update(entry_mode="D")
        lines = [{"account": self.bank.pk, "debit": "500", "credit": "0"}, {"account": self.customer.ledger_id, "debit": "0", "credit": "500"}]
        v = self._ok(self.client.post("/api/accounts/account-vouchers/", self.body(lines), format="json"), 201)
        self.assertEqual([l["account"] for l in v["lines"]], [self.customer.ledger_id])
        v = self._ok(self.client.post(f"/api/accounts/account-vouchers/{v['id']}/post/"))
        self.assertEqual({(g["code"], g["debit"], g["credit"]) for g in v["gl_lines"]},
                         {("BANK01", "500.00", "0.00"), (self.customer.ledger.code, "0.00", "500.00")})
        lines[0]["debit"] = "400"
        res = self.client.post("/api/accounts/account-vouchers/", self.body(lines), format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("does not balance", str(res.data))

    def test_new_year_copies_book_and_mode(self):
        from apps.core.years import start_next_year

        NumberSeries.objects.filter(pk=self.series.pk).update(book_ledger=self.sbi, entry_mode="D")
        fy, _, _ = start_next_year(self.company)
        twin = NumberSeries.objects.get(company=self.company, financial_year=fy, doc_type="BV", code=self.series.code)
        self.assertEqual((twin.book_ledger, twin.entry_mode), (self.sbi, "D"))


# ---------------------------------------------------------------- ACC-08 purchase order line close, credit days


class PurchaseOrderLineTests(P4Base):
    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        c = cls.company
        cls.supplier = Party.objects.get(company=c, code="SC0001")
        Party.objects.filter(pk=cls.supplier.pk).update(credit_days=45)
        cls.rms = Location.objects.get(company=c, code="RMS")
        base = Item.objects.get(company=c, code="RM-CSF")
        cls.items = {code: Item.objects.create(company=c, code=code, name=code, uom=base.uom, hsn=base.hsn, item_type="RM")
                     for code in ("RWS0737", "RWS0740", "RWS0668")}

    def order(self, items, **extra):
        series = NumberSeries.objects.get(company=self.company, doc_type="PO")
        body = {"series": series.pk, "date": "2026-10-01", "po_type": "P", "party": self.supplier.pk, "valid_upto": "2027-03-31",
                "lines": [{"item": self.items[i].pk, "qty": "10", "rate": "100"} for i in items], **extra}
        order = self._ok(self.client.post("/api/purchase/orders/", body, format="json"), 201)
        return self._ok(self.client.post(f"/api/purchase/orders/{order['id']}/authorise/"))

    def pending(self):
        return [r["po_line"] for r in self._ok(self.client.get(f"/api/purchase/orders/pending-lines/?party={self.supplier.pk}"))]

    def test_close_one_line_then_the_last(self):
        o = self.order(["RWS0737", "RWS0740"])
        first, second = (l["id"] for l in o["lines"])
        self.assertEqual(o["credit_days"], 45)  # from the supplier
        o = self._ok(self.client.post(f"/api/purchase/orders/{o['id']}/close-line/", {"line": first, "reason": "Short supply"}, format="json"))
        self.assertEqual(o["status"], "A")
        self.assertTrue(o["lines"][0]["is_closed"])
        self.assertEqual(o["lines"][0]["close_reason"], "Short supply")
        self.assertNotIn(first, self.pending())
        self.assertIn(second, self.pending())
        mr = NumberSeries.objects.get(company=self.company, doc_type="MR")
        res = self.client.post("/api/purchase/receipts/", {"series": mr.pk, "date": "2026-10-05", "party": self.supplier.pk,
                               "lines": [{"po_line": first, "received_qty": "1", "location": self.rms.pk}]}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("closed", str(res.data))
        o = self._ok(self.client.post(f"/api/purchase/orders/{o['id']}/close-line/", {"line": second}, format="json"))
        self.assertEqual(o["status"], "C")
        o = self._ok(self.client.post(f"/api/purchase/orders/{o['id']}/reopen-line/", {"line": second}, format="json"))
        self.assertEqual(o["status"], "A")
        self.assertIn(second, self.pending())

    def test_credit_days_printed_with_payment_terms(self):
        o = self.order(["RWS0737"], payment_terms="Against bill", credit_days=90)
        order = PurchaseOrder.objects.get(pk=o["id"])
        self.assertEqual(order.credit_days, 90)
        self.assertEqual(_payment_line(order), "<br/>Payment: Against bill, 90 days credit")
        self.assertEqual(self.client.get(f"/api/purchase/orders/{o['id']}/pdf/").status_code, 200)

    def test_cmc_load_sets_credit_days_and_closed_lines(self):
        # CMC PO 97 (RWS0737, 90 days credit), 94 (RWS0740) and 116 (RWS0668): one line each, closed in CMC (E_YN 1).
        ids = {}
        for poid, item in ((97, "RWS0737"), (94, "RWS0740"), (116, "RWS0668")):
            ids[poid] = self.order([item], remarks=f"CMC PO {poid}", credit_days=0)["id"]
        PurchaseOrder.objects.filter(pk=ids[116]).update(status="C", cancel_reason="Closed short")
        dry = run("load_cmc_po_extras", "--dry-run")
        self.assertIn("Dry run", dry)
        self.assertFalse(PurchaseOrderLine.objects.filter(is_closed=True).exists())
        out = run("load_cmc_po_extras")
        self.assertIn("CMC orders not in the app: 1", out)  # POID 28
        self.assertIn("orders with credit days: 1", out)
        self.assertIn("closed CMC lines matched: 3", out)
        self.assertIn("orders closed (every line closed): 2", out)
        self.assertEqual(PurchaseOrder.objects.get(pk=ids[97]).credit_days, 90)
        self.assertIsNone(PurchaseOrder.objects.get(pk=ids[94]).credit_days)
        self.assertEqual(PurchaseOrder.objects.get(pk=ids[97]).status, "C")
        self.assertEqual(PurchaseOrderLine.objects.filter(order_id__in=ids.values(), is_closed=True).count(), 3)
        again = run("load_cmc_po_extras")
        self.assertNotIn("lines closed", again)
        self.assertNotIn("orders closed", again)
