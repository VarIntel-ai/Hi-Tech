"""Phase 0: new documents give the same numbers as CMC on High Tech's real bills.

Fixtures are real High Tech documents from CMC (EM25 BILLMAS/BILLDATA, BILLMAS_DC/BILLDATA_DC, MRMAS):
- CJ 6298 of 20-Sep-2025: job work SAC 998898 at 12%, the day before the rate went to 18%.
- CJ 6483 of 24-Sep-2025: 998898 at 18%. A CGST of 484.785 comes out 484.78 (half to even).
- CJ 3038 of 8-Jun-2026: 998898 at 18%, customer on 999 credit days, due 3-Mar-2029, no round-off.
- Credit note 02/72 of 27-Dec-2025: CGST of 3009.285 comes out 3009.29 (notes round half up in CMC).
- Receipts MRMAS 261991 / 261953: value typed from the challan, rate = round(value / received qty, 2).
"""

import tempfile
from datetime import date
from decimal import ROUND_HALF_UP, Decimal as D
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase
from rest_framework.test import APIClient

from apps.accounts.models import OpenItem
from apps.core.models import Company, NumberSeries
from apps.gate.serializers import receipt_line_rate_value
from apps.gst import payload
from apps.masters.models import Hsn, HsnRate, Item, Location, Party
from apps.sales import tax
from apps.sales.models import SalesInvoice

from . import test_gate

# (qty, rate, taxable, CMC CGST = SGST) per line; header (taxable, CGST, SGST, bill total)
CJ_6298 = ("2025-09-20", [("519", "3.25", "1686.75", "101.20"), ("234", "5.65", "1322.10", "79.33"),
                          ("352", "2.54", "894.08", "53.64")], ("3902.93", "234.17", "234.17", "4371.27"))
CJ_6483 = ("2025-09-24", [("360", "4.76", "1713.60", "154.22"), ("630", "8.55", "5386.50", "484.78"),
                          ("1500", "21.85", "32775.00", "2949.75")], ("39875.10", "3588.75", "3588.75", "47052.60"))
CJ_3038 = ("2026-06-08", [("330", "3.25", "1072.50", "96.52"), ("1302", "5.65", "7356.30", "662.07"),
                          ("418", "8.29", "3465.22", "311.87")], ("11894.02", "1070.46", "1070.46", "14034.94"))
CN_02_72 = ("2025-12-27", [("150", "222.91", "33436.50", "3009.29")], ("33436.50", "3009.29", "3009.29", "39455.08"))


def _csv(text):
    fh = tempfile.NamedTemporaryFile("w", suffix=".csv", delete=False)
    fh.write(text)
    fh.close()
    return fh.name


