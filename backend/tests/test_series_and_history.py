"""SYS-01: number series that start again every month or day (CMC SERIES.YMD = M / D), and
SYS-03 / SYS-04: a full copy of each document, header and lines, on every action, plus authorise / approve entries."""

import random
import threading
import time
from datetime import date

from django.core.exceptions import ValidationError
from django.db import OperationalError, close_old_connections, connection, transaction
from django.test import TestCase, TransactionTestCase

from apps.core import audit
from apps.core.models import AuditLog, Company, DocumentRevision, FinancialYear, NumberSeries, NumberSeriesCounter, State

from . import test_gate


def _company(code="SR1"):
    state = State.objects.get_or_create(code="06", defaults={"name": "Haryana"})[0]
    company = Company.objects.create(code=code, name="Series test", address1="Plot 1", city="Bawal", state=state, pincode="123501")
    fy = FinancialYear.objects.create(company=company, name="2026-27", start_date=date(2026, 4, 1), end_date=date(2027, 3, 31))
    return company, fy


class ResetPeriodTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.company, cls.fy = _company()

    def _series(self, code, reset, prefix=None, doc_type="PB"):
        return NumberSeries.objects.create(company=self.company, financial_year=self.fy, doc_type=doc_type, code=code,
                                           name=code, prefix=prefix if prefix is not None else f"{code}/", reset_period=reset)

    def test_yearly_series_numbers_as_before(self):
        s = self._series("PV", "Y")
        with transaction.atomic():
            got = [NumberSeries.allocate(s.pk, date(2026, m, 1)) for m in (5, 6, 6)]
        self.assertEqual(got, ["PV/0001", "PV/0002", "PV/0003"])
        s.refresh_from_db()
        self.assertEqual(s.next_number, 4)
        self.assertFalse(NumberSeriesCounter.objects.filter(series=s).exists())
        # Callers that do not pass a date still work for a yearly series.
        with transaction.atomic():
            self.assertEqual(NumberSeries.allocate(s.pk), "PV/0004")

    def test_monthly_series_restarts_each_month_like_cmc_p4(self):
        # CMC P4 purchase vouchers (Bawal): 1-103 in May-26, then 1-94 in Jun-26.
        s = self._series("P4", "M")
        with transaction.atomic():
            may = [NumberSeries.allocate(s.pk, date(2026, 5, 1 + i % 31)) for i in range(103)]
            june = [NumberSeries.allocate(s.pk, date(2026, 6, 17)) for _ in range(94)]
        self.assertEqual((may[0], may[-1]), ("P4/05/0001", "P4/05/0103"))
        self.assertEqual((june[0], june[-1]), ("P4/06/0001", "P4/06/0094"))
        self.assertEqual(len(set(may + june)), 197)  # unique within the year
        counters = dict(NumberSeriesCounter.objects.filter(series=s).values_list("period_start", "next_number"))
        self.assertEqual(counters, {date(2026, 5, 1): 104, date(2026, 6, 1): 95})
        s.refresh_from_db()
        self.assertEqual(s.next_number, 1)  # the yearly counter is not touched

    def test_back_dated_document_takes_its_own_months_number(self):
        s = self._series("S1", "M")
        with transaction.atomic():
            self.assertEqual(NumberSeries.allocate(s.pk, date(2026, 6, 2)), "S1/06/0001")
            self.assertEqual(NumberSeries.allocate(s.pk, date(2026, 5, 30)), "S1/05/0001")
            self.assertEqual(NumberSeries.allocate(s.pk, date(2026, 6, 3)), "S1/06/0002")

    def test_daily_series_restarts_each_day_like_cmc_p3(self):
        s = self._series("P3", "D")
        with transaction.atomic():
            got = [NumberSeries.allocate(s.pk, d) for d in (date(2026, 5, 5), date(2026, 5, 5), date(2026, 5, 8), date(2026, 5, 22))]
        self.assertEqual(got, ["P3/0505/0001", "P3/0505/0002", "P3/0805/0001", "P3/2205/0001"])

    def test_monthly_series_needs_the_document_date(self):
        s = self._series("P1", "M")
        with transaction.atomic(), self.assertRaises(ValidationError):
            NumberSeries.allocate(s.pk)

    def test_number_longer_than_16_characters_is_refused(self):
        s = self._series("LG", "D", prefix="LONGPREFIX/")
        with self.assertRaises(ValidationError):
            s.full_clean()

    def test_preview_shows_the_period(self):
        s = self._series("P2", "M")
        self.assertTrue(s.format(1, date(2026, 7, 9)).startswith("P2/07/"))
        self.assertEqual(s.next_for(date(2026, 7, 9)), 1)
        with transaction.atomic():
            NumberSeries.allocate(s.pk, date(2026, 7, 9))
        self.assertEqual(s.next_for(date(2026, 7, 20)), 2)
        self.assertEqual(s.next_for(date(2026, 8, 1)), 1)


