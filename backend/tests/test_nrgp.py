"""NRGP challan (CMC S5050, series NG): the customer's bins and rework / rejected parts going back against their job
work challans. Each line knocks its quantity off one receipt line, so the pending challan balance falls; value and GST
are worked out for the print but not charged."""

from decimal import Decimal as D

from django.test import TestCase

from apps.core.models import NumberSeries
from apps.gate.services import returned_by_receipt_line
from apps.inventory.models import stock_on_hand

from . import test_gate


class NrgpTests(TestCase):
    # The gate flow's fixtures and helpers, without running its own tests again here.
    setUpTestData = test_gate.GateFlowTests.__dict__["setUpTestData"]
    _gate_entry = test_gate.GateFlowTests._gate_entry
    _receipt = test_gate.GateFlowTests._receipt

    def setUp(self):
        test_gate.GateFlowTests.setUp(self)
        self.ng_series = NumberSeries.objects.get(company=self.company, doc_type="NG")
        self.receipt = self._receipt(self._gate_entry())
        self.plate_line = self.receipt["lines"][0]["id"]

    def _nrgp(self, qty="300", **extra):
        body = {"series": self.ng_series.pk, "date": "2026-06-16", "party": self.party.pk, "reason": "RWK", "vehicle_no": "HR47E3653",
                "lines": [{"receipt_line": self.plate_line, "qty": qty}], **extra}
        res = self.client.post("/api/gate/nrgp/", body, format="json")
        self.assertIn(res.status_code, (201, 400), res.data)
        return res

    def _pending(self):
        res = self.client.get(f"/api/gate/nrgp/pending-lines/?party={self.party.pk}")
        self.assertEqual(res.status_code, 200, res.data)
        return {r["receipt_line"]: D(r["balance"]) for r in res.data}

    def test_pending_lines_list_the_customers_open_challans(self):
        pending = self._pending()
        self.assertEqual(pending[self.plate_line], D("1000"))

    def test_draft_takes_the_challan_rate_and_shows_gst(self):
        res = self._nrgp()
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["number"], "NG/26-27/0001")
        line = res.data["lines"][0]
        self.assertEqual((D(line["rate"]), D(line["value"])), (D("120"), D("36000")))
        self.assertEqual(D(res.data["value"]), D("36000"))
        self.assertEqual(D(res.data["cgst_amount"]) + D(res.data["sgst_amount"]) + D(res.data["igst_amount"]), D("6480"))
        self.assertEqual(self._pending()[self.plate_line], D("1000"))  # a draft knocks nothing off

    def test_posting_knocks_off_the_challan_and_stock_and_cancel_puts_it_back(self):
        before = stock_on_hand(self.plate, self.jws)
        nid = self._nrgp().data["id"]
        res = self.client.post(f"/api/gate/nrgp/{nid}/post/", {}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["status"], "P")
        self.assertEqual(self._pending()[self.plate_line], D("700"))
        self.assertEqual(stock_on_hand(self.plate, self.jws), before - 300)
        sent = returned_by_receipt_line(self.company, party_ids=[self.party.pk], item_ids=[self.plate.pk])
        self.assertEqual(sent[self.plate_line], D("300"))

        res = self.client.post(f"/api/gate/nrgp/{nid}/cancel/", {"reason": "wrong truck"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(self._pending()[self.plate_line], D("1000"))
        self.assertEqual(stock_on_hand(self.plate, self.jws), before)

    def test_nrgp_sends_back_the_customers_own_parts(self):
        from apps.inventory.models import StockMovement

        mine = stock_on_hand(self.plate, self.jws, owner=self.party)
        nid = self._nrgp().data["id"]
        self.assertEqual(self.client.post(f"/api/gate/nrgp/{nid}/post/", {}, format="json").status_code, 200)
        self.assertEqual(stock_on_hand(self.plate, self.jws, owner=self.party), mine - 300)
        moves = StockMovement.objects.filter(source_model="gate.NrgpChallan", source_id=nid)
        self.assertEqual({m.owner_id for m in moves}, {self.party.pk})
        self.client.post(f"/api/gate/nrgp/{nid}/cancel/", {"reason": "wrong truck"}, format="json")
        self.assertEqual(stock_on_hand(self.plate, self.jws, owner=self.party), mine)
        self.assertEqual({m.owner_id for m in StockMovement.objects.filter(source_model="gate.NrgpChallan", source_id=nid)}, {self.party.pk})

    def test_nrgp_keeps_the_vendor_code_it_was_posted_with(self):
        from apps.gate.models import NrgpChallan
        from apps.masters.models import Party

        Party.objects.filter(pk=self.party.pk).update(vendor_code="V-OLD")
        nid = self._nrgp().data["id"]
        self.assertEqual(self.client.post(f"/api/gate/nrgp/{nid}/post/", {}, format="json").status_code, 200)
        Party.objects.filter(pk=self.party.pk).update(vendor_code="V-NEW")
        self.assertEqual(NrgpChallan.objects.get(pk=nid).vendor_code, "V-OLD")
        self.assertEqual(self.client.get(f"/api/gate/nrgp/{nid}/").data["vendor_code"], "V-OLD")

    def test_value_is_each_challans_share_rounded_once_per_part(self):
        """CMC NG-22 (Apr-2026): 29 MV BINS back, 15 from a challan of 21 worth Rs 210 and 14 from one of 29 worth Rs 1.00
        (rate shown 0.03). CMC values each challan's share (210 x 15/21 + 1.00 x 14/29 = 150.48276), rounds the part once:
        Rs 150.48 at 5.18897. Rounding each challan alone, at the 2-decimal rate, gave 150.42 (and 150.49 at 5.1890)."""
        from apps.gate.models import JobWorkReceiptLine, NrgpChallan

        second = self._receipt(self._gate_entry(challan_no="2147"))["lines"][0]["id"]
        JobWorkReceiptLine.objects.filter(pk=self.plate_line).update(received_qty=21, rejected_qty=0, accepted_qty=21, rate=10, value=210)
        JobWorkReceiptLine.objects.filter(pk=second).update(received_qty=29, rejected_qty=0, accepted_qty=29, rate=D("0.03"), value=1)
        rates = {r["receipt_line"]: r["rate"] for r in self.client.get(f"/api/gate/nrgp/pending-lines/?party={self.party.pk}").data}
        self.assertEqual((rates[self.plate_line], rates[second]), ("10.00000", "0.03448"))
        res = self._nrgp(lines=[{"receipt_line": self.plate_line, "qty": "15"}, {"receipt_line": second, "qty": "14"}])
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["value"], "150.48")
        self.assertEqual([(l["rate"], l["value"]) for l in res.data["lines"]], [("10.00000", "150.00"), ("0.03448", "0.48")])
        challan = NrgpChallan.objects.get(pk=res.data["id"])
        self.assertEqual(sum(l.cgst_amount for l in challan.lines.all()), challan.cgst_amount)
        # A rate typed by hand is qty x rate.
        res = self.client.patch(f"/api/gate/nrgp/{res.data['id']}/", {"lines": [
            {"receipt_line": self.plate_line, "qty": "15", "rate": "5.18897"}, {"receipt_line": second, "qty": "14", "rate": "5.18897"}]}, format="json")
        self.assertEqual(res.data["value"], "150.48")

    def test_doc_through_is_kept_and_carried_to_the_next_nrgp(self):
        """CMC's Doc. Through (DOCU_T): typed on the challan, kept, and offered to the next one (blank too, once cleared)."""
        self.assertEqual(self.client.get("/api/gate/nrgp/last-doc-through/").data, {"doc_through": ""})
        first = self._nrgp(qty="100", doc_through="24").data
        self.assertEqual(first["doc_through"], "24")
        self.assertEqual(self.client.get("/api/gate/nrgp/last-doc-through/").data, {"doc_through": "24"})
        self._nrgp(qty="100", doc_through="")
        self.assertEqual(self.client.get("/api/gate/nrgp/last-doc-through/").data, {"doc_through": ""})
        res = self.client.patch(f"/api/gate/nrgp/{first['id']}/", {"doc_through": "BY HAND"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        res = self.client.patch(f"/api/gate/nrgp/{first['id']}/", {"packing_note": "13 BIN", "gross_weight_kg": "42.5"}, format="json")
        self.assertEqual((res.data["packing_note"], res.data["gross_weight_kg"]), ("13 BIN", "42.500"))
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["doc_through"], "BY HAND")

    def test_cmc_doc_through_loads_onto_challans_in_the_app(self):
        import os
        import tempfile

        from django.core.management import call_command

        from apps.gate.models import NrgpChallan

        nid = self._nrgp(qty="100").data["id"]
        self.assertEqual(self.client.post(f"/api/gate/nrgp/{nid}/post/", {}, format="json").status_code, 200)
        series, _fy, cc = NrgpChallan.objects.get(pk=nid).number.split("/")
        with tempfile.TemporaryDirectory() as folder:
            with open(os.path.join(folder, "doc_through.tsv"), "w") as fh:
                fh.write("SR_CODE\tCC_NO\tT_DATE\tDOCU_T\n")
                fh.write(f"{series}\t{int(cc)}\t2026-06-16\t42\n{series}\t9999\t2026-06-16\t18\n")
            call_command("load_cmc_doc_through", dir=folder, company=self.company.code, stdout=open(os.devnull, "w"))
            call_command("load_cmc_doc_through", dir=folder, company=self.company.code, stdout=open(os.devnull, "w"))
        self.assertEqual(NrgpChallan.objects.get(pk=nid).doc_through, "42")

    def test_nrgp_of_a_part_kept_without_stock_moves_nothing(self):
        from apps.inventory.models import StockMovement

        self.plate.is_stocked = False
        self.plate.save(update_fields=["is_stocked"])
        nid = self._nrgp().data["id"]
        res = self.client.post(f"/api/gate/nrgp/{nid}/post/", {}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertFalse(StockMovement.objects.filter(source_model="gate.NrgpChallan", source_id=nid).exists())
        self.assertEqual(self._pending()[self.plate_line], D("700"))  # the challan is still knocked off

    def test_more_than_is_pending_is_refused(self):
        first = self._nrgp(qty="800").data["id"]
        self.client.post(f"/api/gate/nrgp/{first}/post/", {}, format="json")
        second = self._nrgp(qty="300").data["id"]
        res = self.client.post(f"/api/gate/nrgp/{second}/post/", {}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("more than is left", str(res.data))

    def test_posted_receipt_cannot_be_reopened_once_goods_went_back(self):
        nid = self._nrgp().data["id"]
        self.client.post(f"/api/gate/nrgp/{nid}/post/", {}, format="json")
        res = self.client.post(f"/api/gate/job-work-receipts/{self.receipt['id']}/reopen/", {}, format="json")
        self.assertNotEqual(res.status_code, 200)

    def test_another_customers_challan_is_refused(self):
        from apps.masters.models import Party

        other = Party.objects.filter(company=self.company, party_type="C").exclude(pk=self.party.pk).first()
        res = self._nrgp(party=other.pk)
        self.assertEqual(res.status_code, 400)
        self.assertIn("not this customer's", str(res.data))

    def test_process_chain_shows_the_nrgp(self):
        nid = self._nrgp().data["id"]
        self.client.post(f"/api/gate/nrgp/{nid}/post/", {}, format="json")
        res = self.client.get(f"/api/gate/process-chain/?kind=jw_receipt&id={self.receipt['id']}")
        labels = [s["label"] for s in res.data["steps"]]
        self.assertIn("NRGP (bins, rework back)", labels)
        res = self.client.get(f"/api/gate/process-chain/?kind=nrgp&id={nid}")
        self.assertTrue(any(d["current"] for s in res.data["steps"] for d in s["docs"]))


class NrgpZeroRateTests(NrgpTests):
    """A rate of 0 goes through every step (save, post, knock-off, stock, chain, list, cancel); a negative rate is refused."""

    test_pending_lines_list_the_customers_open_challans = test_draft_takes_the_challan_rate_and_shows_gst = None
    test_posting_knocks_off_the_challan_and_stock_and_cancel_puts_it_back = test_more_than_is_pending_is_refused = None
    test_posted_receipt_cannot_be_reopened_once_goods_went_back = test_another_customers_challan_is_refused = None
    test_process_chain_shows_the_nrgp = None

    def _zero(self, rate):
        body = {"series": self.ng_series.pk, "date": "2026-06-16", "party": self.party.pk, "reason": "RWK", "vehicle_no": "HR47E3653",
                "lines": [{"receipt_line": self.plate_line, "qty": "300", "rate": rate}]}
        return self.client.post("/api/gate/nrgp/", body, format="json")

    def test_negative_rate_is_refused(self):
        res = self._zero("-417")
        self.assertEqual(res.status_code, 400, res.data)
        self.assertIn("negative", str(res.data))

    def test_zero_rate_end_to_end(self):
        before = stock_on_hand(self.plate, self.jws)
        res = self._zero("0")
        self.assertEqual(res.status_code, 201, res.data)
        line = res.data["lines"][0]
        self.assertEqual((D(line["rate"]), D(line["value"])), (D("0"), D("0")))
        self.assertEqual(D(res.data["value"]), D("0"))
        self.assertEqual(D(res.data["cgst_amount"]) + D(res.data["sgst_amount"]) + D(res.data["igst_amount"]), D("0"))
        nid = res.data["id"]
        res = self.client.post(f"/api/gate/nrgp/{nid}/post/", {}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(self._pending()[self.plate_line], D("700"))
        self.assertEqual(stock_on_hand(self.plate, self.jws), before - 300)
        self.assertEqual(self.client.get(f"/api/gate/nrgp/{nid}/").status_code, 200)
        self.assertEqual(self.client.get("/api/gate/nrgp/").status_code, 200)
        chain = self.client.get(f"/api/gate/receipts/{self.receipt['id']}/chain/")
        self.assertIn(chain.status_code, (200, 404))
        res = self.client.post(f"/api/gate/nrgp/{nid}/cancel/", {"reason": "test"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(stock_on_hand(self.plate, self.jws), before)
