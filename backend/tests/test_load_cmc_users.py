"""LOAD-02: CMC user codes -> inactive cmc-* users, and who entered / authorised the loaded documents.

Fixture rows are real CMC rows (EM25, COMP_CD 'EM'): pans codes and names, GEMAS GE-1/25-26 and two PQ-1/26-27
entries on different days, MRMAST JR-1 of 2025-26 and 2026-27 (the second entered by BAWAL, authorised by deepak),
BILLMAS BILLID 1 and 9, GPMAS NG/25-26/1 and 2, POMAST COID 3510 (entered by hariom, authorised by deepak).
"""

import tempfile
from datetime import date, datetime
from io import StringIO

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.management import call_command
from django.test import TestCase
from django.utils import timezone

from apps.core.models import AuditLog, Company, DocumentRevision, FinancialYear, NumberSeries
from apps.gate.models import GateEntry, JobWorkReceipt, NrgpChallan
from apps.masters.models import Location, Party
from apps.sales.models import CustomerOrder, DocStatus, SalesInvoice

User = get_user_model()

PANS = [["USER_CODE", "USER_NAME"], [1, "admin"], [2, "aks"], [3, "vishnu"], [4, "waseem"], [5, "deepak"], [6, "lokesh"],
        [8, "hariom"], [10, "jagbir"], [12, "BAWAL"], [13, "karishma"], [14, "FINANCE"]]
GEMAS = [["GE", 1, "2025-04-01 11:18:28", 5],
         ["PQ", 1, "2026-04-02 10:10:42", 8],
         ["PQ", 1, "2026-04-03 10:57:06", 14],
         ["GE", 2, "2025-04-01 11:26:49", 99]]       # an unknown code is counted, not loaded
MRMAST = [["SR_CODE", "CC_NO", "T_DATE", "USERCODE", "A_YN", "A_USER"],
          ["JR", 1, "2026-04-01", 12, 1, 5],
          ["JR", 1, "2025-04-01", 5, 1, 5],
          ["JR", 13837, "2023-03-17", 5, 1, 5]]       # before the load: not in the app
BILLMAS = [[1, 12], [9, 5], [6, 12]]                  # BILLID 6 is not loaded
GPMAS = [["NG", 1, "2025-04-01", 5], ["NG", 2, "2025-04-01", 12]]
POMAST = [[3510, 8, 5, 1], [3287, 5, "NULL", 1]]


def ist(*args):
    return timezone.make_aware(datetime(*args))


class LoadCmcUsersTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        c = cls.company = Company.objects.get(code="HT1")
        cls.admin = User.objects.get(username="admin")
        cls.meera = User.objects.create_user("meera", password="Meera#2026")  # a real app user
        fy = FinancialYear.objects.filter(company=c).first()
        series = NumberSeries.objects.filter(company=c).first()
        party = Party.objects.filter(company=c).first()
        common = dict(company=c, financial_year=fy, series=series, party=party)
        cls.ge = GateEntry.objects.create(**common, number="GE/25-26/15079", entry_at=ist(2025, 4, 1, 11, 18),
                                          remarks="CMC GE-1/25-26", created_by=cls.admin)
        cls.pq2 = GateEntry.objects.create(**common, number="PQ/26-27/0401", entry_at=ist(2026, 4, 2, 10, 10),
                                           remarks="CMC PQ-1/26-27", created_by=cls.admin)
        cls.pq3 = GateEntry.objects.create(**common, number="PQ/26-27/0404", entry_at=ist(2026, 4, 3, 10, 57),
                                           remarks="CMC PQ-1/26-27", created_by=cls.admin)
        cls.ge2 = GateEntry.objects.create(**common, number="GE/25-26/2", entry_at=ist(2025, 4, 1, 11, 26),
                                           remarks="CMC GE-2/25-26", created_by=cls.admin)
        receipt = dict(common, gate_entry=cls.ge, status=JobWorkReceipt.Status.AUTHORISED, created_by=cls.admin,
                       authorised_by=cls.admin, authorised_at=ist(2026, 12, 1, 12, 0))
        cls.jr25 = JobWorkReceipt.objects.create(**receipt, number="JR/25-26/0001", date=date(2025, 4, 1), remarks="CMC JR-1")
        cls.jr26 = JobWorkReceipt.objects.create(**receipt, number="JR/26-27/0001", date=date(2026, 4, 1), remarks="CMC JR-1")
        cls.jr_app = JobWorkReceipt.objects.create(**receipt, number="JR/26-27/12329", date=date(2026, 12, 15))
        loc = Location.objects.filter(company=c).first()
        cls.bill1 = SalesInvoice.objects.create(**common, number="CJ/25-26/1", date=date(2025, 4, 1), location=loc,
                                                status=DocStatus.POSTED, posted_at=ist(2025, 4, 1, 12, 0),
                                                remarks="Loaded from CMC (BILLID 1)")
        cls.bill9 = SalesInvoice.objects.create(**common, number="CJ/25-26/4", date=date(2025, 4, 1), location=loc,
                                                status=DocStatus.POSTED, posted_at=ist(2025, 4, 1, 12, 0), created_by=cls.meera,
                                                remarks="Loaded from CMC (BILLID 9)")
        cls.ng1 = NrgpChallan.objects.create(**common, number="NG/25-26/1", date=date(2025, 4, 1),
                                             status=NrgpChallan.Status.POSTED, posted_at=ist(2025, 4, 1, 15, 0))
        cls.ng2 = NrgpChallan.objects.create(**common, number="NG/25-26/2", date=date(2025, 4, 1))  # draft in the app
        cls.order = CustomerOrder.objects.filter(company=c).first()
        CustomerOrder.objects.filter(pk=cls.order.pk).update(remarks="CMC order 3510", created_by=None)

    def _write(self, folder, name, rows):
        with open(f"{folder}/{name}", "w") as fh:
            fh.write("\n".join("\t".join(str(v) for v in r) for r in rows) + "\n")

    def _run(self, **opts):
        with tempfile.TemporaryDirectory() as folder:
            for name, rows in [("users.tsv", PANS), ("gate.tsv", GEMAS), ("receipts.tsv", MRMAST), ("bills.tsv", BILLMAS),
                               ("nrgps.tsv", GPMAS), ("orders.tsv", POMAST)]:
                self._write(folder, name, rows)
            out = StringIO()
            call_command("load_cmc_users", dir=folder, company="HT1", stdout=out, **opts)
        return out.getvalue()

    def _who(self, obj, field):
        obj.refresh_from_db()
        user = getattr(obj, field)
        return user.username if user else None

    def test_dry_run_writes_nothing(self):
        out = self._run(dry_run=True)
        self.assertIn("users: created: 11", out)
        self.assertIn("gate.created_by -> cmc-deepak: 1", out)
        self.assertFalse(User.objects.filter(username__startswith="cmc-").exists())
        self.assertEqual(self._who(self.ge, "created_by"), "admin")

    def test_users_are_inactive_without_a_password_and_real_users_are_untouched(self):
        deepak = User.objects.create_user("cmc-deepak", password="Deepak#2026", first_name="Deepak K")
        deepak.groups.add(Group.objects.create(name="Stores"))
        admin_password = self.admin.password
        self._run()
        users = {u.username: u for u in User.objects.filter(username__startswith="cmc-")}
        self.assertEqual(sorted(users), ["cmc-admin", "cmc-aks", "cmc-bawal", "cmc-deepak", "cmc-finance", "cmc-hariom",
                                         "cmc-jagbir", "cmc-karishma", "cmc-lokesh", "cmc-vishnu", "cmc-waseem"])
        vishnu = users["cmc-vishnu"]
        self.assertEqual((vishnu.is_active, vishnu.is_staff, vishnu.is_superuser, vishnu.first_name), (False, False, False, "vishnu"))
        self.assertFalse(vishnu.has_usable_password())
        self.assertEqual(users["cmc-bawal"].first_name, "BAWAL")
        # An existing cmc-deepak is reused as it is: still active, same password and roles.
        deepak.refresh_from_db()
        self.assertTrue(deepak.is_active and deepak.check_password("Deepak#2026"))
        self.assertEqual(list(deepak.groups.values_list("name", flat=True)), ["Stores"])
        self.admin.refresh_from_db()
        self.assertEqual((self.admin.password, self.admin.is_active), (admin_password, True))

    def test_documents_get_cmc_users_and_history_is_untouched(self):
        logs, revisions = AuditLog.objects.count(), DocumentRevision.objects.count()
        stamp = GateEntry.objects.get(pk=self.ge.pk).updated_at
        out = self._run()
        # Gate: USERCODE; the two PQ-1/26-27 entries told apart by their date.
        self.assertEqual(self._who(self.ge, "created_by"), "cmc-deepak")
        self.assertEqual(self._who(self.pq2, "created_by"), "cmc-hariom")
        self.assertEqual(self._who(self.pq3, "created_by"), "cmc-finance")
        self.assertEqual(self._who(self.ge2, "created_by"), "admin")          # code 99 not in pans
        self.assertIn("gate.created_by: unknown CMC user code 99: 1", out)
        # Receipts: entered by USERCODE, authorised by MRMAST.A_USER; matched by number and financial year.
        self.assertEqual((self._who(self.jr26, "created_by"), self._who(self.jr26, "authorised_by")), ("cmc-bawal", "cmc-deepak"))
        self.assertEqual((self._who(self.jr25, "created_by"), self._who(self.jr25, "authorised_by")), ("cmc-deepak", "cmc-deepak"))
        self.assertEqual(self._who(self.jr_app, "created_by"), "admin")      # made in the app: not a CMC row
        self.assertIn("receipts: CMC rows not in the app: 1", out)
        # Bills: created_by and posted_by = USERCODE; a bill someone saved in the app keeps its user.
        self.assertEqual((self._who(self.bill1, "created_by"), self._who(self.bill1, "posted_by")), ("cmc-bawal", "cmc-bawal"))
        self.assertEqual((self._who(self.bill9, "created_by"), self._who(self.bill9, "posted_by")), ("meera", "cmc-deepak"))
        self.assertIn("bills.created_by: kept (saved by an app user): 1", out)
        # NRGP: posted_by only when the challan is posted in the app.
        self.assertEqual((self._who(self.ng1, "created_by"), self._who(self.ng1, "posted_by")), ("cmc-deepak", "cmc-deepak"))
        self.assertEqual((self._who(self.ng2, "created_by"), self._who(self.ng2, "posted_by")), ("cmc-bawal", None))
        # Orders: USERCODE; AUTH_USER is counted only (no field on the app's order).
        self.assertEqual(self._who(self.order, "created_by"), "cmc-hariom")
        self.assertIn("orders: authorised in CMC (AUTH_USER, no app field): 1", out)
        self.assertIn("orders: CMC rows not in the app: 1", out)
        # No history written, timestamps kept.
        self.assertEqual((AuditLog.objects.count(), DocumentRevision.objects.count()), (logs, revisions))
        self.assertEqual(GateEntry.objects.get(pk=self.ge.pk).updated_at, stamp)

    def test_second_run_changes_nothing(self):
        self._run()
        again = self._run()
        self.assertNotIn(": set:", again)
        self.assertIn("users: reused (left as they are): 11", again)
        self.assertIn("gate.created_by: already set: 3", again)
        self.assertIn("receipts.authorised_by: already set: 2", again)
