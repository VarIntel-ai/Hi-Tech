"""Phase 4 masters: STK-03 item groups, STK-06 official HSN list, SYS-11 PIN code -> state, ACC-05 party extras.

Fixtures are real High Tech CMC rows (EM25, 17-Dec-2026), exported with the SELECTs in each load command's docstring.
"""

import os
import tempfile
from datetime import date
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.core.management import call_command
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.core.models import Company, NumberSeries, Pincode, State
from apps.core.pincodes import check_eway_bill, mismatch, normalise_state_name
from apps.gst.models import EInvoice, EwayBill
from apps.gst.services import process_due
from apps.masters.models import Hsn, HsnCatalog, Item, ItemGroup, Location, Party

# NSGroup, all 14 rows (G_CODE G_NAME RSF_CODE I_YN PRE_FIX F_NOD PRE_CH INSPREQ P_G_CODE P_S)
ITEM_GROUPS = """G_CODE	G_NAME	RSF_CODE	I_YN	PRE_FIX	F_NOD	PRE_CH	INSPREQ	P_G_CODE	P_S
ASST	FIXED ASSETS	R	0		0	0	1		P
BOP	BOP ITEMS	R	1	BOP	4	0	1	BOP1	S
BOP1	BOUGHTOUT PARTS	R	1		0	0	1		P
CON	CONSUMABLES	R	1	CON	4	0	1	CON1	S
CON1	CONSUMABLES	R	1		0	0	1		P
DE01	DIRECT EXPENSE	S	1		0	0	1		P
F & F	FURNITURE & FITTING	R	0	F&F	3	1	1	ASST	S
FIN	FINISHED GOODS	F	1	FIN	3	1	1	SA02	S
ID01	INDIRECT EXPENSE	S	0		0	0	1		P
JW01	JOB WORK ITEM	F	1		0	0	1		P
P&M	PLANT & MACHINERY	R	0	PLM	3	1	1	ASST	S
RM01	RAW MATERIAL	R	1		0	0	1		P
RWS	RAW MATERIAL	R	1	RWS	4	0	1	RM01	S
SA02	FINISHED GOODS	F	0		0	0	0		P
"""

# NITEM (ITEM_CODE COMP_CD SG_CODE G_CODE INSPREQ): CMC's F & F items whose names start with D, the first consumables
# (CON0003 and CON0009 do not need inspection although their group does), a 5-digit CON code and a finished good.
ITEM_LINKS = """ITEM_CODE	COMP_CD	SG_CODE	G_CODE	INSPREQ
120207802818	EM	FIN	SA02	0
CON0001	EM	CON	CON1	1
CON0002	EM	CON	CON1	1
CON0003	EL	CON	CON1	0
CON0009	EM	CON	CON1	0
CON00099	EL	CON	CON1	0
CON000235	EL	JW01		0
F&FD001	EL	F & F	ASST	0
F&FD002	EL	F & F	ASST	0
F&FD003	EL	F & F	ASST	0
F&FD004	EL	F & F	ASST	0
NOT-IN-APP	EM	JW01	JW01	0
"""
ITEM_NAMES = {"120207802818": "120207802818 HEAT SINK", "CON0001": "DIESEL", "CON0002": "TMC EX COVER",
              "CON0003": "FILTER PAPER 52X16 (NAVEEN RASAYAN)", "CON0009": "BASE MOTOR CEDAR ANODIZING",
              "CON00099": "THIMBLE 70 MM", "CON000235": "CONSUMABLE JOB PART", "F&FD001": "DOUBLE BED (N)",
              "F&FD002": "DRESSING TABLE (N)", "F&FD003": "DINING TABLE (N)", "F&FD004": "DUSTBIN 100 LTRS"}

# MASTER_HSN rows (12099 is one of CMC's two 5-digit codes)
HSN_ROWS = """HSN_CODE	HSN_DESC
0101	LIVE HORSES, ASSES, MULES AND HINNIES - HORSES:
01011010	LIVE HORSES, ASSES, MULES AND HINNIES PURE-BRED BREEDING ANIMALS HORSES
12099	SEEDS, FRUIT AND SPORES, OF A KIND USED FOR SOWING
7616	OTHER ARTICLES OF ALUMINIUM
76169990	OTHER ARTICLES OF ALUMINIUM - OTHER : OTHER : OTHER
9987	MAINTENANCE,REPAIR AND INSTALLATION(EXCEPT CONSTRUCTION)SERVICES
998711	MAINTENANCE AND REPAIR SERVICES OF FABRICATED METAL PRODUCTS, EXCEPT MACHINERY AND EQUIPMENT.
"""

