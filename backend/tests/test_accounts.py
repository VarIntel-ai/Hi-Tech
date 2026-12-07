"""Cash / bank / journal vouchers, bill-wise adjustment, payment allocation and the books of account."""

from datetime import date, timedelta
from decimal import Decimal as D
from io import StringIO
from xml.etree import ElementTree

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import LedgerAccount, OpenItem, VoucherLine
from apps.accounts.services import create_voucher
from apps.core.models import Company, FinancialYear, NumberSeries
from apps.masters.models import Party

K = LedgerAccount.SystemKey


class AccountsTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        c = cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")
        cls.fy = FinancialYear.objects.get(company=c, name="2026-27")
        cls.customer = Party.objects.get(company=c, code="C002")
        cls.supplier = Party.objects.get(company=c, code="SC0001")
        cls.bank = LedgerAccount.objects.get(company=c, code="BANK01")
        cls.cash = LedgerAccount.objects.get(company=c, system_key=K.CASH)
        cls.sales = LedgerAccount.objects.get(company=c, system_key=K.SALES)
        cls.purchase = LedgerAccount.objects.get(company=c, system_key=K.PURCHASE)
        cls.salary = LedgerAccount.objects.get(company=c, code="SALARY")
        cls.bank_charges = LedgerAccount.objects.get(company=c, code="BANKCHG")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        self.series = {k: NumberSeries.objects.get(company=self.company, doc_type=t) for k, t in (("C", "CV"), ("B", "BV"), ("J", "JV"))}
        self.today = timezone.localdate()

    # ------------------------------------------------------------ helpers

    def _ok(self, res, code=200):
        self.assertEqual(res.status_code, code, getattr(res, "data", res.content))
        return res.data

    def _bill(self, party, amount, number, side="R", when=date(2026, 11, 1)):
        """A posted sale (or purchase) with its open bill, as the invoice screens would leave it."""
        ledger = party.ledger
        if side == "R":
            lines = [(ledger, amount, 0, ""), (self.sales, 0, amount, "")]
        else:
            lines = [(self.purchase, amount, 0, ""), (ledger, 0, amount, "")]
        create_voucher(company=self.company, financial_year=self.fy, voucher_type="SAL" if side == "R" else "PUR",
                       number=number, date=when, narration=number, lines=lines)
        return OpenItem.objects.create(company=self.company, side=side, party=party, doc_type="IN" if side == "R" else "PB",
                                       doc_number=number, doc_date=when, due_date=when, amount=amount)

    def _voucher(self, kind, lines, book=None, when=None, **extra):
        body = {"series": self.series[kind].pk, "kind": kind, "date": (when or self.today).isoformat(),
                "book": book.pk if book else None, "narration": "test", "lines": lines, **extra}
        return self.client.post("/api/accounts/account-vouchers/", body, format="json")

    def _post(self, v):
        return self._ok(self.client.post(f"/api/accounts/account-vouchers/{v['id']}/post/"))

    def _line(self, account, dr=0, cr=0, allocations=()):
        return {"account": account.pk, "debit": str(dr), "credit": str(cr),
                "allocations": [{"open_item": i.pk, "amount": str(a)} for i, a in allocations]}

    def _refresh(self, item):
        item.refresh_from_db()
        return item

    # ------------------------------------------------------------ receipts

    def test_receipt_against_two_bills_part_and_full(self):
        b1 = self._bill(self.customer, D("10000"), "T/1")
        b2 = self._bill(self.customer, D("5000"), "T/2")
        v = self._ok(self._voucher("B", [self._line(self.customer.ledger, cr=12000, allocations=[(b1, 10000), (b2, 2000)])],
                                   book=self.bank, mode="NEFT", utr_no="UTR1"), 201)
        self.assertEqual(v["status"], "D")
        self.assertEqual(v["number"], "")
        v = self._post(v)
        self.assertEqual(v["status"], "P")
        self.assertTrue(v["number"].startswith("BV/26-27/"))
        self.assertEqual(v["voucher_type"], "Receipt")
        self.assertEqual(self._refresh(b1).outstanding, 0)
        self.assertEqual(self._refresh(b2).outstanding, D("3000"))
        gl = {(l["code"], l["debit"], l["credit"]) for l in v["gl_lines"]}
        self.assertIn(("BANK01", "12000.00", "0.00"), gl)
        self.assertIn((self.customer.ledger.code, "0.00", "12000.00"), gl)

    def test_unadjusted_receipt_is_an_advance_then_allocated(self):
        bill = self._bill(self.customer, D("8000"), "T/3")
        v = self._post(self._ok(self._voucher("C", [self._line(self.customer.ledger, cr=5000)], book=self.cash), 201))
        self.assertEqual(v["lines"][0]["on_account_amount"], "5000.00")
        adv = OpenItem.objects.get(company=self.company, party=self.customer, doc_type="OA", doc_number=v["number"])
        self.assertEqual(adv.amount, D("-5000"))
        # Payment allocation (S7061): set the advance against the bill.
        bills = self._ok(self.client.get(f"/api/accounts/party-bills/?party={self.customer.pk}&side=R"))["bills"]
        self.assertEqual({b["id"] for b in bills} >= {bill.pk, adv.pk}, True)
        bad = self.client.post("/api/accounts/adjustments/", {"party": self.customer.pk, "side": "R", "lines": [
            {"open_item": bill.pk, "amount": "5000"}, {"open_item": adv.pk, "amount": "-4000"}]}, format="json")
        self.assertEqual(bad.status_code, 400)
        adj = self._ok(self.client.post("/api/accounts/adjustments/", {"party": self.customer.pk, "side": "R", "lines": [
            {"open_item": bill.pk, "amount": "5000"}, {"open_item": adv.pk, "amount": "-5000"}]}, format="json"), 201)
        self.assertEqual(self._refresh(bill).outstanding, D("3000"))
        self.assertEqual(self._refresh(adv).outstanding, 0)
        # The advance is used, so the receipt cannot be cancelled until the adjustment is.
        res = self.client.post(f"/api/accounts/account-vouchers/{v['id']}/cancel/", {"reason": "wrong"}, format="json")
        self.assertEqual(res.status_code, 400)
        self._ok(self.client.post(f"/api/accounts/adjustments/{adj['id']}/cancel/"))
        self.assertEqual(self._refresh(bill).outstanding, D("8000"))
        self._ok(self.client.post(f"/api/accounts/account-vouchers/{v['id']}/cancel/", {"reason": "wrong"}, format="json"))
        self.assertTrue(self._refresh(adv).is_cancelled)

    def test_over_allocation_rejected(self):
        bill = self._bill(self.customer, D("1000"), "T/4")
        res = self._voucher("B", [self._line(self.customer.ledger, cr=500, allocations=[(bill, 800)])], book=self.bank)
        self.assertEqual(res.status_code, 400)
        res = self._voucher("B", [self._line(self.customer.ledger, cr=2000, allocations=[(bill, 1500)])], book=self.bank)
        self.assertEqual(res.status_code, 400)

    # ------------------------------------------------------------ payments

    def test_supplier_payment_with_bank_charges_and_cancel(self):
        bill = self._bill(self.supplier, D("38940"), "PB/T/1", side="P")
        v = self._post(self._ok(self._voucher("B", [
            self._line(self.supplier.ledger, dr=38940, allocations=[(bill, 38940)]),
            self._line(self.bank_charges, dr=25),
        ], book=self.bank, mode="CHQ", cheque_no="000123", cheque_date=self.today.isoformat()), 201))
        self.assertEqual(v["voucher_type"], "Payment")
        self.assertEqual(v["book_amount"], "-38965.00")
        self.assertEqual(self._refresh(bill).outstanding, 0)
        self._ok(self.client.post(f"/api/accounts/account-vouchers/{v['id']}/cancel/", {"reason": "cheque bounced"}, format="json"))
        self.assertEqual(self._refresh(bill).outstanding, D("38940"))
        self.assertFalse(VoucherLine.objects.filter(account=self.bank, voucher__is_cancelled=False, credit=D("38965")).exists())

    def test_cash_cannot_go_negative(self):
        res = self._voucher("C", [self._line(self.salary, dr=1_000_000)], book=self.cash)
        v = self._ok(res, 201)
        res = self.client.post(f"/api/accounts/account-vouchers/{v['id']}/post/")
        self.assertEqual(res.status_code, 400)
        self.assertIn("Cash in hand", str(res.data))

    def test_book_rules(self):
        self.assertEqual(self._voucher("C", [self._line(self.salary, dr=10)], book=self.bank).status_code, 400)
        self.assertEqual(self._voucher("B", [self._line(self.salary, dr=10)], book=self.cash).status_code, 400)
        self.assertEqual(self._voucher("B", [self._line(self.bank, dr=10)], book=self.bank).status_code, 400)
        self.assertEqual(self._voucher("B", [self._line(self.salary, dr=10, cr=10)], book=self.bank).status_code, 400)

    def test_contra_cash_deposit(self):
        v = self._post(self._ok(self._voucher("B", [self._line(self.cash, cr=10000)], book=self.bank), 201))
        self.assertEqual(v["voucher_type"], "Contra")

    def test_post_dated_cheque(self):
        later = self.today + timedelta(days=5)
        self.assertEqual(self._voucher("B", [self._line(self.salary, dr=100)], book=self.bank, when=later).status_code, 400)
        self._ok(self._voucher("B", [self._line(self.salary, dr=100)], book=self.bank, when=later, is_pdc=True), 201)
        self.assertEqual(self._voucher("C", [self._line(self.salary, dr=100)], book=self.cash, when=later, is_pdc=True).status_code, 400)

    # ------------------------------------------------------------ journals

    def test_journal_must_balance_and_can_settle_bills(self):
        res = self._voucher("J", [self._line(self.salary, dr=100), self._line(self.customer.ledger, cr=90)])
        self.assertEqual(res.status_code, 400)
        bill = self._bill(self.customer, D("590"), "T/5")
        v = self._post(self._ok(self._voucher("J", [
            self._line(self.bank_charges, dr=590),  # e.g. a rate difference written off
            self._line(self.customer.ledger, cr=590, allocations=[(bill, 590)]),
        ]), 201))
        self.assertEqual(v["voucher_type"], "Journal")
        self.assertEqual(self._refresh(bill).outstanding, 0)

    def test_posted_voucher_is_locked(self):
        v = self._post(self._ok(self._voucher("B", [self._line(self.salary, dr=100)], book=self.bank), 201))
        res = self.client.patch(f"/api/accounts/account-vouchers/{v['id']}/", {"narration": "x"}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertEqual(self.client.delete(f"/api/accounts/account-vouchers/{v['id']}/").status_code, 400)

    # ------------------------------------------------------------ books

    def test_books_balance_and_reconcile(self):
        bill = self._bill(self.customer, D("11800"), "T/6")
        self._post(self._ok(self._voucher("B", [self._line(self.customer.ledger, cr=11800, allocations=[(bill, 11800)])],
                                          book=self.bank), 201))
        pay = self._post(self._ok(self._voucher("B", [self._line(self.salary, dr=3000)], book=self.bank, mode="CHQ",
                                                cheque_no="7"), 201))
        start, end = "2026-04-01", self.today.isoformat()
        tb = self._ok(self.client.get(f"/api/accounts/reports/trial-balance/?from={start}&to={end}"))["rows"]
        self.assertEqual(sum(D(r["closing"]) for r in tb), 0)
        pl = self._ok(self.client.get(f"/api/accounts/reports/profit-loss/?from={start}&to={end}"))
        self.assertEqual(D(pl["net_profit"]), D(pl["total_income"]) - D(pl["total_expense"]))
        bs = self._ok(self.client.get(f"/api/accounts/reports/balance-sheet/?as_on={end}"))
        self.assertEqual(D(bs["difference"]), 0)
        day = self._ok(self.client.get(f"/api/accounts/reports/day-book/?from={end}&to={end}"))
        self.assertTrue(any(d["number"] == pay["number"] for d in day))

        reco = self._ok(self.client.get(f"/api/accounts/reports/bank-reco/?book={self.bank.pk}&as_on={end}"))
        self.assertEqual(D(reco["book_balance"]), D("500000") + D("11800") - D("3000"))
        self.assertEqual(D(reco["uncleared_payments"]), D("3000"))
        self._ok(self.client.post(f"/api/accounts/account-vouchers/{pay['id']}/clear/", {"cleared_on": end}, format="json"))
        reco = self._ok(self.client.get(f"/api/accounts/reports/bank-reco/?book={self.bank.pk}&as_on={end}"))
        self.assertEqual(D(reco["uncleared_payments"]), 0)
        self.assertEqual(D(reco["bank_balance"]), D(reco["book_balance"]) - D("11800"))

        res = self.client.get(f"/api/accounts/reports/tally-export/?from={start}&to={end}")
        self.assertEqual(res.status_code, 200)
        root = ElementTree.fromstring(res.content)
        vouchers = root.findall(".//VOUCHER")
        self.assertTrue(vouchers)
        for v in vouchers:
            self.assertEqual(sum(D(a.text) for a in v.findall(".//AMOUNT")), 0)

    def test_books_endpoint_and_permissions(self):
        books = self._ok(self.client.get("/api/accounts/books/"))
        self.assertEqual({b["code"] for b in books} >= {"CASH", "BANK01"}, True)
        clerk = get_user_model().objects.get(username="billing")
        c = APIClient()
        c.force_authenticate(clerk)
        c.credentials(HTTP_X_COMPANY=str(self.company.pk))
        v = self._ok(self._voucher("B", [self._line(self.salary, dr=100)], book=self.bank), 201)
        self.assertEqual(c.post(f"/api/accounts/account-vouchers/{v['id']}/post/").status_code, 403)