class _Seeded(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")

    def _load_rates(self, *extra):
        out = StringIO()
        call_command("load_cmc_hsn_rates", "--company", self.company.code, *extra, stdout=out)
        return out.getvalue()

    def _hsn(self, code):
        return Hsn.objects.get_or_create(company=self.company, code=code, defaults={"description": code})[0]


class HsnRateHistoryTests(_Seeded):
    def setUp(self):
        self.sac = self._hsn("998898")
        self.jw = self._hsn("9988")
        HsnRate.objects.filter(hsn=self.jw).delete()
        HsnRate.objects.create(hsn=self.jw, effective_from=date(2017, 7, 1), gst_rate=18)  # what the app had
        self.alu = self._hsn("76169910")

    def test_998898_without_history_cannot_be_billed(self):
        with self.assertRaisesMessage(Exception, "No GST rate set for HSN 998898"):
            self.sac.rate_on(date(2026, 6, 8))

    def test_history_from_cmc(self):
        self._load_rates()
        rate = lambda hsn, d: hsn.rate_on(date.fromisoformat(d)).gst_rate
        self.assertEqual(rate(self.sac, "2025-04-01"), 12)
        self.assertEqual(rate(self.sac, "2025-09-21"), 12)
        self.assertEqual(rate(self.sac, "2025-09-22"), 18)
        self.assertEqual(rate(self.sac, "2026-12-10"), 18)
        # 9988: CMC charged 12% (revision 5, Mar-2021) where the app said 18% from 2017, and 18% from 22-Sep-2025
        # (its bills of 9988 parts: 12% up to May-2025, 18% from Oct-2025; CMC's tax master was never revised)
        self.assertEqual(rate(self.jw, "2025-09-21"), 12)
        self.assertEqual(rate(self.jw, "2025-09-22"), 18)
        self.assertEqual(rate(self.alu, "2025-04-01"), 18)

    def test_running_again_changes_nothing_and_dry_run_saves_nothing(self):
        HsnRate.objects.filter(hsn=self.sac).delete()
        out = self._load_rates("--dry-run")
        self.assertIn("Dry run", out)
        self.assertFalse(self.sac.rates.exists())
        self._load_rates()
        before = list(HsnRate.objects.filter(hsn__company=self.company).order_by("pk").values_list("hsn__code", "effective_from", "gst_rate"))
        out = self._load_rates()
        self.assertIn(f"{self.company.code}: 0 rates added, 0 changed, 0 removed", out)
        after = list(HsnRate.objects.filter(hsn__company=self.company).order_by("pk").values_list("hsn__code", "effective_from", "gst_rate"))
        self.assertEqual(before, after)

    def test_codes_not_in_cmc_are_left_alone_and_reported(self):
        odd = self._hsn("85122099")
        self.assertIn("no GST rate today for 85122099", self._load_rates())
        self.assertFalse(odd.rates.exists())

    def test_cmc_bills_on_both_sides_of_22_sep_2025(self):
        """Recalculate CJ 6298 (12%) and CJ 6483 (18%) with the loaded rate on the bill date: CMC's tax to the paise."""
        self._load_rates()
        for when, lines, (taxable, cgst, sgst, total) in (CJ_6298, CJ_6483):
            gst = self.sac.rate_on(date.fromisoformat(when)).gst_rate
            t = tax.compute_document([tax.LineIn(D(q), D(r), gst) for q, r, *_ in lines], tax.INTRA, round_off=False,
                                     tax_rounding=tax.BILL_TAX_ROUNDING)
            self.assertEqual([(str(o.taxable_value), str(o.cgst_amount), str(o.sgst_amount)) for o in t.lines],
                             [(v, c, c) for *_, v, c in lines], when)
            self.assertEqual((str(t.taxable_value), str(t.cgst_amount), str(t.sgst_amount), str(t.grand_total), t.round_off),
                             (taxable, cgst, sgst, total, 0), when)


class HalfPaiseTests(TestCase):
    """CMC rounds a tax on exactly half a paise to even on bills, and half up on notes."""

    def _cgst(self, case, rounding):
        _, lines, _ = case
        rate = D(18)
        t = tax.compute_document([tax.LineIn(D(q), D(r), rate) for q, r, *_ in lines], tax.INTRA, round_off=False, tax_rounding=rounding)
        return [str(o.cgst_amount) for o in t.lines], str(t.grand_total)

    def test_bill_line_half_to_even(self):
        cgst, total = self._cgst(CJ_6483, tax.BILL_TAX_ROUNDING)
        self.assertEqual(cgst, ["154.22", "484.78", "2949.75"])
        self.assertEqual(total, "47052.60")
        # Half up would give 484.79 and a bill 2 paise off CMC
        self.assertEqual(self._cgst(CJ_6483, ROUND_HALF_UP), (["154.22", "484.79", "2949.75"], "47052.62"))

    def test_note_line_half_up(self):
        cgst, total = self._cgst(CN_02_72, tax.NOTE_TAX_ROUNDING)
        self.assertEqual((cgst, total), (["3009.29"], "39455.08"))

    def test_bill_line_as_a_double(self):
        # CJ 237 of 7-Apr-2026, CGST 9%: 1525.50 x 9 / 100 is 137.29499.. as a double, so CMC shows 137.29 (exact
        # half to even would give 137.30) and the bill's CGST is 228.04
        t = tax.compute_document([tax.LineIn(D("84"), D("8.29"), D(18)), tax.LineIn(D("96"), D("3.25"), D(18)),
                                  tax.LineIn(D("270"), D("5.65"), D(18))], tax.INTRA, round_off=False,
                                 tax_rounding=tax.BILL_TAX_ROUNDING)
        self.assertEqual([str(o.cgst_amount) for o in t.lines], ["62.67", "28.08", "137.29"])
        self.assertEqual(t.cgst_amount, D("228.04"))

    def test_igst_half_to_even(self):
        # IGST 18% on 1012.25 = 182.205: CMC bills give 182.20
        self.assertEqual(tax._split_tax(D("1012.25"), D(18), tax.INTER, tax.BILL_TAX_ROUNDING)[2], D("182.20"))


class PostedBillTests(_Seeded):
    """A job work bill posted in the app, round-off off and credit days loaded: CMC's total, due date and e-invoice."""

    def setUp(self):
        c = self.company
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(c.pk))
        self.sac = self._hsn("998898")
        self._load_rates()
        self.party = Party.objects.get(company=c, code="C001")  # Haryana, like High Tech: CGST + SGST
        base = Item.objects.get(company=c, code="HT-BRK-101")
        self.items = []
        for n in range(3):
            item = Item.objects.get(pk=base.pk)
            item.pk, item.code, item.name, item.hsn = None, f"JW-{n}", f"Job work {n}", self.sac
            item.item_type, item.is_stocked = Item.ItemType.SERVICE, False
            item.save()
            self.items.append(item)
        self.fgs = Location.objects.get(company=c, code="FGS")

    def _post_invoice(self, case=CJ_3038):
        when, lines, _ = case
        body = {"series": NumberSeries.objects.get(company=self.company, doc_type="SI", code="GST").pk, "date": when,
                "party": self.party.pk, "location": self.fgs.pk,
                "lines": [{"item": item.pk, "qty": q, "rate": r} for item, (q, r, *_) in zip(self.items, lines)]}
        res = self.client.post("/api/sales/invoices/", body, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        res = self.client.post(f"/api/sales/invoices/{res.data['id']}/post/")
        self.assertEqual(res.status_code, 200, res.data)
        return SalesInvoice.objects.get(pk=res.data["id"])

    def _load_credit_days(self, days):
        call_command("load_cmc_credit_days", "--company", self.company.code,
                     "--csv", _csv(f"ac_code,cr_days\n{self.party.code},{days}\nSD99999,30\n"), stdout=StringIO())

    def test_round_off_off_gives_cmc_total_due_date_and_einvoice(self):
        Company.objects.filter(pk=self.company.pk).update(round_off_invoice=False)
        self._load_credit_days(999)
        inv = self._post_invoice()
        _, _, (taxable, cgst, sgst, total) = CJ_3038
        self.assertEqual((str(inv.taxable_value), str(inv.cgst_amount), str(inv.sgst_amount), str(inv.grand_total), inv.round_off),
                         (taxable, cgst, sgst, total, 0))
        self.assertEqual(inv.due_date, date(2029, 3, 3))  # CMC P_DO
        item = OpenItem.objects.get(source_model=SalesInvoice._meta.label, source_id=inv.pk)
        self.assertEqual((item.due_date, str(item.amount)), (date(2029, 3, 3), total))
        values = payload.build(inv)["ValDtls"]
        self.assertEqual((values["RndOffAmt"], values["TotInvVal"]), (0, float(total)))

    def test_round_off_on_differs_from_cmc(self):
        Company.objects.filter(pk=self.company.pk).update(round_off_invoice=True)
        inv = self._post_invoice()
        self.assertEqual((str(inv.grand_total), str(inv.round_off)), ("14035.00", "0.06"))

    def test_credit_note_total_without_round_off(self):
        """CN 02/72 against a bill of the same rate: CMC's tax and total, rounded half up as CMC notes are."""
        Company.objects.filter(pk=self.company.pk).update(round_off_invoice=False)
        inv = self._post_invoice(("2026-06-08", [("200", "222.91", "", "")], None))
        res = self.client.post("/api/sales/notes/", {
            "note_type": "CN", "series": NumberSeries.objects.get(company=self.company, doc_type="CN").pk, "date": "2026-06-20",
            "party": self.party.pk, "reason": "RATE", "against_invoice": inv.pk, "location": self.fgs.pk,
            "lines": [{"item": self.items[0].pk, "qty": "150", "rate": "222.91"}]}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        _, _, (taxable, cgst, sgst, total) = CN_02_72
        self.assertEqual((res.data["taxable_value"], res.data["cgst_amount"], res.data["sgst_amount"], res.data["grand_total"]),
                         (taxable, cgst, sgst, total))

    def test_debit_note_due_after_credit_days_credit_note_on_its_date(self):
        self._load_credit_days(45)
        inv = self._post_invoice()
        series = {t: NumberSeries.objects.filter(company=self.company, doc_type=t).first() for t in ("CN", "DN")}
        for note_type, due in (("DN", date(2026, 8, 4)), ("CN", date(2026, 6, 20))):
            if series[note_type] is None:
                continue
            res = self.client.post("/api/sales/notes/", {
                "note_type": note_type, "series": series[note_type].pk, "date": "2026-06-20", "party": self.party.pk,
                "reason": "RATE", "against_invoice": inv.pk, "location": self.fgs.pk,
                "lines": [{"item": self.items[0].pk, "qty": "1", "rate": "1"}]}, format="json")
            self.assertEqual(res.status_code, 201, res.data)
            res = self.client.post(f"/api/sales/notes/{res.data['id']}/post/")
            self.assertEqual(res.status_code, 200, res.data)
            self.assertEqual(OpenItem.objects.get(source_id=res.data["id"], doc_type=note_type).due_date, due, note_type)


    def test_loaded_bill_gets_cmc_due_date(self):
        inv = self._post_invoice()  # stands in for a bill loaded from CMC with its own number
        bills = _csv(f"number,due_date\n{inv.number},2029-03-03\nCJ/26-27/999999,2026-01-01\n")
        days = _csv("ac_code,cr_days\n")
        out = StringIO()
        call_command("load_cmc_credit_days", "--company", self.company.code, "--csv", days, "--bills", bills, stdout=out)
        self.assertIn("due date changed on 1 bills; 1 numbers not in the app", out.getvalue())
        inv.refresh_from_db()
        self.assertEqual(inv.due_date, date(2029, 3, 3))
        for item in OpenItem.objects.filter(source_model=SalesInvoice._meta.label, source_id=inv.pk):
            self.assertEqual(item.due_date, date(2029, 3, 3))


class CreditDaysLoaderTests(_Seeded):
    def test_credit_days_and_due_dates(self):
        party = Party.objects.get(company=self.company, code="C001")
        Party.objects.filter(pk=party.pk).update(credit_days=0)
        days = _csv("ac_code,cr_days\nC001,200\nSD00143,999\n")
        out = StringIO()
        call_command("load_cmc_credit_days", "--company", self.company.code, "--csv", days, stdout=out)
        self.assertIn("credit days changed on 1 parties; 1 CMC codes not in the app", out.getvalue())
        party.refresh_from_db()
        self.assertEqual(party.credit_days, 200)
        out = StringIO()
        call_command("load_cmc_credit_days", "--company", self.company.code, "--csv", days, "--dry-run", stdout=out)
        self.assertIn("changed on 0 parties", out.getvalue())

    def test_bad_csv_is_refused(self):
        with self.assertRaisesMessage(Exception, "needs columns ac_code, cr_days"):
            call_command("load_cmc_credit_days", "--company", self.company.code, "--csv", _csv("code,days\nC001,3\n"), stdout=StringIO())


class ReceiptRateFromValueTests(TestCase):
    def test_cmc_receipts(self):
        # MRMAS 261991, 261953, 261952: value typed, rate = round(value / received, 2)
        for received, value, rate in (("513", "41119.36", "80.15"), ("1726", "150357.38", "87.11"), ("1920", "85768.70", "44.67")):
            self.assertEqual(receipt_line_rate_value(D(received), D(received), None, value), (D(rate), D(value)))

    def test_nothing_received_uses_challan_qty(self):
        self.assertEqual(receipt_line_rate_value(D(0), D("600"), "0", "24360"), (D("40.60"), D("24360.00")))

    def test_typed_rate_still_fills_value(self):
        self.assertEqual(receipt_line_rate_value(D("808"), D("808"), "360", "0"), (D(360), D("290880.00")))
        self.assertEqual(receipt_line_rate_value(D("10"), D("10"), "2", "25"), (D(2), D("25.00")))  # both typed: both stand


class ReceiptApiTests(test_gate.GateFlowTests):
    """Saving a receipt with only the value typed stores CMC's rate (it flows on to stock and the NRGP line)."""

    def test_value_only_line_gets_rate(self):
        entry = self._gate_entry()
        res = self.client.post("/api/gate/job-work-receipts/", {
            "series": self.jr_series.pk, "date": "2026-06-15", "gate_entry": entry["id"],
            "lines": [
                {"gate_line": entry["lines"][0]["id"], "received_qty": "513", "rate": "0", "value": "41119.36", "location": self.jws.pk, "rack": "R1"},
                {"gate_line": entry["lines"][1]["id"], "received_qty": "808", "rate": "360", "location": self.jws.pk, "rack": "R1"},
            ]}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        a, b = res.data["lines"]
        self.assertEqual((D(a["rate"]), D(a["value"])), (D("80.15"), D("41119.36")))
        self.assertEqual((D(b["rate"]), D(b["value"])), (D(360), D("290880.00")))