# MASTER_PINCODE rows (140105 is in both Chandigarh and Punjab)
PIN_ROWS = """PIN_CODE	STATE_NAME
110001	DELHI
121002	HARYANA
121003	HARYANA
121004	HARYANA
122001	HARYANA
123501	HARYANA
140105	CHANDIGARH
140105	PUNJAB
201301	UTTAR PRADESH
"""

# ACMAS (COMP_CD EM) rows with district, CIN, IEC, print name or a third contact
PARTY_ROWS = """AC_CODE	AC_NAME	AC_NAME_L	DISTRICT	CIN_NO	IEC_NO	CONT_P3	PHONE3	E_MAIL3
56565	CONCEPT RETAIL		GURGAON				0
SC0008	SHRI BALAJI D.M. WATER SUPPLY					ARVIND (PROP)	9050877997
SC52505	INDRAPRASTH GAS LIMITED-LPG GAS	SC5254					0
SD0000067	H-D MOTOR COMPANY INDIA PRIVATE LTD			U3599DL2009PTC192109			0
SD000046	SAMVARDHANA MOTHERSON AUTO COMPONENT PVT. LTD				0515025321		0
SD00050	VICTURA TECHNOLOGIES PRIVATE LIMITED			U34300DL1991PTC203627			0
SD0012252	ROOP AUTO FORGE PVT. LTD.					SONU KUMAR	9050180458	rsmdrsmd@gmail.com
SD00131	YKK INDIA PVT LTD					PRINCE.PANDEY@YKKINDIA.COM	0	krishan.yadav@ykkindia.com
"""


def write(folder, name, text):
    path = os.path.join(folder, name)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)
    return path


def run(command, **kwargs):
    out = StringIO()
    call_command(command, stdout=out, **kwargs)
    return out.getvalue()


def counts(output):
    return dict(line.rsplit(": ", 1) for line in output.splitlines() if ": " in line and line.rsplit(": ", 1)[1].isdigit())


