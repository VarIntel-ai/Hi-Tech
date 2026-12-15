"""The gate register by item line (/api/gate/entry-lines/): the old program's register, one row per item received."""
from django.contrib.auth import get_user_model

from tests.test_gate import GateFlowTests


class GateLineRegisterTests(GateFlowTests):
    def test_one_row_per_item_line_with_entry_details(self):
        entry = self._gate_entry(vehicle_no="HR55AB1234", remarks="urgent")
        res = self.client.get("/api/gate/entry-lines/", {"f_number": entry["number"], "page": 1})
        self.assertEqual(res.status_code, 200, res.data)
        rows = res.data["results"]
        self.assertEqual(len(rows), 2)
        first = next(r for r in rows if r["item_code"] == "JW-BPL-650")
        self.assertEqual(first["number"], entry["number"])
        self.assertEqual(first["entry"], entry["id"])
        self.assertEqual(first["party_name"], self.party.name)
        self.assertEqual(first["challan_no"], "2146")
        self.assertEqual(first["order_no"], "DC/26-27/049")
        self.assertEqual(first["delivery_person"], "Ramesh")
        self.assertEqual(first["contact_no"], "9800000000")
        self.assertEqual(first["vehicle_no"], "HR55AB1234")
        self.assertEqual(first["entry_remarks"], "urgent")
        self.assertEqual(first["challan_qty"], "1000.000")

    def test_filters_and_sort_by_column(self):
        self._gate_entry()
        res = self.client.get("/api/gate/entry-lines/", {"f_item_code": "JW-BCH*", "page": 1})
        self.assertEqual({r["item_code"] for r in res.data["results"]}, {"JW-BCH-TVS"})
        res = self.client.get("/api/gate/entry-lines/", {"f_qty": ">900", "sort": "-qty", "page": 1})
        self.assertTrue(all(float(r["challan_qty"]) > 900 for r in res.data["results"]))
        res = self.client.get("/api/gate/entry-lines/", {"sort": "amount", "page": 1})
        self.assertEqual(res.status_code, 200)

    def test_needs_gate_entry_read_permission(self):
        user = get_user_model().objects.create_user("nolook", password="x")
        self.client.force_authenticate(user)
        self.assertEqual(self.client.get("/api/gate/entry-lines/").status_code, 403)



    def test_long_challan_number_still_authorises(self):
        """Seen in High Tech's data: challan '1104260100969 REWORK' made the stock reference too long, so the receipt
        crashed on authorising and stayed a draft."""
        entry = self._gate_entry(challan_no="1104260100969 REWORK 000000000")
        receipt = self._receipt(entry)
        self.assertEqual(receipt["status"], "A")
        self.assertEqual(self.client.get(f"/api/gate/entries/{entry['id']}/").data["status"], "R")

    def _receipt_body(self, entry, rate, value):
        return {"series": self.jr_series.pk, "date": "2026-06-15", "gate_entry": entry["id"], "lines": [
            {"gate_line": entry["lines"][0]["id"], "received_qty": "1000", "rate": rate, "value": value, "location": self.jws.pk, "rack": "R1"},
            {"gate_line": entry["lines"][1]["id"], "received_qty": "808", "rate": "360", "location": self.jws.pk, "rack": "ADM"},
        ]}

    def test_rate_or_value_as_in_cmc(self):
        """CMC: "Define atleast one from Rate or Value". A value typed with rate 0 (e.g. bins at a token ₹1) saves and keeps
        that value; rate 0 and value 0 is refused; a rate alone gives received x rate."""
        entry = self._gate_entry()
        res = self.client.post("/api/gate/job-work-receipts/", self._receipt_body(entry, "0", "0"), format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("rate or the value", str(res.data))
        res = self.client.post("/api/gate/job-work-receipts/", self._receipt_body(entry, "0", "1"), format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["lines"][0]["value"], "1.00")
        self.assertEqual(res.data["lines"][0]["rate"], "0.0000")
        self.assertEqual(res.data["lines"][1]["value"], "290880.00")

    # ---- the legacy gate screen's order rules (ppGetPOvsGE and its save check)

    def _po(self, qty="100", date="2026-06-01", valid_upto=None, status="A"):
        from datetime import date as d
        from apps.core.models import FinancialYear, NumberSeries
        from apps.purchase.models import PurchaseOrder, PurchaseOrderLine
        when = d.fromisoformat(date)
        fy = FinancialYear.objects.filter(company=self.company, start_date__lte=when, end_date__gte=when).first()
        po = PurchaseOrder.objects.create(company=self.company, financial_year=fy, series=NumberSeries.objects.filter(company=self.company, doc_type="PO").first(),
                                          number=f"T-{PurchaseOrder.objects.count() + 1}", date=when, party=self.party, status=status,
                                          valid_upto=d.fromisoformat(valid_upto) if valid_upto else None)
        return PurchaseOrderLine.objects.create(order=po, line_no=1, item=self.plate, qty=qty, rate=5)

    def _purchase_entry(self, pl, qty, at="2026-06-15T12:56:00+05:30"):
        return self.client.post("/api/gate/entries/", {
            "series": self.ge_series.pk, "entry_at": at, "entry_type": "PUR", "party": self.party.pk, "challan_no": f"P{qty}{pl.pk}{at[:10]}",
            "challan_date": "2026-06-14", "invoice_value": "1", "delivery_mode": "HAND", "delivery_person": "Ramesh", "contact_no": "9800000000",
            "lines": [{"item": self.plate.pk, "po_line": pl.pk, "challan_qty": qty}]}, format="json")

    def test_po_after_the_gate_date_or_expired_is_refused(self):
        res = self._purchase_entry(self._po(date="2026-06-20"), "10")
        self.assertEqual(res.status_code, 400)
        self.assertIn("after this gate entry", str(res.data))
        res = self._purchase_entry(self._po(valid_upto="2026-06-10"), "10")
        self.assertEqual(res.status_code, 400)
        self.assertIn("was valid up to 10-06-2026", str(res.data))
        res = self._purchase_entry(self._po(status="D"), "10")
        self.assertEqual(res.status_code, 400)
        self.assertIn("not authorised", str(res.data))

    def test_challan_qty_not_above_po_balance(self):
        pl = self._po(qty="100")
        self.assertEqual(self._purchase_entry(pl, "60").status_code, 201)
        res = self._purchase_entry(pl, "50", at="2026-06-16T10:00:00+05:30")
        self.assertEqual(res.status_code, 400)
        self.assertIn("Challan Qty. may not be greater than 40", str(res.data))
        self.assertEqual(self._purchase_entry(pl, "40", at="2026-06-16T10:00:00+05:30").status_code, 201)
        # An open line (qty 0) has no limit.
        self.assertEqual(self._purchase_entry(self._po(qty="0"), "5000").status_code, 201)

    def test_date_only_change_is_checked_against_the_lines_on_the_entry(self):
        res = self._purchase_entry(self._po(date="2026-06-10"), "10")
        self.assertEqual(res.status_code, 201, res.data)
        res = self.client.patch(f"/api/gate/entries/{res.data['id']}/", {"entry_at": "2026-06-05T10:00:00+05:30"}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("after this gate entry", str(res.data))

    def test_balance_is_checked_again_when_saving(self):
        """Two entries validated at the same moment: the second to save finds the balance gone (locked re-check)."""
        from apps.gate.serializers import GateEntrySerializer
        from rest_framework.exceptions import ValidationError
        pl = self._po(qty="100")
        body = {"series": self.ge_series.pk, "entry_at": "2026-06-15T12:56:00+05:30", "entry_type": "PUR", "party": self.party.pk,
                "challan_no": "LOCK1", "challan_date": "2026-06-14", "invoice_value": "1", "delivery_mode": "HAND",
                "delivery_person": "Ramesh", "contact_no": "9800000000", "lines": [{"item": self.plate.pk, "po_line": pl.pk, "challan_qty": "80"}]}
        ser = GateEntrySerializer(data=body, context={"company": self.company, "request": None})
        self.assertTrue(ser.is_valid(), ser.errors)
        self.assertEqual(self._purchase_entry(pl, "60").status_code, 201)  # saved in between
        with self.assertRaises(ValidationError):
            ser.save(company=self.company, created_by=None)

    def test_gate_lists_invoiced_out_lines_of_open_orders(self):
        ol = self.order_lines[self.plate.pk]
        ol.qty = 10
        ol.save()
        from unittest import mock
        with mock.patch.object(type(ol), "invoiced_qty", return_value=10):
            plain = self.client.get(f"/api/sales/orders/pending-lines/?party={self.party.pk}").data
            gate = self.client.get(f"/api/sales/orders/pending-lines/?party={self.party.pk}&all=1").data
        self.assertNotIn(ol.pk, [r["order_line"] for r in plain])
        self.assertIn(ol.pk, [r["order_line"] for r in gate])

    def test_another_partys_po_is_refused_without_showing_its_details(self):
        from apps.masters.models import Party
        pl = self._po(date="2026-06-20")  # would also break the date rule
        other = Party.objects.get(pk=self.party.pk)
        other.pk, other.code, other.name = None, "OTHER1", "Other party"
        other.ledger = None
        for f in ("gstin", "pan"):
            if hasattr(other, f):
                setattr(other, f, "")
        other.save()
        pl.order.party = other
        pl.order.save()
        res = self._purchase_entry(pl, "10")
        self.assertEqual(res.status_code, 400)
        self.assertIn("belongs to another party", str(res.data))
        self.assertNotIn(pl.order.number, str(res.data))

    def test_purchase_chain_shows_the_po_the_receipt_was_booked_against(self):
        from apps.masters.models import Location
        from apps.purchase.models import MaterialReceipt, MaterialReceiptLine
        pl = self._po(qty="100")
        res = self.client.post("/api/gate/entries/", {
            "series": self.ge_series.pk, "entry_at": "2026-06-15T12:56:00+05:30", "entry_type": "PUR", "party": self.party.pk,
            "challan_no": "FREE1", "challan_date": "2026-06-14", "invoice_value": "1", "delivery_mode": "HAND",
            "delivery_person": "Ramesh", "contact_no": "9800000000", "lines": [{"item": self.plate.pk, "challan_qty": "10"}]}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        gid = res.data["id"]
        chain = self.client.get(f"/api/gate/process-chain/?kind=gate_entry&id={gid}").data
        self.assertEqual(chain["steps"][0]["docs"], [])  # the gate line names no PO
        mr = MaterialReceipt.objects.create(company=self.company, financial_year=pl.order.financial_year, series=pl.order.series,
                                            number="MR-T1", date=pl.order.date.replace(day=15), party=self.party, gate_entry_id=gid)
        MaterialReceiptLine.objects.create(receipt=mr, line_no=1, po_line=pl, item=self.plate, received_qty=10,
                                           location=Location.objects.filter(company=self.company).first())
        chain = self.client.get(f"/api/gate/process-chain/?kind=purchase_receipt&id={mr.pk}").data
        self.assertEqual(chain["flow"], "purchase")
        self.assertEqual([d["id"] for d in chain["steps"][0]["docs"]], [pl.order_id])
        self.assertTrue(chain["steps"][2]["docs"][0]["current"])

    def test_chain_is_empty_for_entries_outside_the_two_flows(self):
        from apps.gate.models import GateEntry
        res = self.client.post("/api/gate/entries/", self._gate_body_one(self.order_lines[self.plate.pk], "5", "RET1"), format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(self.client.get(f"/api/gate/process-chain/?kind=gate_entry&id={res.data['id']}").data["flow"], "job_work")
        GateEntry.objects.filter(pk=res.data["id"]).update(entry_type=GateEntry.EntryType.RETURNABLE)
        self.assertEqual(self.client.get(f"/api/gate/process-chain/?kind=gate_entry&id={res.data['id']}").data, {"flow": None, "steps": []})

    def test_closed_customer_order_cannot_be_picked_but_job_work_has_no_qty_limit(self):
        ol = self.order_lines[self.plate.pk]
        res = self.client.post("/api/gate/entries/", {**self._gate_body_one(ol, "999999")}, format="json")
        self.assertEqual(res.status_code, 201, res.data)  # CMC's F4 mode: no balance limit on job work
        ol.order.status = "C"
        ol.order.save()
        res = self.client.post("/api/gate/entries/", {**self._gate_body_one(ol, "5", "X2")}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("is closed", str(res.data))

    def _gate_body_one(self, ol, qty, ch="X1"):
        return {"series": self.ge_series.pk, "entry_at": "2026-06-15T12:56:00+05:30", "entry_type": "JOB", "party": self.party.pk,
                "challan_no": ch, "challan_date": "2026-06-14", "invoice_value": "1", "delivery_mode": "HAND",
                "delivery_person": "Ramesh", "contact_no": "9800000000",
                "lines": [{"item": self.plate.pk, "order_line": ol.pk, "challan_qty": qty}]}