class ConcurrentAllocationTests(TransactionTestCase):
    """Many people saving at the same moment never get the same number (the series row is locked)."""

    def _run(self, series, on_date, workers=8, each=5):
        numbers, errors = [], []

        def work():
            try:
                for _ in range(each):
                    for attempt in range(2000):
                        try:
                            with transaction.atomic():
                                numbers.append(NumberSeries.allocate(series.pk, on_date))
                            break
                        except OperationalError:  # SQLite only: the file is busy, try again (Postgres waits on the lock)
                            if attempt == 1999:
                                raise
                            time.sleep(random.uniform(0.001, 0.01))
            except Exception as exc:  # pragma: no cover - reported below
                errors.append(exc)
            finally:
                close_old_connections()
                connection.close()

        threads = [threading.Thread(target=work) for _ in range(workers)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(errors, [])
        return numbers

    def test_monthly_counter_hands_out_each_number_once(self):
        company, fy = _company("SR2")
        s = NumberSeries.objects.create(company=company, financial_year=fy, doc_type="JV", code="JV", name="JV", prefix="JV/", reset_period="M")
        numbers = self._run(s, date(2026, 6, 10))
        self.assertEqual(sorted(numbers), [f"JV/06/{n:04d}" for n in range(1, 41)])
        self.assertEqual(NumberSeriesCounter.objects.get(series=s).next_number, 41)

    def test_yearly_counter_hands_out_each_number_once(self):
        company, fy = _company("SR3")
        s = NumberSeries.objects.create(company=company, financial_year=fy, doc_type="JV", code="JY", name="JY", prefix="JY/")
        numbers = self._run(s, date(2026, 6, 10))
        self.assertEqual(sorted(numbers), [f"JY/{n:04d}" for n in range(1, 41)])


class DocumentHistoryTests(TestCase):
    """Every add / edit / post / cancel / delete of a document keeps a full copy with its lines (CMC VMAS_LOG/VDATA_LOG)."""

    setUpTestData = test_gate.GateFlowTests.__dict__["setUpTestData"]
    _gate_entry = test_gate.GateFlowTests._gate_entry
    _receipt = test_gate.GateFlowTests._receipt

    def setUp(self):
        test_gate.GateFlowTests.setUp(self)
        self.ng_series = NumberSeries.objects.get(company=self.company, doc_type="NG")
        self.receipt = self._receipt(self._gate_entry())
        self.plate_line = self.receipt["lines"][0]["id"]

    def _body(self, qty, remarks=""):
        return {"series": self.ng_series.pk, "date": "2026-06-16", "party": self.party.pk, "reason": "RWK", "vehicle_no": "HR47E3653",
                "remarks": remarks, "lines": [{"receipt_line": self.plate_line, "qty": qty}]}

    def _revisions(self, nid):
        return list(DocumentRevision.objects.filter(model="gate.NrgpChallan", object_id=str(nid)).order_by("revision"))

    def _history(self, nid):
        res = self.client.get(f"/api/audit-logs/history/?model=gate.NrgpChallan&object_id={nid}")
        self.assertEqual(res.status_code, 200, res.data)
        return res.data["revisions"]

    def test_add_edit_post_cancel_each_keep_a_revision_with_lines(self):
        res = self.client.post("/api/gate/nrgp/", self._body("300"), format="json")
        self.assertEqual(res.status_code, 201, res.data)
        nid = res.data["id"]
        res = self.client.put(f"/api/gate/nrgp/{nid}/", self._body("250", remarks="short by 50"), format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(self.client.post(f"/api/gate/nrgp/{nid}/post/", {}, format="json").status_code, 200)
        self.assertEqual(self.client.post(f"/api/gate/nrgp/{nid}/cancel/", {"reason": "wrong truck"}, format="json").status_code, 200)

        revs = self._revisions(nid)
        self.assertEqual([r.revision for r in revs], [1, 2, 3, 4])
        self.assertEqual([r.log.action for r in revs], ["CREATE", "UPDATE", "POST", "CANCEL"])
        self.assertEqual(revs[0].doc_no, res.data["number"])
        self.assertEqual(revs[0].doc_date, date(2026, 6, 16))
        self.assertEqual(revs[0].snapshot["lines"]["lines"][0]["qty"], "300.000")
        self.assertEqual(revs[1].snapshot["lines"]["lines"][0]["qty"], "250.000")
        self.assertEqual(revs[1].snapshot["header"]["remarks"], "short by 50")

        hist = self._history(nid)
        self.assertEqual(len(hist), 4)
        self.assertNotIn("line_changes", hist[0])
        edit = hist[1]
        self.assertIn({"field": "remarks", "old": "", "new": "short by 50"}, edit["header_changes"])
        qty = [f for c in edit["line_changes"]["lines"] for f in c["fields"] if f["field"] == "qty"]
        self.assertEqual(qty, [{"field": "qty", "old": "300.000", "new": "250.000"}])
        # Foreign keys come back as names, not ids.
        self.assertIn(str(self.party), [h["value"] for h in hist[0]["header"] if h["field"] == "party"])
        self.assertEqual([c["field"] for c in hist[3]["header_changes"] if c["field"] == "status"], ["status"])

        # The audit list says which revision each action left, and finds the document by its number.
        res = self.client.get(f"/api/audit-logs/?search={revs[0].doc_no}")
        self.assertEqual(sorted(r["revision"] for r in res.data["results"] if r["revision"]), [1, 2, 3, 4])

    def test_deleting_a_draft_keeps_its_last_copy(self):
        nid = self.client.post("/api/gate/nrgp/", self._body("300"), format="json").data["id"]
        self.assertEqual(self.client.delete(f"/api/gate/nrgp/{nid}/").status_code, 204)
        revs = self._revisions(nid)
        self.assertEqual([r.log.action for r in revs], ["CREATE", "DELETE"])
        self.assertEqual(revs[-1].snapshot["lines"]["lines"][0]["qty"], "300.000")
        self.assertEqual(len(self._history(nid)), 2)

    def test_an_action_that_changes_nothing_adds_no_copy(self):
        nid = self.client.post("/api/gate/nrgp/", self._body("300"), format="json").data["id"]
        from apps.gate.models import NrgpChallan

        log = audit.record("EMAIL", NrgpChallan.objects.get(pk=nid), user=self.admin, changes={"to": ["x@example.com"]})
        self.assertFalse(DocumentRevision.objects.filter(log=log).exists())
        self.assertEqual(len(self._revisions(nid)), 1)

    def test_history_cannot_be_changed_or_deleted(self):
        nid = self.client.post("/api/gate/nrgp/", self._body("300"), format="json").data["id"]
        rev = self._revisions(nid)[0]
        rev.snapshot = {}
        with self.assertRaises(PermissionError):
            rev.save()
        with self.assertRaises(PermissionError):
            rev.delete()
        with self.assertRaises(PermissionError):
            DocumentRevision.objects.filter(pk=rev.pk).update(snapshot={})
        with self.assertRaises(PermissionError):
            DocumentRevision.objects.filter(pk=rev.pk).delete()

    def test_first_edit_of_an_older_document_keeps_it_as_it_was(self):
        nid = self.client.post("/api/gate/nrgp/", self._body("300"), format="json").data["id"]
        # As if the challan was made before history was kept (or loaded from CMC).
        with connection.cursor() as cur:
            cur.execute(f"DELETE FROM {DocumentRevision._meta.db_table} WHERE object_id = %s", [str(nid)])
        self.client.put(f"/api/gate/nrgp/{nid}/", self._body("200"), format="json")
        revs = self._revisions(nid)
        self.assertEqual([(r.revision, r.baseline) for r in revs], [(1, True), (2, False)])
        self.assertEqual(revs[0].snapshot["lines"]["lines"][0]["qty"], "300.000")
        self.assertEqual(revs[1].snapshot["lines"]["lines"][0]["qty"], "200.000")

    def test_history_of_another_companys_document_is_not_shown(self):
        nid = self.client.post("/api/gate/nrgp/", self._body("300"), format="json").data["id"]
        other, _ = _company("OTH")
        self.client.credentials(HTTP_X_COMPANY=str(other.pk))
        res = self.client.get(f"/api/audit-logs/history/?model=gate.NrgpChallan&object_id={nid}")
        self.assertIn(res.status_code, (200, 403))
        if res.status_code == 200:
            self.assertEqual(res.data["revisions"], [])

    def test_authorise_and_unauthorise_are_logged_as_such(self):
        rid = self.receipt["id"]
        self.assertEqual(self.client.post(f"/api/gate/job-work-receipts/{rid}/unauthorise/").status_code, 200)
        self.assertEqual(self.client.post(f"/api/gate/job-work-receipts/{rid}/authorise/").status_code, 200)
        logs = AuditLog.objects.filter(model="gate.JobWorkReceipt", object_id=str(rid)).order_by("pk")
        actions = [l.action for l in logs]
        self.assertEqual(actions[-2:], ["UNAUTHORISE", "AUTHORISE"])
        self.assertEqual(logs.last().changes["screen"], "Job work receipt")
        # Each one left a copy of the receipt with its status.
        statuses = [r.snapshot["header"]["status"] for r in DocumentRevision.objects.filter(model="gate.JobWorkReceipt", object_id=str(rid)).order_by("revision")]
        self.assertEqual(statuses[-2:], ["D", "A"])

    def test_document_screen_numbers_a_monthly_series_by_its_date(self):
        NumberSeries.objects.filter(pk=self.ng_series.pk).update(reset_period="M")
        first = self.client.post("/api/gate/nrgp/", self._body("100"), format="json")
        self.assertEqual(first.status_code, 201, first.data)
        self.assertEqual(first.data["number"], "NG/26-27/06/0001")
        second = self.client.post("/api/gate/nrgp/", {**self._body("100"), "date": "2026-07-01"}, format="json")
        self.assertEqual(second.status_code, 201, second.data)
        self.assertEqual(second.data["number"], "NG/26-27/07/0001")
        res = self.client.get(f"/api/number-series/{self.ng_series.pk}/")
        self.assertEqual((res.data["reset_period"], res.data["reset_period_display"]), ("M", "Every month"))