class SeededTest(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        self.dir = tempfile.mkdtemp()


class ItemGroupTests(SeededTest):
    def _items(self):
        any_item = Item.objects.filter(company=self.company).first()
        for code, name in ITEM_NAMES.items():
            Item.objects.create(company=self.company, code=code, name=name, uom=any_item.uom, hsn=any_item.hsn)

    def _load(self, **kwargs):
        write(self.dir, "item_groups.tsv", ITEM_GROUPS)
        write(self.dir, "item_group_links.tsv", ITEM_LINKS)
        return counts(run("load_cmc_item_groups", dir=self.dir, company="HT1", **kwargs))

    def test_loader_groups_and_items(self):
        self._items()
        dry = self._load(dry_run=True)
        self.assertEqual(dry["groups added"], "14")
        self.assertFalse(ItemGroup.objects.exists())

        first = self._load()
        self.assertEqual(first["groups in the file"], "14")
        self.assertEqual(first["groups added"], "14")
        self.assertEqual(first["items put in their group"], "11")
        self.assertEqual(first["CMC items not in the app"], "1")  # NOT-IN-APP
        self.assertEqual(first["items in F & F"], "4")
        self.assertEqual(first["items in JW01"], "1")  # CON000235: no SG_CODE, its G_CODE

        groups = {g.code: g for g in ItemGroup.objects.filter(company=self.company)}
        ff, con, fin = groups["F & F"], groups["CON"], groups["FIN"]
        self.assertEqual((ff.parent.code, ff.code_prefix, ff.prefix_digits, ff.prefix_name_letter, ff.is_stocked), ("ASST", "F&F", 3, True, False))
        self.assertEqual((con.parent.code, con.code_prefix, con.prefix_digits, con.prefix_name_letter, con.needs_inspection),
                         ("CON1", "CON", 4, False, True))
        self.assertEqual(fin.parent.code, "SA02")
        self.assertFalse(groups["SA02"].needs_inspection)
        self.assertIsNone(groups["JW01"].parent)
        self.assertEqual(Item.objects.get(company=self.company, code="120207802818").group.code, "FIN")
        # Items keep their own inspection flag: the group's applies to new items only.
        self.assertFalse(Item.objects.get(company=self.company, code="CON0003").needs_inspection)

        again = self._load()
        self.assertEqual(again["groups added"], "0")
        self.assertEqual(again["groups changed"], "0")
        self.assertEqual(again["groups already as CMC"], "14")
        self.assertEqual(again["items put in their group"], "0")
        self.assertEqual(again["items already in their group"], "11")

    def test_next_code_as_cmc(self):
        self._items()
        self._load()
        groups = {g.code: g for g in ItemGroup.objects.filter(company=self.company)}
        # CON0001..CON0009 exist; CON00099 has 5 digits, so it is not one of the group's numbers.
        self.assertEqual(groups["CON"].next_code(), "CON0010")
        # F & F: prefix + the name's first letter + 3 digits, numbered per letter (CMC F&FD001..F&FD004).
        self.assertEqual(groups["F & F"].next_code("DESK 4 FT"), "F&FD005")
        self.assertEqual(groups["F & F"].next_code("almirah steel"), "F&FA001")
        self.assertEqual(groups["F & F"].next_code(""), "")
        self.assertEqual(groups["JW01"].next_code("ANY"), "")  # no prefix: codes typed by hand
        res = self.client.get(f"/api/masters/item-groups/{groups['CON'].pk}/")
        self.assertEqual(res.data["next_code"], "CON0010")
        res = self.client.get(f"/api/masters/item-groups/{groups['F & F'].pk}/next-code/", {"name": "Dining chair"})
        self.assertEqual(res.data["code"], "F&FD005")

    def test_item_create_takes_code_and_settings_from_group(self):
        self._items()
        self._load()
        con = ItemGroup.objects.get(company=self.company, code="CON")
        ff = ItemGroup.objects.get(company=self.company, code="F & F")
        some = Item.objects.filter(company=self.company).first()
        body = {"name": "COTTON WASTE", "group": con.pk, "uom": some.uom_id, "hsn": some.hsn_id, "item_type": "CON"}
        res = self.client.post("/api/masters/items/", {**body, "code": ""}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["code"], "CON0010")
        self.assertTrue(res.data["needs_inspection"])  # CON: INSPREQ 1
        self.assertEqual(res.data["group_code"], "CON")
        # The next one follows; an inspection flag sent by the form wins over the group's.
        res = self.client.post("/api/masters/items/", {**body, "name": "GLOVES", "needs_inspection": False}, format="json")
        self.assertEqual((res.status_code, res.data["code"], res.data["needs_inspection"]), (201, "CON0011", False))
        # A typed code is kept.
        res = self.client.post("/api/masters/items/", {**body, "name": "TAPE", "code": "CON-TAPE"}, format="json")
        self.assertEqual(res.data["code"], "CON-TAPE")
        # F & F: not stocked, code from the name's first letter.
        res = self.client.post("/api/masters/items/", {**body, "group": ff.pk, "name": "Dining chair", "item_type": "CON"}, format="json")
        self.assertEqual((res.status_code, res.data["code"], res.data["is_stocked"]), (201, "F&FD005", False))
        # A group without prefix needs a typed code.
        jw = ItemGroup.objects.get(company=self.company, code="JW01")
        res = self.client.post("/api/masters/items/", {**body, "group": jw.pk, "name": "PART X"}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("code", res.data)

    def test_group_screen_rules(self):
        res = self.client.post("/api/masters/item-groups/", {"code": "asst", "name": "FIXED ASSETS"}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["code"], "ASST")
        parent = res.data["id"]
        res = self.client.post("/api/masters/item-groups/", {"code": "P&M", "name": "PLANT & MACHINERY", "parent": parent,
                                                              "code_prefix": "plm", "prefix_digits": 3, "prefix_name_letter": True}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["code_prefix"], "PLM")
        # A group cannot sit under its own sub-group.
        res = self.client.patch(f"/api/masters/item-groups/{parent}/", {"parent": res.data["id"]}, format="json")
        self.assertEqual(res.status_code, 400)


class HsnCatalogTests(SeededTest):
    def test_loader_and_search(self):
        path = write(self.dir, "hsn_catalog.tsv", HSN_ROWS)
        out = counts(run("load_hsn_catalog", file=path))
        self.assertEqual((out["rows read"], out["added"]), ("7", "6"))
        self.assertEqual(HsnCatalog.objects.count(), 6)
        self.assertFalse(HsnCatalog.objects.filter(code="12099").exists())
        again = counts(run("load_hsn_catalog", file=path))
        self.assertEqual((again["added"], again["descriptions changed"], again["removed (not in the file)"]), ("0", "0", "0"))

        res = self.client.get("/api/masters/hsn-catalog/", {"search": "9987"})
        self.assertEqual([r["code"] for r in res.data], ["9987", "998711"])
        self.assertTrue(res.data[0]["is_service"])
        res = self.client.get("/api/masters/hsn-catalog/", {"search": "articles aluminium"})
        self.assertEqual([r["code"] for r in res.data], ["7616", "76169990"])
        self.assertEqual(self.client.get("/api/masters/hsn-catalog/").data, [])

    def test_new_hsn_takes_official_description(self):
        write(self.dir, "hsn_catalog.tsv", HSN_ROWS)
        run("load_hsn_catalog", file=os.path.join(self.dir, "hsn_catalog.tsv"))
        rates = [{"effective_from": "2017-07-01", "gst_rate": "18", "cess_rate": "0"}]
        res = self.client.post("/api/masters/hsn/", {"code": "998711", "description": "", "rates": rates}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual(res.data["description"], "MAINTENANCE AND REPAIR SERVICES OF FABRICATED METAL PRODUCTS, EXCEPT MACHINERY AND EQUIPMENT.")
        self.assertTrue(res.data["is_service"])
        res = self.client.post("/api/masters/hsn/", {"code": "84661010", "rates": rates}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("description", res.data)

    def test_bundled_list(self):
        text = run("load_hsn_catalog")
        out = counts(text)
        self.assertEqual(out["rows read"], "17527")
        self.assertIn("codes: 17525 (SAC, 99...: 599)", text)
        self.assertIn("skipped, not 4, 6 or 8 digits: 2 (12099, 29252)", text)
        self.assertEqual(HsnCatalog.objects.filter(code__startswith="99").count(), 599)
        self.assertIn("nothing to do", run("load_hsn_catalog", if_empty=True))


class PincodeTests(SeededTest):
    def _load(self):
        return counts(run("load_pincodes", file=write(self.dir, "pincodes.tsv", PIN_ROWS)))

    def test_state_names(self):
        self.assertEqual(normalise_state_name("JAMMU & KASHMIR"), "JAMMU AND KASHMIR")
        self.assertEqual(normalise_state_name("ORISSA"), "ODISHA")
        self.assertEqual(normalise_state_name("DADRA & NAGAR HAVELI"), "DADRA AND NAGAR HAVELI AND DAMAN AND DIU")

    def test_bundled_list_matches_every_state(self):
        out = run("load_pincodes")
        self.assertNotIn("state not known", out)
        c = counts(out)
        self.assertEqual((c["rows read"], c["added"]), ("22342", "22342"))
        self.assertEqual(Pincode.objects.values("code").distinct().count(), 22177)
        self.assertEqual(Pincode.objects.get(code="123501").state.code, "06")  # Bawal, Haryana
        self.assertEqual(counts(run("load_pincodes"))["added"], "0")

    def test_warning_on_party_location_company(self):
        self._load()
        delhi, haryana = State.objects.get(code="07"), State.objects.get(code="06")
        self.assertEqual(mismatch("140105", State.objects.get(code="03")), "")  # in two states: either fits
        self.assertEqual(mismatch("999999", delhi), "")  # not in the list: not judged
        party = Party.objects.get(company=self.company, code="C001")
        res = self.client.patch(f"/api/masters/parties/{party.pk}/", {"pincode": "110001"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)  # a warning, not a block
        self.assertEqual(res.data["pincode_warning"], "PIN code 110001 is in Delhi, not Haryana.")
        res = self.client.patch(f"/api/masters/parties/{party.pk}/", {"pincode": "121003"}, format="json")
        self.assertEqual(res.data["pincode_warning"], "")
        loc = Location.objects.filter(company=self.company).first()
        res = self.client.patch(f"/api/masters/locations/{loc.pk}/", {"pincode": "201301", "state": haryana.pk}, format="json")
        self.assertIn("Uttar Pradesh", res.data["pincode_warning"])
        self.assertEqual(self.client.get(f"/api/companies/{self.company.pk}/").data["pincode_warning"], "")
        res = self.client.get("/api/pincodes/", {"code": "140105", "state": delhi.pk})
        self.assertEqual({s["name"] for s in res.data["states"]}, {"Chandigarh", "Punjab"})
        self.assertIn("not Delhi", res.data["warning"])

    @override_settings(EINVOICE_PROVIDER="mock", EINVOICE_HOLD_MINUTES=0)
    def test_einvoice_stopped_for_wrong_pincode(self):
        self._load()
        c = self.company
        Party.objects.filter(company=c, code="C002").update(pincode="110001")  # C002 is in Uttar Pradesh
        body = {"series": NumberSeries.objects.get(company=c, doc_type="SI", code="GST").pk, "date": date(2026, 6, 15).isoformat(),
                "party": Party.objects.get(company=c, code="C002").pk, "location": Location.objects.get(company=c, code="FGS").pk,
                "lines": [{"item": Item.objects.get(company=c, code="HT-BRK-101").pk, "qty": "10", "rate": "145"}]}
        inv = self.client.post("/api/sales/invoices/", body, format="json").data
        self.assertEqual(self.client.post(f"/api/sales/invoices/{inv['id']}/post/").status_code, 200)
        process_due()
        einv = EInvoice.objects.get(invoice_id=inv["id"])
        self.assertNotEqual(einv.status, EInvoice.Status.GENERATED)
        self.assertIn("Buyer C002 (Sample Motors Pvt Ltd): PIN code 110001 is in Delhi, not Uttar Pradesh.", einv.error)

        Party.objects.filter(company=c, code="C002").update(pincode="201301")
        from apps.gst import services

        services.retry(einv)
        einv.refresh_from_db()
        self.assertEqual(einv.status, EInvoice.Status.GENERATED, einv.error)

    def test_eway_bill_check(self):
        self._load()
        delhi, haryana, up = (State.objects.get(code=x) for x in ("07", "06", "09"))
        ewb = EwayBill(from_pincode="123501", from_state=haryana, to_pincode="110001", to_state=up)
        self.assertEqual(check_eway_bill(ewb), {"to_pincode": "To: PIN code 110001 is in Delhi, not Uttar Pradesh."})
        ewb.ship_to_state = delhi  # goods go to Delhi: the PIN code is the ship-to one
        self.assertEqual(check_eway_bill(ewb), {})
        ewb.from_pincode = "201301"
        self.assertIn("from_pincode", check_eway_bill(ewb))


class PartyExtraTests(SeededTest):
    def _parties(self):
        st = State.objects.get(code="06")
        for code in ("56565", "SC0008", "SC52505", "SD0000067", "SD000046", "SD00050", "SD0012252"):  # SD00131 not in the app
            Party.objects.create(company=self.company, code=code, name=f"Party {code}", registration="URP",
                                 address1="x", city="Bawal", state=st)

    def test_loader(self):
        self._parties()
        write(self.dir, "party_extras.tsv", PARTY_ROWS)
        out = run("load_cmc_party_extras", dir=self.dir, company="HT1")
        c = counts(out)
        self.assertEqual(c["parties changed"], "5")  # 56565, SC0008, SD000046, SD00050, SD0012252
        self.assertEqual(c["CMC parties with values, not in the app"], "1")  # SD00131
        self.assertIn("CIN not loaded, not a valid CIN: SD0000067 'U3599DL2009PTC192109'", out)
        self.assertIn("print name not loaded, looks like a code: SC52505 'SC5254'", out)
        p = {x.code: x for x in Party.objects.filter(company=self.company)}
        self.assertEqual(p["56565"].district, "GURGAON")
        self.assertEqual(p["SD00050"].cin, "U34300DL1991PTC203627")
        self.assertEqual(p["SD000046"].iec, "0515025321")
        self.assertEqual((p["SC0008"].contact3_name, p["SC0008"].contact3_phone), ("ARVIND (PROP)", "9050877997"))
        self.assertEqual(p["SD0012252"].contact3_email, "rsmdrsmd@gmail.com")
        self.assertEqual(p["SC52505"].print_name, "")
        self.assertEqual(p["SD0000067"].cin, "")
        self.assertEqual(counts(run("load_cmc_party_extras", dir=self.dir, company="HT1"))["parties changed"], "0")

    def test_form_fields_and_print_name(self):
        party = Party.objects.get(company=self.company, code="C001")
        res = self.client.patch(f"/api/masters/parties/{party.pk}/", {
            "district": "FARIDABAD", "cin": "u34300dl1991ptc203627", "iec": "0515025321", "print_name": "DEMO AUTO (UNIT 2)",
            "contact3_name": "Stores", "contact3_phone": "9000000000", "contact3_email": "stores@example.com"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["cin"], "U34300DL1991PTC203627")
        res = self.client.patch(f"/api/masters/parties/{party.pk}/", {"cin": "U3599DL2009PTC192109"}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("cin", res.data)
        party.refresh_from_db()
        self.assertEqual(party.name_on_print, "DEMO AUTO (UNIT 2)")
        from apps.purchase.pdf import _party_block

        self.assertIn("<b>DEMO AUTO (UNIT 2)</b>", _party_block(party))
        party.print_name = ""
        self.assertIn(f"<b>{party.name}</b>", _party_block(party))

    def test_unknown_cin_is_refused(self):
        party = Party(company=self.company, code="X", name="X", registration="URP", address1="x", city="x",
                      state=State.objects.get(code="06"), iec="12345")
        with self.assertRaises(ValidationError):
            party.clean()
