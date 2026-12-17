"""ACC-01 service / expense bills and ACC-02 TDS, checked against High Tech's own CMC bills and vouchers.

Every expected figure below is CMC's (MBMAS / MBDATA for the bill, VDATA for the voucher, summed per ledger):

- MBID 732  A.K. ENGINEERING, ADMIN COST 8,980.15 at 18% to MANUFACTURING EXPENSES, round off +0.43, TDS 194C 1%:
            ledger 8,980.58 (round off folded in), CGST / SGST 808.21, TDS 89.80, supplier 10,507.20.
- MBID 723  same supplier: 12,535.80, round off -0.24, TDS 1% = 125.358 -> 125.36 (CMC keeps paise; the app used to
            round to 125).
- MBID 941  AONE COPIER (other state, company PAN): 6,980.13 IGST 18% = 1,256.42 to PRINTING AND STATIONARY,
            TDS 194I 2% = 139.60, round off +0.45.
- MBID 961  A.K. ENGINEERING booked under 194Q instead of the party's 194C: TDS 100.68 to the 194Q ledger.
- MBID 1284 S.S. FILLING STATION, non-GST: 90,107.00 to CNG GAS, no GST.
- MBID 1166 RAVINCO POWER CONTROL, fixed asset: 90,500 to PLANT & MACHINERY at 18%.
- MBID 1371 DEVEN GUEST HOUSE: ADMIN COST at 5% (2.5 + 2.5) to STAFF WELFARE: 2,800 each.
"""

from datetime import date
from decimal import Decimal as D
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase
from rest_framework.test import APIClient

from apps.accounts.models import AccountGroup, LedgerAccount, OpenItem, TdsSection
from apps.accounts.setup import ensure_tds_sections
from apps.core.models import Company, NumberSeries, State
from apps.masters.models import Hsn, HsnRate, Item, Party, Uom
from apps.purchase.models import PurchaseBill


class ServiceBillTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        c = cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")
        hsn = Hsn.objects.create(company=c, code="998898", description="Other services", is_service=True)
        HsnRate.objects.create(hsn=hsn, effective_from=date(2017, 7, 1), gst_rate=18)
        nos = Uom.objects.filter(company=c).first()
        cls.admin_cost = Item.objects.create(company=c, code="ID01A006", name="ADMIN COST", uom=nos, hsn=hsn, item_type="SRV")
        groups = {g.name: g for g in AccountGroup.objects.filter(company=c)}

        def ledger(code, name, group):
            return LedgerAccount.objects.create(company=c, code=code, name=name, group=groups[group])

        cls.mfg = ledger("DIRM001", "MANUFACTURING EXPENSES", "Direct Expenses")
        cls.printing = ledger("ADMP004", "PRINTING AND STATIONARY", "Indirect Expenses")
        cls.cng = ledger("DIRC003", "CNG GAS", "Direct Expenses")
        cls.plant = ledger("FASP01", "PLANT & MACHINERY", "Fixed Assets")
        cls.welfare = ledger("EMPS002", "STAFF WELFARE EXP", "Indirect Expenses")
        ensure_tds_sections(c)
        cls.s194c = TdsSection.objects.get(company=c, code="194C")
        cls.s194i = TdsSection.objects.get(company=c, code="194I")
        cls.s194q = TdsSection.objects.get(company=c, code="194Q")
        haryana, delhi = State.objects.get(code="06"), State.objects.get(code="07")

        def party(code, name, state, pan, **tds):
            return Party.objects.create(company=c, code=code, name=name, party_type="S", state=state, pan=pan,
                                        address1="-", city="Bawal", **tds)

        cls.ak = party("SC190146", "A.K. ENGINEERING (BAWAL)", haryana, "BGCPA2088P",
                       tds_applicable=True, tds_section=cls.s194c, tds_rate=D("1"))
        cls.aone = party("SC0218", "AONE COPIER SERVICES PVT LTD", delhi, "AAJCA0563A",
                         tds_applicable=True, tds_section=cls.s194i)
        cls.filling = party("SC00002", "S.S.FILLING STATION", haryana, "AAXPY1178N")
        cls.ravinco = party("SC02753", "RAVINCO POWER CONTROL PVT LTD", haryana, "AAOCR0727L")
        cls.deven = party("SC03297", "DEVENGUESTHOUSE&PG", haryana, "COLPP7136J")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        self.series = NumberSeries.objects.get(company=self.company, doc_type="PB")

    def _ok(self, res, code=200):
        self.assertEqual(res.status_code, code, getattr(res, "data", res.content))
        return res.data

    def _bill(self, party, when, bill_no, bill_date, lines, *, bill_type="E", **extra):
        body = {"series": self.series.pk, "date": when, "party": party.pk, "bill_no": bill_no, "bill_date": bill_date,
                "bill_type": bill_type,
                "lines": [{"item": self.admin_cost.pk, "qty": "1", "rate": rate, "account": acc.pk if acc else None,
                           "typed_gst_rate": gst} for acc, rate, gst in lines], **extra}
        return self._ok(self.client.post("/api/purchase/bills/", body, format="json"), 201)

    def _post(self, bill):
        return self._ok(self.client.post(f"/api/purchase/bills/{bill['id']}/post/"))

    def _net(self, bill):
        """Net amount per ledger (debit positive), as CMC's VDATA summed per AC_CODE."""
        out = {}
        for line in bill["voucher_lines"]:
            out[line["code"]] = out.get(line["code"], D(0)) + D(line["debit"]) - D(line["credit"])
        return out

    def _supplier(self, party):
        return LedgerAccount.objects.get(party=party).code

    # ------------------------------------------------------------ ACC-01

    def test_cmc_732_expense_ledger_round_off_and_194c(self):
        bill = self._bill(self.ak, "2026-04-28", "AK-II/26-27/0131", "2026-04-18", [(self.mfg, "8980.15", "18")], round_off="0.43")
        # Party profile filled in 194C at the party's 1% (the payload named no section).
        self.assertEqual((bill["tds_section_code"], D(bill["tds_rate"])), ("194C", D("1")))
        self.assertEqual((D(bill["cgst_amount"]), D(bill["sgst_amount"])), (D("808.21"), D("808.21")))
        self.assertEqual(D(bill["grand_total"]), D("10597.00"))
        self.assertEqual((D(bill["tds_amount"]), D(bill["net_payable"])), (D("89.80"), D("10507.20")))
        net = self._net(self._post(bill))
        self.assertEqual(net, {"ICGST": D("808.21"), "ISGST": D("808.21"), "DIRM001": D("8980.58"),
                               self._supplier(self.ak): D("-10507.20"), "TDS194C": D("-89.80")})
        item = OpenItem.objects.get(source_model="purchase.PurchaseBill", source_id=bill["id"])
        self.assertEqual(item.amount, D("10507.20"))

    def test_cmc_723_tds_in_paise(self):
        bill = self._bill(self.ak, "2026-04-25", "AK-II/26-27/0166", "2026-04-22", [(self.mfg, "12535.80", "18")], round_off="-0.24")
        self.assertEqual(D(bill["grand_total"]), D("14792.00"))
        self.assertEqual((D(bill["tds_amount"]), D(bill["net_payable"])), (D("125.36"), D("14666.64")))
        net = self._net(self._post(bill))
        self.assertEqual(net["DIRM001"], D("12535.56"))
        self.assertEqual(net["TDS194C"], D("-125.36"))
        self.assertEqual(net[self._supplier(self.ak)], D("-14666.64"))

    def test_cmc_941_inter_state_rent_194i_company_rate(self):
        # No rate on the party: the section's company rate (2%) applies because the PAN's 4th letter is C.
        bill = self._bill(self.aone, "2026-04-30", "TI/913/A/26-27", "2026-04-06", [(self.printing, "6980.13", "18")], round_off="0.45")
        self.assertEqual((bill["tds_section_code"], D(bill["tds_rate"])), ("194I", D("2")))
        self.assertEqual(D(bill["igst_amount"]), D("1256.42"))
        net = self._net(self._post(bill))
        self.assertEqual(net, {"IIGST": D("1256.42"), "ADMP004": D("6980.58"), self._supplier(self.aone): D("-8097.40"),
                               "TDS194I": D("-139.60")})

    def test_cmc_961_section_changed_on_the_bill(self):
        bill = self._bill(self.ak, "2026-05-30", "AK-II/26-27/0455", "2026-05-22", [(self.mfg, "10068.31", "18")], round_off="0.39",
                          tds_section=self.s194q.pk, tds_rate="1")
        net = self._net(self._post(bill))
        self.assertEqual(net["TDS194Q"], D("-100.68"))
        self.assertNotIn("TDS194C", net)
        self.assertEqual(net[self._supplier(self.ak)], D("-11780.32"))
        self.assertEqual(net["DIRM001"], D("10068.70"))

    def test_cmc_1284_non_gst(self):
        bill = self._bill(self.filling, "2026-06-30", "2286", "2026-06-30", [(self.cng, "90107", "18")], non_gst=True)
        self.assertEqual(bill["supply_kind"], "NIL")
        self.assertEqual(D(bill["grand_total"]), D("90107.00"))
        self.assertEqual(self._net(self._post(bill)), {"DIRC003": D("90107.00"), self._supplier(self.filling): D("-90107.00")})

    def test_cmc_1166_fixed_asset_and_1371_five_percent(self):
        bill = self._bill(self.ravinco, "2026-06-29", "RPC/54/2026-27", "2026-06-13", [(self.plant, "90500", "18")])
        self.assertEqual(self._net(self._post(bill)), {"ICGST": D("8145.00"), "ISGST": D("8145.00"), "FASP01": D("90500.00"),
                                                       self._supplier(self.ravinco): D("-106790.00")})
        bill = self._bill(self.deven, "2026-08-03", "D/26-27/26", "2026-08-02", [(self.welfare, "112000", "5")])
        self.assertEqual(self._net(self._post(bill)), {"ICGST": D("2800.00"), "ISGST": D("2800.00"), "EMPS002": D("112000.00"),
                                                       self._supplier(self.deven): D("-117600.00")})

    def test_lines_to_several_ledgers_and_service_bill_to_purchase(self):
        # Two ledgers: each line to its own; round off and other add to the larger one (CMC folds them in).
        bill = self._bill(self.ravinco, "2026-07-01", "MIX-1", "2026-07-01",
                          [(self.mfg, "1000", "18"), (self.welfare, "250", "12")], round_off="0.10", other_add="5")
        net = self._net(self._post(bill))
        self.assertEqual(net["DIRM001"], D("1005.10"))
        self.assertEqual(net["EMPS002"], D("250.00"))
        self.assertEqual(net["ICGST"], D("105.00"))  # 90 + 15
        # A service bill with no ledger goes to Purchase within state (459 CMC service bills do).
        bill = self._bill(self.ravinco, "2026-07-02", "SRV-1", "2026-07-02", [(None, "334470", "18")], bill_type="S")
        net = self._net(self._post(bill))
        self.assertEqual(net["PURCHASE"], D("334470.00"))
        self.assertEqual(net[self._supplier(self.ravinco)], D("-394674.60"))

    def test_no_itc_puts_gst_into_each_ledger(self):
        bill = self._bill(self.ravinco, "2026-07-03", "NOITC", "2026-07-03", [(self.mfg, "1000", "18"), (self.welfare, "100", "5")],
                          itc_eligible=False)
        net = self._net(self._post(bill))
        self.assertEqual((net["DIRM001"], net["EMPS002"]), (D("1180.00"), D("105.00")))
        self.assertNotIn("ICGST", net)

    def test_rules_of_the_bill_types(self):
        body = {"series": self.series.pk, "date": "2026-07-01", "party": self.ravinco.pk, "bill_no": "X", "bill_date": "2026-07-01"}
        line = {"item": self.admin_cost.pk, "qty": "1", "rate": "100"}
        cases = [
            ({"bill_type": "M"}, {**line, "typed_gst_rate": "5"}),            # material: rate from HSN only
            ({"bill_type": "E"}, line),                                       # expense: ledger needed
            ({"bill_type": "E"}, {**line, "account": self.mfg.pk, "typed_gst_rate": "7"}),  # not a GST rate
            ({"bill_type": "E"}, {**line, "account": LedgerAccount.system(self.company, "INPUT_CGST").pk}),
            ({"bill_type": "E"}, {**line, "account": LedgerAccount.objects.get(company=self.company, code="BANK01").pk}),
            ({"bill_type": "E"}, {**line, "account": LedgerAccount.objects.get(party=self.ak).pk if LedgerAccount.objects.filter(party=self.ak).exists()
                                   else LedgerAccount.objects.get(company=self.company, code="CAPITAL").pk}),
        ]
        for head, l in cases:
            res = self.client.post("/api/purchase/bills/", {**body, **head, "lines": [l]}, format="json")
            self.assertEqual(res.status_code, 400, (head, l, res.data))
        # Another unit's ledger cannot be used either.
        other = LedgerAccount.objects.filter(company__code="HT2", system_key="PURCHASE").first()
        res = self.client.post("/api/purchase/bills/", {**body, "bill_type": "E", "lines": [{**line, "account": other.pk}]}, format="json")
        self.assertEqual(res.status_code, 400)

    def test_calculate_preview_with_typed_rate_and_non_gst(self):
        body = {"date": "2026-07-01", "party": self.ravinco.pk, "lines": [{"item": self.admin_cost.pk, "qty": "1", "rate": "1000", "gst_rate": "12"}],
                "tds_rate": "1"}
        res = self._ok(self.client.post("/api/purchase/calculate/", body, format="json"))
        self.assertEqual((D(res["cgst_amount"]), D(res["tds_amount"])), (D("60.00"), D("10.00")))
        res = self._ok(self.client.post("/api/purchase/calculate/", {**body, "non_gst": True}, format="json"))
        self.assertEqual(D(res["cgst_amount"]), D(0))

    # ------------------------------------------------------------ ACC-02

    def test_party_profile_and_tds_register(self):
        party = self._ok(self.client.get(f"/api/masters/parties/{self.ak.pk}/"))
        self.assertEqual((party["tds_section_code"], party["tds_default_rate"]), ("194C", "1.000"))
        res = self.client.patch(f"/api/masters/parties/{self.filling.pk}/", {"tds_applicable": True}, format="json")
        self.assertEqual(res.status_code, 400)  # applicable needs a section
        for args in [(self.ak, "2026-04-28", "AK-II/26-27/0131", "2026-04-18", [(self.mfg, "8980.15", "18")], "0.43"),
                     (self.ak, "2026-04-25", "AK-II/26-27/0166", "2026-04-22", [(self.mfg, "12535.80", "18")], "-0.24"),
                     (self.aone, "2026-04-30", "TI/913/A/26-27", "2026-04-06", [(self.printing, "6980.13", "18")], "0.45")]:
            self._post(self._bill(*args[:5], round_off=args[5]))
        self._post(self._bill(self.ravinco, "2026-04-29", "NOTDS", "2026-04-29", [(self.plant, "100", "18")]))  # no TDS: not listed
        reg = self._ok(self.client.get("/api/accounts/reports/tds-register/?from=2026-04-01&to=2026-04-30"))
        self.assertEqual(len(reg["rows"]), 3)
        self.assertEqual(D(reg["total"]), D("354.76"))
        summary = {(r["section"], r["deductee"]): (r["bills"], D(r["base"]), D(r["tds"])) for r in reg["summary"]}
        self.assertEqual(summary[("194C", "Other")], (2, D("21515.95"), D("215.16")))
        self.assertEqual(summary[("194I", "Company")], (1, D("6980.13"), D("139.60")))
        reg = self._ok(self.client.get(f"/api/accounts/reports/tds-register/?from=2026-04-01&to=2026-04-30&section={self.s194i.pk}"))
        self.assertEqual([r["bill_no"] for r in reg["rows"]], ["TI/913/A/26-27"])
        sections = self._ok(self.client.get("/api/accounts/tds-sections/"))
        self.assertEqual({s["code"] for s in sections}, {"194C", "194J", "194I", "194H", "194Q"})

    def test_no_profile_no_tds_and_explicit_zero_kept(self):
        bill = self._bill(self.ravinco, "2026-07-05", "P1", "2026-07-05", [(self.plant, "1000", "18")])
        self.assertEqual((bill["tds_section"], D(bill["tds_amount"])), (None, D(0)))
        # The user cleared TDS on a bill of a TDS party: the profile does not put it back.
        bill = self._bill(self.ak, "2026-07-05", "P2", "2026-07-05", [(self.mfg, "1000", "18")], tds_section=None, tds_rate="0")
        self.assertEqual(D(bill["tds_amount"]), D(0))
        self.assertEqual(PurchaseBill.objects.get(pk=bill["id"]).tds_section_id, None)
