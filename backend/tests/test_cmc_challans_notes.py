"""Phase 1 (GAT-03, GAT-02 / SAL-03, SCALC-05 / SAL-06): the job work flow behaves as in High Tech's CMC data.

Every fixture below is a real CMC case (EM25), moved into the demo company's year with the same numbers:
- GAT-03: bill line BILLDATA 1707 knocked 180 off customer challan 527 (29-Apr-2025) and then 1,498 off 528
  (30-Apr-2025), although 528 was received first: CMC goes by the customer challan (F57) date.
- GAT-02: wrong-bill credit note line BILLDATA_DC 38 credited 842 of a bill line that had taken 106 and 842 off two
  challans; CMC put back 94.15 and 747.85 (MRDATA, pro rata to what the bill took, 2 decimals).
- SCALC-05: NRGP NG/26-27/4809 (5-Dec-2026): one 9988 line at 12% and three 998898 lines at 18%; CMC CGST = SGST =
  2,910.11 on a value of 36,624.55 (the app's old one-rate-on-the-total gave 2,197.47).
"""

from datetime import date
from decimal import Decimal as D

from django.test import TestCase, override_settings

from apps.core.models import NumberSeries
from apps.gate.models import NrgpChallan, NrgpLine
from apps.gate.services import returned_by_receipt_line
from apps.inventory.models import StockMovement
from apps.masters.models import Hsn, HsnRate, Item
from apps.sales.models import JobWorkReturn, SalesNote

from . import test_gate


