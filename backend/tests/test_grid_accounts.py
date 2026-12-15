"""Column filters and heading sort on the cash / bank / journal voucher lists (apps/core/grid.py)."""
from tests import test_accounts


class VoucherGridTests(test_accounts.AccountsTests):
    def test_voucher_filters_and_sort(self):
        got = self._ok(self._voucher("C", [self._line(self.customer.ledger, cr=5000)], book=self.cash, narration="cash in"), 201)
        paid = self._ok(self._voucher("C", [self._line(self.salary, dr=700)], book=self.cash, narration="salary out"), 201)
        url = "/api/accounts/account-vouchers/"

        def ids(**params):
            # Only this test's two vouchers, whatever the demo data holds.
            return [r["id"] for r in self._ok(self.client.get(url, {"kind": "C", "f_narration": "cash in,salary out", **params}))["results"]]

        self.assertEqual(ids(f_received=">0"), [got["id"]])        # into the cash book
        self.assertEqual(ids(f_paid="700"), [paid["id"]])          # out of it
        self.assertEqual(ids(f_accounts=self.salary.name), [paid["id"]])  # through the lines: a sub-query
        self.assertEqual(ids(f_narration="salary"), [paid["id"]])
        self.assertEqual(ids(sort="-received"), [got["id"], paid["id"]])
        self.assertEqual(ids(sort="-paid"), [paid["id"], got["id"]])
        self.assertEqual(ids(sort="amount"), [paid["id"], got["id"]])
        for key in ("number", "date", "book", "narration", "cheque", "amount", "status"):
            self._ok(self.client.get(url, {"sort": key}))


# Borrow the accounts tests' set-up only: their own tests already run in tests.test_accounts.
for _name in dir(test_accounts.AccountsTests):
    if _name.startswith("test_") and _name not in VoucherGridTests.__dict__:
        setattr(VoucherGridTests, _name, None)
