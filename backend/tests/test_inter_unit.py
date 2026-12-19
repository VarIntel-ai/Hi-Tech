"""ACC-03: one unit pays or receives for another unit of the group and settles that unit's bills.

High Tech's CMC case: all 260 bank vouchers in this unit's books were entered in Unit-1 (EL) and pushed across, e.g.
B2 voucher 42952 (23-Nov-2026): Unit-1 received cheque 000636 of Rs 5,94,337.15 from customer SD00171 for this unit's
bills, and this unit booked Dr EL 'HI-TECH ENTERPRISES UNIT -1' / Cr SD00171 against five bills (39,151.28,
47,190.50, ...). Here HT1 plays Unit-1 and HT2 this unit.
"""

from datetime import date
from decimal import Decimal as D
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.db.models import Sum
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import AccountVoucher, LedgerAccount, OpenItem, VoucherLine
from apps.accounts.services import create_voucher
from apps.core.models import Company, CompanyMembership, FinancialYear, NumberSeries
from apps.masters.models import Party


class InterUnitTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.u1 = Company.objects.get(code="HT1")
        cls.u2 = Company.objects.get(code="HT2")
        cls.admin = get_user_model().objects.get(username="admin")
        cls.bank1 = LedgerAccount.objects.get(company=cls.u1, code="BANK01")
        cls.supplier1 = Party.objects.get(company=cls.u1, code="SC0001")
        cls.supplier2 = Party.objects.get(company=cls.u2, code="SC0001")
        cls.customer2 = Party.objects.get(company=cls.u2, code="C002")
        cls.charges1 = LedgerAccount.objects.get(company=cls.u1, code="BANKCHG")
        from apps.accounts.setup import ensure_party_ledger
        for p in (cls.supplier1, cls.supplier2, cls.customer2):
            ensure_party_ledger(p)

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.u1.pk))
        self.series = NumberSeries.objects.get(company=self.u1, doc_type="BV")
        self.today = timezone.localdate()

    def _ok(self, res, code=200):
        self.assertEqual(res.status_code, code, getattr(res, "data", res.content))
        return res.data

    def _bill(self, company, party, amount, number, side):
        fy = FinancialYear.for_date(company, date(2026, 11, 1))
        other = LedgerAccount.system(company, "SALES" if side == "R" else "PURCHASE")
        lines = [(party.ledger, amount, 0, ""), (other, 0, amount, "")] if side == "R" else \
            [(other, amount, 0, ""), (party.ledger, 0, amount, "")]
        create_voucher(company=company, financial_year=fy, voucher_type="SAL" if side == "R" else "PUR", number=number,
                       date=date(2026, 11, 1), narration=number, lines=lines)
        return OpenItem.objects.create(company=company, side=side, party=party, doc_type="IN" if side == "R" else "PB",
                                       doc_number=number, doc_date=date(2026, 11, 1), due_date=date(2026, 11, 1), amount=amount)

    def _line(self, account, dr=0, cr=0, allocations=(), unit=None):
        return {"account": account.pk, "debit": str(dr), "credit": str(cr), "for_company": unit.pk if unit else None,
                "allocations": [{"open_item": i.pk, "amount": str(a)} for i, a in allocations]}

    def _voucher(self, lines, **extra):
        body = {"series": self.series.pk, "kind": "B", "date": self.today.isoformat(), "book": self.bank1.pk,
                "narration": "Chq. No. 000636", "mode": "CHQ", "cheque_no": "000636", "lines": lines, **extra}
        return self.client.post("/api/accounts/account-vouchers/", body, format="json")

    def _post(self, v):
        return self._ok(self.client.post(f"/api/accounts/account-vouchers/{v['id']}/post/"))

    def _balance(self, account):
        t = VoucherLine.objects.filter(account=account, voucher__is_cancelled=False).aggregate(dr=Sum("debit"), cr=Sum("credit"))
        return (t["dr"] or D(0)) - (t["cr"] or D(0))

    def _books_balance(self, company):
        t = VoucherLine.objects.filter(voucher__company=company, voucher__is_cancelled=False).aggregate(dr=Sum("debit"), cr=Sum("credit"))
        return (t["dr"] or D(0)) - (t["cr"] or D(0))

    def _iu(self, company, other):
        return LedgerAccount.objects.get(company=company, inter_unit_company=other)

    def test_unit1_pays_unit2_supplier_and_own_supplier(self):
        bill2 = self._bill(self.u2, self.supplier2, D("39151.28"), "PB2/1", "P")
        bill1 = self._bill(self.u1, self.supplier1, D("1000"), "PB1/1", "P")
        v = self._post(self._ok(self._voucher([
            self._line(self.supplier2.ledger, dr="39151.28", allocations=[(bill2, "39151.28")], unit=self.u2),
            self._line(self.supplier1.ledger, dr="1000", allocations=[(bill1, "1000")]),
            self._line(self.charges1, dr="10"),
        ]), 201))
        bill1.refresh_from_db()
        bill2.refresh_from_db()
        self.assertEqual((bill1.outstanding, bill2.outstanding), (0, 0))
        # Unit-1: Dr Unit-2 inter-unit 39,151.28, Dr own supplier 1,000, Dr charges 10, Cr bank 40,161.28.
        gl = {l["code"]: (D(l["debit"]), D(l["credit"])) for l in v["gl_lines"]}
        self.assertEqual(gl[f"IU-{self.u2.code}"], (D("39151.28"), 0))
        self.assertEqual(gl["BANK01"], (0, D("40161.28")))
        # Unit-2: a posted journal, Dr supplier / Cr Unit-1 inter-unit.
        self.assertEqual(len(v["mirrors"]), 1)
        mirror = AccountVoucher.objects.get(pk=v["mirrors"][0]["id"])
        self.assertEqual((mirror.company, mirror.kind, mirror.status, mirror.mirror_of_id), (self.u2, "J", "P", v["id"]))
        lines = {l.account.code: (l.debit, l.credit) for l in mirror.voucher.lines.select_related("account")}
        self.assertEqual(lines, {self.supplier2.ledger.code: (D("39151.28"), 0), f"IU-{self.u1.code}": (0, D("39151.28"))})
        # Both books balance and the inter-unit ledgers mirror each other.
        self.assertEqual((self._books_balance(self.u1), self._books_balance(self.u2)), (0, 0))
        self.assertEqual(self._balance(self._iu(self.u1, self.u2)), -self._balance(self._iu(self.u2, self.u1)))
        self.assertEqual(self._balance(self.supplier2.ledger), 0)  # the bill credit and the payment
        # Unit-2's journal can only be cancelled with Unit-1's voucher.
        self.client.credentials(HTTP_X_COMPANY=str(self.u2.pk))
        res = self.client.post(f"/api/accounts/account-vouchers/{mirror.pk}/cancel/", {"reason": "x"}, format="json")
        self.assertEqual(res.status_code, 400)
        self.client.credentials(HTTP_X_COMPANY=str(self.u1.pk))
        self._ok(self.client.post(f"/api/accounts/account-vouchers/{v['id']}/cancel/", {"reason": "cheque bounced"}, format="json"))
        bill2.refresh_from_db()
        mirror.refresh_from_db()
        self.assertEqual((bill2.outstanding, mirror.status, mirror.voucher.is_cancelled), (D("39151.28"), "X", True))
        self.assertEqual(self._balance(self._iu(self.u2, self.u1)), 0)

    def test_unit1_receives_for_unit2_customer_with_advance_left(self):
        """CMC 42952: Unit-1 collects a cheque for this unit's customer bills; what is not set against bills stays
        as the customer's advance in this unit."""
        bills = [self._bill(self.u2, self.customer2, D(a), f"IN2/{n}", "R") for n, a in enumerate(("47190.50", "29806.34"))]
        v = self._post(self._ok(self._voucher([
            self._line(self.customer2.ledger, cr="80000", allocations=[(b, b.amount) for b in bills], unit=self.u2),
        ]), 201))
        self.assertEqual(v["voucher_type"], "Receipt")
        for b in bills:
            b.refresh_from_db()
            self.assertEqual(b.outstanding, 0)
        advance = OpenItem.objects.get(source_model="accounts.AccountVoucher", source_id=v["id"])
        self.assertEqual((advance.company, advance.party, advance.amount), (self.u2, self.customer2, D("-3003.16")))
        mirror = AccountVoucher.objects.get(mirror_of_id=v["id"])
        lines = {l.account.code: (l.debit, l.credit) for l in mirror.voucher.lines.select_related("account")}
        self.assertEqual(lines, {self.customer2.ledger.code: (0, D("80000")), f"IU-{self.u1.code}": (D("80000"), 0)})
        self.assertEqual((self._books_balance(self.u1), self._books_balance(self.u2)), (0, 0))

    def test_rules(self):
        bill2 = self._bill(self.u2, self.supplier2, D("500"), "PB2/9", "P")
        # Unit-2's ledger without saying it is for Unit-2.
        self.assertEqual(self._voucher([self._line(self.supplier2.ledger, dr=500)]).status_code, 400)
        # Unit-2's bill on a Unit-1 line.
        self.assertEqual(self._voucher([self._line(self.supplier1.ledger, dr=500, allocations=[(bill2, 500)])]).status_code, 400)
        # Unit-2's bank cannot be a line.
        bank2 = LedgerAccount.objects.get(company=self.u2, code="BANK01")
        self.assertEqual(self._voucher([self._line(bank2, dr=500, unit=self.u2)]).status_code, 400)
        # A user who may not work in Unit-2 cannot pay for it.
        clerk = get_user_model().objects.create_user("clerk1", password="x")
        clerk.user_permissions.set(self.admin.user_permissions.all())
        clerk.is_superuser = False
        clerk.save()
        CompanyMembership.objects.create(user=clerk, company=self.u1)
        from django.contrib.auth.models import Permission
        clerk.user_permissions.set(Permission.objects.filter(content_type__app_label="accounts"))
        self.client.force_authenticate(clerk)
        res = self._voucher([self._line(self.supplier2.ledger, dr=500, allocations=[(bill2, 500)], unit=self.u2)])
        self.assertEqual(res.status_code, 400)
        self.assertIn("access to unit", str(res.data))

    def test_unit2_needs_a_journal_series(self):
        NumberSeries.objects.filter(company=self.u2, doc_type="JV").update(is_active=False)
        bill2 = self._bill(self.u2, self.supplier2, D("500"), "PB2/8", "P")
        v = self._ok(self._voucher([self._line(self.supplier2.ledger, dr=500, allocations=[(bill2, 500)], unit=self.u2)]), 201)
        res = self.client.post(f"/api/accounts/account-vouchers/{v['id']}/post/")
        self.assertEqual(res.status_code, 400)
        self.assertIn("journal voucher series", str(res.data))
        bill2.refresh_from_db()
        self.assertEqual(bill2.settled, 0)  # nothing half-posted
        self.assertEqual(AccountVoucher.objects.get(pk=v["id"]).status, "D")