class Fixtures:
    setUpTestData = test_gate.GateFlowTests.__dict__["setUpTestData"]

    def setUp(self):
        test_gate.GateFlowTests.setUp(self)
        self.cn = NumberSeries.objects.get(company=self.company, doc_type="CN")

    def _challan(self, f57_no, f57_date, qty, item=None, rate="120", received="2026-06-15"):
        """A customer challan received and authorised: gate entry, then the job work receipt."""
        item = item or self.plate
        entry = self.client.post("/api/gate/entries/", {
            "series": self.ge_series.pk, "entry_at": f"{received}T10:00:00+05:30", "entry_type": "JOB",
            "party": self.party.pk, "challan_no": f57_no, "challan_date": f57_date, "invoice_value": "1",
            "delivery_mode": "HAND", "delivery_person": "Ramesh", "contact_no": "9800000000", "packets": 1,
            "package_type": "CRT", "lines": [{"item": item.pk, "challan_qty": qty}],
        }, format="json")
        self.assertEqual(entry.status_code, 201, entry.data)
        receipt = self.client.post("/api/gate/job-work-receipts/", {
            "series": self.jr_series.pk, "date": received, "gate_entry": entry.data["id"], "job_work": "Anodizing",
            "lines": [{"gate_line": entry.data["lines"][0]["id"], "received_qty": qty, "rate": rate, "location": self.jws.pk}],
        }, format="json")
        self.assertEqual(receipt.status_code, 201, receipt.data)
        if receipt.data["status"] != "A":
            auth = self.client.post(f"/api/gate/job-work-receipts/{receipt.data['id']}/authorise/")
            self.assertEqual(auth.status_code, 200, auth.data)
        return receipt.data["lines"][0]["id"]

    def _bill(self, qty, day="2026-06-20", post=True):
        res = self.client.post("/api/sales/invoices/", {
            "series": self.inv_series.pk, "date": day, "party": self.party.pk, "location": self.jws.pk, "job_work": True,
            "driver_name": "Suresh", "lines": [{"item": self.plate.pk, "qty": qty, "rate": "4.29"}],
        }, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        if post:
            self.assertEqual(self.client.post(f"/api/sales/invoices/{res.data['id']}/post/").status_code, 200)
        return res.data

    def _taken(self, bill):
        return [(r.receipt_line_id, r.qty) for r in JobWorkReturn.objects.filter(invoice_id=bill["id"]).order_by("id")]

    def _balance(self, *lines):
        sent = returned_by_receipt_line(self.company, party_ids=[self.party.pk], item_ids=[self.plate.pk])
        from apps.gate.models import JobWorkReceiptLine

        return [JobWorkReceiptLine.objects.get(pk=pk).received_qty - sent[pk] for pk in lines]

    def _note(self, reason, lines, bill, post=True, **extra):
        res = self.client.post("/api/sales/notes/", {
            "note_type": "CN", "series": self.cn.pk, "date": "2026-06-25", "party": self.party.pk, "reason": reason,
            "against_invoice": bill["id"], "location": self.jws.pk, "lines": lines, **extra}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        if not post:
            return res.data
        return self.client.post(f"/api/sales/notes/{res.data['id']}/post/")


@override_settings(MEDIA_ROOT="/tmp/erp-test-media")
class KnockOffOrderTests(Fixtures, TestCase):
    """GAT-03: bills knock parts off the oldest customer challan (F57) date first, not the oldest receipt."""

    def test_older_customer_challan_received_later_goes_first(self):
        # CMC MRMAS 206531 (F57 528, 30-Apr) was received before 206533 (F57 527, 29-Apr).
        c528 = self._challan("528", "2026-06-13", "2160")
        c527 = self._challan("527", "2026-06-12", "180")
        first = self._bill("1678")
        self.assertEqual(self._taken(first), [(c527, D("180")), (c528, D("1498"))])
        # CMC bill line 1771 then took the last 662 of 528.
        second = self._bill("662", day="2026-06-21")
        self.assertEqual(self._taken(second), [(c528, D("662"))])
        self.assertEqual(self._balance(c527, c528), [0, 0])

    def test_same_date_goes_by_f57_number(self):
        later_no = self._challan("7118012761", "2026-06-12", "100")
        earlier_no = self._challan("7118012760", "2026-06-12", "100")
        bill = self._bill("150")
        self.assertEqual(self._taken(bill), [(earlier_no, D("100")), (later_no, D("50"))])

    def test_pending_report_and_nrgp_pick_list_follow_the_same_order(self):
        self._challan("528", "2026-06-13", "2160")
        self._challan("527", "2026-06-12", "180")
        rows = self.client.get(f"/api/gate/nrgp/pending-lines/?party={self.party.pk}").data
        self.assertEqual([r["challan_no"] for r in rows if r["item_code"] == self.plate.code][:2], ["527", "528"])


@override_settings(MEDIA_ROOT="/tmp/erp-test-media")
class CreditNoteTests(Fixtures, TestCase):
    """GAT-02 / SAL-03: customer's debit note reference, note kinds, bill line link; wrong-bill notes put parts back."""

    def setUp(self):
        super().setUp()
        self.a = self._challan("0001", "2026-06-10", "106")
        self.b = self._challan("0002", "2026-06-11", "1000")
        self.bill = self._bill("948")
        self.assertEqual(self._taken(self.bill), [(self.a, D("106")), (self.b, D("842"))])
        self.bill_line = self.bill["lines"][0]["id"]

    def test_wrong_bill_puts_parts_back_pro_rata_as_cmc(self):
        stock = StockMovement.objects.count()
        res = self._note("WRONG", [{"item": self.plate.pk, "qty": "842", "rate": "4.29"}], self.bill,
                         customer_ref_no="140008799", customer_ref_date="2026-06-24")
        self.assertEqual(res.status_code, 200, res.data)
        # CMC MRDATA for note line 38: 94.15 back on the first challan, 747.85 on the second.
        self.assertEqual(self._balance(self.a, self.b), [D("94.15"), D("158") + D("747.85")])
        # The note linked itself to the only bill line of that item; no stock entry (CMC's S notes have no location).
        self.assertEqual(res.data["lines"][0]["against_line"], self.bill_line)
        self.assertEqual(StockMovement.objects.count(), stock)
        self.assertEqual((res.data["customer_ref_no"], res.data["customer_ref_date"]), ("140008799", "2026-06-24"))
        self.assertEqual(res.data["gst_reason"], "04")
        pdf = self.client.get(f"/api/sales/notes/{res.data['id']}/pdf/")
        self.assertEqual(pdf.status_code, 200)
        self.assertTrue(pdf.content.startswith(b"%PDF"))
        # The pending challan report agrees.
        rows = {r["f57_no"]: D(r["balance_qty"]) for r in
                self.client.get("/api/gate/pending-challans/?show=all&as_on=2026-06-30").data if r["item_code"] == self.plate.code}
        self.assertEqual((rows["0001"], rows["0002"]), (D("94.15"), D("905.85")))
        # The next bill takes the parts back off the oldest challan first.
        nxt = self._bill("94.15", day="2026-06-26")
        self.assertEqual(self._taken(nxt), [(self.a, D("94.15"))])

    def test_whole_line_wrong_bill_frees_everything_and_cancel_takes_it_back(self):
        res = self._note("WRONG", [{"item": self.plate.pk, "qty": "948", "rate": "4.29", "against_line": self.bill_line}], self.bill)
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(self._balance(self.a, self.b), [D("106"), D("1000")])
        res = self.client.post(f"/api/sales/notes/{res.data['id']}/cancel/", {"reason": "entered twice"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(self._balance(self.a, self.b), [0, D("158")])

    def test_rate_difference_note_leaves_challans_alone(self):
        res = self._note("RATE", [{"item": self.plate.pk, "qty": "948", "rate": "0.10"}], self.bill)
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(self._balance(self.a, self.b), [0, D("158")])
        self.assertEqual(res.data["gst_reason"], "07")

    def test_bill_line_limits(self):
        line = {"item": self.plate.pk, "qty": "900", "rate": "4.29", "against_line": self.bill_line}
        self.assertEqual(self._note("WRONG", [line], self.bill).status_code, 200)
        res = self._note("WRONG", [{**line, "qty": "49", "rate": "0.01"}], self.bill)
        self.assertEqual(res.status_code, 400)
        self.assertIn("only 48 can come back", str(res.data))
        # A bill with two lines of the part: each line is limited to its own quantity.
        two = self.client.post("/api/sales/invoices/", {
            "series": self.inv_series.pk, "date": "2026-06-21", "party": self.party.pk, "location": self.jws.pk,
            "job_work": True, "driver_name": "Suresh", "lines": [
                {"item": self.plate.pk, "qty": "100", "rate": "4.29"}, {"item": self.plate.pk, "qty": "50", "rate": "4.29"}],
        }, format="json").data
        self.assertEqual(self.client.post(f"/api/sales/invoices/{two['id']}/post/").status_code, 200)
        second = two["lines"][1]["id"]
        res = self._note("WRONG", [{"item": self.plate.pk, "qty": "51", "rate": "0.01", "against_line": second}], two)
        self.assertEqual(res.status_code, 400)
        self.assertIn("Bill line 2: 50.000 billed", str(res.data))
        before = self._balance(self.a, self.b)
        res = self._note("WRONG", [{"item": self.plate.pk, "qty": "50", "rate": "0.01", "against_line": second}], two)
        self.assertEqual(res.status_code, 200, res.data)
        # The challans get back exactly what that bill line took from them, not what line 1 took.
        taken = {r.receipt_line_id: r.qty for r in JobWorkReturn.objects.filter(invoice_line_id=second)}
        self.assertEqual(sum(taken.values()), D("50"))
        self.assertEqual(self._balance(self.a, self.b), [before[0] + taken.get(self.a, 0), before[1] + taken.get(self.b, 0)])

    def test_bill_line_must_be_on_the_invoice_and_the_item(self):
        other = self._bill("10", day="2026-06-21")
        res = self.client.post("/api/sales/notes/", {
            "note_type": "CN", "series": self.cn.pk, "date": "2026-06-25", "party": self.party.pk, "reason": "WRONG",
            "against_invoice": self.bill["id"],
            "lines": [{"item": self.plate.pk, "qty": "1", "rate": "4.29", "against_line": other["lines"][0]["id"]}]}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("invoice the note is against", str(res.data))
        res = self.client.post("/api/sales/notes/", {
            "note_type": "CN", "series": self.cn.pk, "date": "2026-06-25", "party": self.party.pk, "reason": "WRONG",
            "against_invoice": self.bill["id"],
            "lines": [{"item": self.charger.pk, "qty": "1", "rate": "4.29", "against_line": self.bill_line}]}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("another item", str(res.data))

    def test_customer_ref_is_searchable(self):
        self._note("WRONG", [{"item": self.plate.pk, "qty": "1", "rate": "4.29"}], self.bill, post=False,
                   customer_ref_no="140008799", customer_ref_date="2026-06-24")
        res = self.client.get("/api/sales/notes/?search=140008799")
        self.assertEqual(res.status_code, 200)
        rows = res.data["results"] if isinstance(res.data, dict) else res.data
        self.assertEqual(len(rows), 1)

    def test_rejection_still_puts_parts_back(self):
        res = self._note("REJ", [{"item": self.plate.pk, "qty": "50", "rate": "4.29"}], self.bill)
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(self._balance(self.a, self.b), [0, D("208")])  # newest challan first
        self.assertEqual(SalesNote.objects.get(pk=res.data["id"]).gst_reason, "01")

    def test_rejection_leaves_challans_when_the_company_says_so(self):
        """Company setting off: the rejected parts only come into store, as CMC's J / L notes do. The note keeps the
        choice it was posted under, so switching the setting on later does not reopen its challans."""
        self.company.rejection_note_reopens_challans = False
        self.company.save(update_fields=["rejection_note_reopens_challans"])
        res = self._note("REJ", [{"item": self.plate.pk, "qty": "50", "rate": "4.29"}], self.bill)
        self.assertEqual(res.status_code, 200, res.data)
        self.assertFalse(SalesNote.objects.get(pk=res.data["id"]).reopens_challans)
        self.assertEqual(self._balance(self.a, self.b), [0, D("158")])
        self.company.rejection_note_reopens_challans = True
        self.company.save(update_fields=["rejection_note_reopens_challans"])
        self.assertEqual(self._balance(self.a, self.b), [0, D("158")])
        # A wrong-bill note still puts parts back whatever the setting, as CMC does.
        self.company.rejection_note_reopens_challans = False
        self.company.save(update_fields=["rejection_note_reopens_challans"])
        res = self._note("WRONG", [{"item": self.plate.pk, "qty": "10", "rate": "4.29"}], self.bill)
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(sum(self._balance(self.a, self.b)), D("168"))


@override_settings(MEDIA_ROOT="/tmp/erp-test-media")
class NrgpLineGstTests(Fixtures, TestCase):
    """SCALC-05 / SAL-06: GST per NRGP line from each part's HSN rate, as CMC."""

    def _part(self, code, hsn, rate):
        h, _ = Hsn.objects.get_or_create(company=self.company, code=hsn, defaults={"description": hsn})
        HsnRate.objects.filter(hsn=h).exclude(gst_rate=D(rate)).delete()
        HsnRate.objects.get_or_create(hsn=h, effective_from=date(2017, 7, 1), defaults={"gst_rate": D(rate)})
        item = Item.objects.get(pk=self.plate.pk)
        item.pk, item.code, item.name, item.hsn = None, code, code, h
        item.save()
        return item

    def test_ng_4809_mixed_rates_match_cmc(self):
        parts = [  # item, HSN, rate %, qty, customer challan rate (CMC GPDATA O_RATE)
            ("PKG00072", "9988", "12", "18", "715"), ("PKG00054", "998898", "18", "37", "175.27"),
            ("PKG00055", "998898", "18", "12", "189.13"), ("PKG00053", "998898", "18", "125", "120"),
        ]
        lines = []
        for n, (code, hsn, gst, qty, rate) in enumerate(parts):
            item = self._part(code, hsn, gst)
            rl = self._challan(f"90{n}", "2026-06-10", qty, item=item, rate=rate)
            lines.append({"receipt_line": rl, "qty": qty})
        ng = NumberSeries.objects.get(company=self.company, doc_type="NG")
        res = self.client.post("/api/gate/nrgp/", {"series": ng.pk, "date": "2026-06-16", "party": self.party.pk,
                                                   "reason": "BIN", "lines": lines}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual([(l["hsn_code"], l["gst_rate"]) for l in res.data["lines"]],
                         [("9988", "12.00"), ("998898", "18.00"), ("998898", "18.00"), ("998898", "18.00")])
        self.assertEqual([l["value"] for l in res.data["lines"]], ["12870.00", "6484.99", "2269.56", "15000.00"])
        self.assertEqual([l["cgst_amount"] for l in res.data["lines"]], ["772.20", "583.65", "204.26", "1350.00"])
        self.assertEqual((res.data["value"], res.data["cgst_amount"], res.data["sgst_amount"], res.data["igst_amount"]),
                         ("36624.55", "2910.11", "2910.11", "0.00"))
        posted = self.client.post(f"/api/gate/nrgp/{res.data['id']}/post/", {}, format="json")
        self.assertEqual(posted.status_code, 200, posted.data)
        self.assertEqual(posted.data["cgst_amount"], "2910.11")

    def test_line_rate_can_be_set_and_falls_back_to_the_challan_rate(self):
        h = self.plate.hsn
        HsnRate.objects.filter(hsn=h).delete()  # no rate on the HSN: the challan's rate
        rl = self._challan("77", "2026-06-10", "100")
        ng = NumberSeries.objects.get(company=self.company, doc_type="NG")
        res = self.client.post("/api/gate/nrgp/", {"series": ng.pk, "date": "2026-06-16", "party": self.party.pk, "gst_rate": "12",
                                                   "lines": [{"receipt_line": rl, "qty": "10"}]}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["lines"][0]["gst_rate"], "12.00")
        res = self.client.put(f"/api/gate/nrgp/{res.data['id']}/", {
            "series": ng.pk, "date": "2026-06-16", "party": self.party.pk,
            "lines": [{"receipt_line": rl, "qty": "10", "gst_rate": "5"}]}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual((res.data["lines"][0]["gst_rate"], res.data["cgst_amount"]), ("5.00", "30.00"))
        res = self.client.put(f"/api/gate/nrgp/{res.data['id']}/", {
            "series": ng.pk, "date": "2026-06-16", "party": self.party.pk,
            "lines": [{"receipt_line": rl, "qty": "10", "gst_rate": "7"}]}, format="json")
        self.assertEqual(res.status_code, 400)

    def test_line_without_a_receipt_in_the_app(self):
        """Item 4: CMC NRGP lines whose receipts are from before Apr-2025 can be held (Phase 3 loads them)."""
        rl = self._challan("78", "2026-06-10", "100")
        ng = NumberSeries.objects.get(company=self.company, doc_type="NG")
        res = self.client.post("/api/gate/nrgp/", {"series": ng.pk, "date": "2026-06-16", "party": self.party.pk,
                                                   "lines": [{"receipt_line": rl, "qty": "10"}]}, format="json")
        challan = NrgpChallan.objects.get(pk=res.data["id"])
        NrgpLine.objects.create(challan=challan, line_no=2, receipt_line=None, source_challan_no="2849",
                                source_challan_date=date(2025, 3, 19), item=self.plate, qty=D("5"), rate=D("120"),
                                hsn_code="9988", gst_rate=D("18"))
        res = self.client.get(f"/api/gate/nrgp/{challan.pk}/")
        self.assertEqual(res.status_code, 200)
        old = res.data["lines"][1]
        self.assertEqual((old["receipt_line"], old["receipt_number"], old["source_challan_no"]), (None, "", "2849"))
        # It knocks nothing off the app's challans, and a draft holding one can't be posted from the screen.
        self.assertEqual(self._balance(rl), [D("100")])
        res = self.client.post(f"/api/gate/nrgp/{challan.pk}/post/", {}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("pick the customer challan", str(res.data))
        # The screen can't make such a line.
        res = self.client.post("/api/gate/nrgp/", {"series": ng.pk, "date": "2026-06-16", "party": self.party.pk,
                                                   "lines": [{"receipt_line": None, "qty": "1"}]}, format="json")
        self.assertEqual(res.status_code, 400)
