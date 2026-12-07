"""Vendor registration form PUR-F-01 as an Excel file: download (blank or filled) and import.

The layout follows the client's form cell for cell (rev. 03), so a form filled in
their own copy can be imported too. Only the company details are taken from the
form; the turnover, customer, machine and manpower tables stay on the form,
which is kept with the supplier as a document.
"""

import re
from io import BytesIO

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.pagebreak import Break

from apps.core.models import State

from .models import Party, PartyCategory, SupplierGroup

FORM_NO = "PUR-F-01"
REVISION = "03/11-04-24"
CREDIT_TERMS = ["30", "45", "60", "90", "120", "150", "Advance"]
ORG_TYPES = {
    Party.OrganisationType.PUBLIC: "Public Ltd.", Party.OrganisationType.PRIVATE: "Pvt. Ltd.",
    Party.OrganisationType.PARTNERSHIP: "Partnership", Party.OrganisationType.LLP: "LLP",
    Party.OrganisationType.PROPRIETOR: "Proprietorship", Party.OrganisationType.OTHER: "Other",
}

# Where each value sits on the form (value cell, not the label).
CELLS = {
    "name": "C6",
    "address1": "C7", "address2": "C8", "city": "D9", "pincode": "F9", "state": "H9",
    "factory_address1": "C10", "factory_address2": "C11", "factory_city": "D12", "factory_pincode": "F12", "factory_state": "H12",
    "landline": "C13", "website": "H13",
    "contact_person": "D14", "phone": "H14", "contact_designation": "D15", "email": "H15",
    "contact2_name": "D16", "contact2_phone": "H16", "contact2_designation": "D17", "contact2_email": "H17",
    "organisation_type": "C18", "gstin": "D19", "pan": "H19",
    "quality_certification": "C20", "quality_certification2": "C21",
    "supplier_group": "C22", "category": "C23", "credit_days": "C24",
    "bank_account_no": "E25", "bank_name": "E26", "bank_ifsc": "E27",
    "registration_no": "D80", "approved_items": "D81", "yearly_audit": "D82",
}

THIN = Side(style="thin", color="000000")
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
HEAD_FILL = PatternFill("solid", fgColor="D9E1F2")
BOLD = Font(name="Arial", size=10, bold=True)
NORMAL = Font(name="Arial", size=10)
WRAP = Alignment(wrap_text=True, vertical="center")
CENTER = Alignment(horizontal="center", vertical="center", wrap_text=True)


def _put(ws, rng, value=None, *, bold=False, fill=None, align=WRAP):
    first = rng.split(":")[0]
    if ":" in rng:
        ws.merge_cells(rng)
    cell = ws[first]
    if value is not None:
        cell.value = value
    cell.font = BOLD if bold else NORMAL
    cell.alignment = align
    if fill:
        cell.fill = fill
    for row in ws[rng] if ":" in rng else [[cell]]:
        for c in row:
            c.border = BOX


def _layout(ws, company):
    for col, width in zip("ABCDEFGHIJ", (9.3, 38.9, 18.4, 12.4, 13, 11.7, 16.1, 13.4, 8.7, 16)):
        ws.column_dimensions[col].width = width
    for r in range(4, 84):
        ws.row_dimensions[r].height = 18
    for r, h in {2: 30, 3: 30, 19: 30, 22: 34.5, 23: 33, 24: 33, 59: 69, 64: 30, 66: 90, 67: 29, 83: 63, 84: 52}.items():
        ws.row_dimensions[r].height = h

    _put(ws, "A2:A3")
    _put(ws, "B2:G2", company.legal_name or company.name, bold=True, align=CENTER)
    address = ", ".join(p for p in [company.address1, company.address2, company.city, company.pincode] if p)
    _put(ws, "B3:G3", f"{address} ({company.state.name})" if company.state_id else address, align=CENTER)
    _put(ws, "H2", "Format No.:", bold=True)
    _put(ws, "I2:J2", FORM_NO, bold=True)
    _put(ws, "H3", "Rev.No. & Dt.:", bold=True)
    _put(ws, "I3:J3", REVISION)
    _put(ws, "A5:J5", "COMPANY DETAILS & GENERAL INFORMATION (To be filled by Supplier)", bold=True, fill=HEAD_FILL, align=CENTER)

    _put(ws, "A6:B6", "Name of Supplier", bold=True)
    _put(ws, "C6:J6")
    _put(ws, "A7:A17", "Contact Details", bold=True, align=CENTER)
    for top, label in ((7, "Comunication & Billing Address"), (10, "Factory Address")):
        _put(ws, f"B{top}:B{top + 2}", label, bold=True)
        _put(ws, f"C{top}:J{top}")
        _put(ws, f"C{top + 1}:J{top + 1}")
        r = top + 2
        for col, label2 in (("C", "City"), ("E", "Post Code"), ("G", "State"), ("I", "Country")):
            _put(ws, f"{col}{r}", label2, bold=True)
        for col in "DFH":
            _put(ws, f"{col}{r}")
        _put(ws, f"J{r}", "India")
    _put(ws, "B13", "Landline No.", bold=True)
    _put(ws, "C13:F13")
    _put(ws, "G13", "Website", bold=True)
    _put(ws, "H13:J13")
    for top, n in ((14, 1), (16, 2)):
        _put(ws, f"B{top}:B{top + 1}", f"Contact Person Detail - {n}", bold=True)
        _put(ws, f"C{top}", "Name", bold=True)
        _put(ws, f"D{top}:F{top}")
        _put(ws, f"G{top}", "Contact No.", bold=True)
        _put(ws, f"H{top}:J{top}")
        _put(ws, f"C{top + 1}", "Designation", bold=True)
        _put(ws, f"D{top + 1}:F{top + 1}")
        _put(ws, f"G{top + 1}", "Email", bold=True)
        _put(ws, f"H{top + 1}:J{top + 1}")
    _put(ws, "A18:B18", "Type of Organization", bold=True)
    _put(ws, "C18:J18")
    _put(ws, "A19:B19", "Registration Details\n(Copy of documents must Attached)", bold=True)
    _put(ws, "C19", "GST No.", bold=True)
    _put(ws, "D19:F19")
    _put(ws, "G19", "PAN No.", bold=True)
    _put(ws, "H19:J19")
    _put(ws, "A20:B21", "Quality Certification Details\n(Copy of certificate to be attached)", bold=True)
    _put(ws, "C20:J20")
    _put(ws, "C21:J21")
    _put(ws, "A22:B22", "Supplier Group (To be filled from drop down keys)", bold=True)
    _put(ws, "C22:J22")
    _put(ws, "A23:B23", "Supplier Category (To be filled from drop down keys)", bold=True)
    _put(ws, "C23:J23")
    _put(ws, "A24:B24", "Payment Credit Limit (In Days)", bold=True)
    _put(ws, "C24:J24")
    _put(ws, "A25:B27", "Supplier Bank Details (Pls attach Cancell Cheque)", bold=True)
    for r, label in ((25, "Account No."), (26, "Bank Name"), (27, "IFSC Code")):
        _put(ws, f"C{r}:D{r}", label, bold=True)
        _put(ws, f"E{r}:J{r}")

    _put(ws, "A29:J29", "COMPANY TURNOVER & PERFORMANCE DETAILS (To be filled by Supplier)", bold=True, fill=HEAD_FILL, align=CENTER)
    _put(ws, "A30:B33", "Financial Details", bold=True)
    _put(ws, "C30", "S.No.", bold=True)
    _put(ws, "D30:F30", "Financial Year", bold=True)
    _put(ws, "G30:J30", "Turnover ( in Lacs)", bold=True)
    for i, r in enumerate(range(31, 34), start=1):
        _put(ws, f"C{r}", i, align=CENTER)
        _put(ws, f"D{r}:F{r}")
        _put(ws, f"G{r}:J{r}")
    _put(ws, "A34:B39", "Major Customer Details\n* Attach Annexture.", bold=True)
    _put(ws, "C34:E34", "Name of Customer", bold=True)
    _put(ws, "F34:H34", "Product / Services Provided", bold=True)
    _put(ws, "I34:J34", "% of Sales", bold=True)
    for r in range(35, 40):
        _put(ws, f"C{r}:E{r}")
        _put(ws, f"F{r}:H{r}")
        _put(ws, f"I{r}:J{r}")
    _put(ws, "A40:B45", "Manufacturing Facilities Details\n(If applicable)\n* Attach Annexture.", bold=True)
    for rng, label in (("C40", "S.No."), ("D40:E40", "Machine Name"), ("F40:G40", "Specifications"), ("H40", "Qty"),
                       ("I40:J40", "Make/Model")):
        _put(ws, rng, label, bold=True)
    for r in range(41, 45):
        _put(ws, f"C{r}", r - 40, align=CENTER)
        _put(ws, f"D{r}:E{r}")
        _put(ws, f"F{r}:G{r}")
        _put(ws, f"H{r}")
        _put(ws, f"I{r}:J{r}")
    _put(ws, "C45:E45", "Plant Capacity Utilization", bold=True)
    _put(ws, "F45:J45")
    _put(ws, "A46:B51", "Quality Testing & Instrument Details\n(If applicable)\n* Attach Annexture.", bold=True)
    _put(ws, "C46", "S.No.", bold=True)
    _put(ws, "D46:E46", "Instrument Name", bold=True)
    _put(ws, "F46:H46", "Insp. & Test Method / Standard Reference", bold=True)
    _put(ws, "I46:J46", "Make/Model", bold=True)
    for r in range(47, 52):
        _put(ws, f"C{r}", r - 46, align=CENTER)
        _put(ws, f"D{r}:E{r}")
        _put(ws, f"F{r}:H{r}")
        _put(ws, f"I{r}:J{r}")
    _put(ws, "A52:B58", "Manpower Details\n* Attach Annexture.", bold=True)
    _put(ws, "C52:D52", "Name of Employee", bold=True)
    _put(ws, "E52:F52", "Designation", bold=True)
    _put(ws, "G52", "Exp. (Yrs.)", bold=True)
    _put(ws, "H52:J52", "Education Backgroud", bold=True)
    for r in range(53, 58):
        _put(ws, f"C{r}:D{r}")
        _put(ws, f"E{r}:F{r}")
        _put(ws, f"G{r}")
        _put(ws, f"H{r}:J{r}")
    _put(ws, "C58:D58", "Total No. of Technical Staff:", bold=True)
    _put(ws, "E58")
    _put(ws, "F58:G58", "Total No. Non-Tech. Staff:", bold=True)
    _put(ws, "H58")
    _put(ws, "I58", "Workers:", bold=True)
    _put(ws, "J58")
    _put(ws, "G59:J59", "____________________________________________\nSupplier Authorize signatory with date and stamp", align=CENTER)
    ws["I60"] = "Page No 1"

    name = company.legal_name or company.name
    _put(ws, "A61:J61", f"SUPPLY ASSESSEMENT & SELECTION STUDY (To be filled by {name})", bold=True, fill=HEAD_FILL, align=CENTER)
    _put(ws, "A62:J62", "Marks to be given by Purchase Manager as per the following criteria (Excellent=10, Acceptable=05, Not Acceptable=00)")
    _put(ws, "A63:J63", "Selection Criteria :", bold=True)
    _put(ws, "A64:J65", "Supplier to be Audited as per Supplier Management System Audit Check sheet and then If Supplier Gets >80% "
                        "marks then it will selected , If supplier gets 65% to 80% then action plan will needed, And if any found "
                        "below this criteria then Other source or Re-Audit will be done.")
    _put(ws, "A66", "Risk Review", bold=True)
    for col, label in zip("BCDEFG", ("Wrong Supplier Selection", "Unethical way use for suppling material",
                                     "Manpower and infrastructure not comply standard requirement",
                                     "Supplier management stability not Proper",
                                     "Regulatory and statutory compliance by pass from supplier", "Market valuation stability not proper")):
        _put(ws, f"{col}66", label, align=CENTER)
    _put(ws, "H66:J66", "Mitigation Plan for High Risk", bold=True, align=CENTER)
    _put(ws, "A67", "Risk Result", bold=True)
    for col in "BCDEFG":
        _put(ws, f"{col}67")
    _put(ws, "H67:J67")
    _put(ws, "A68:J68", "Evaluation of Supplier as per trial order (In case supplier not approved by customer)", bold=True, fill=HEAD_FILL)
    _put(ws, "A69:D69", "Particulars", bold=True)
    _put(ws, "E69:F69", "Status", bold=True)
    _put(ws, "G69:J69", "Evaluation of Supplier", bold=True)
    for r, label in zip(range(70, 79), ("Trial Order No.", "Date of Order", "Product Ordered", "Quantity Ordered",
                                        "Material Receipt Date", "Quantity Received", "Any Risks Identified with the supplier",
                                        "Mitigation Strategy/Plan for Identified Risk",
                                        "Any issue or disatisfaction observed during trial order")):
        _put(ws, f"A{r}:D{r}", label)
        _put(ws, f"E{r}:F{r}")
    _put(ws, "G70:J78", "Supplier is acceptable as per our requirements and selected? (Tick any one)\n\n( YES or NO )", align=CENTER)
    _put(ws, "A79:J79", "Supplier Approval Details", bold=True, fill=HEAD_FILL)
    _put(ws, "A80:C80", "Supplier Registration No. :", bold=True)
    _put(ws, "D80:J80")
    _put(ws, "A81:C81", "Details of Items approved from supplier :", bold=True)
    _put(ws, "D81:J81")
    _put(ws, "A82:C82", "Supplier yearly audit is required :", bold=True)
    _put(ws, "D82")
    _put(ws, "E82", "Remarks:", bold=True)
    _put(ws, "F82:J82")
    _put(ws, "A83:E83", "_________________________                    _________________________\n"
                        "Prepared By                                          Verification/Assessing By", align=CENTER)
    _put(ws, "F83:J83", "____________________________\nApproved by", align=CENTER)
    _put(ws, "A84:J84", f"Note:\n- SUPPLY ASSESSEMENT & SELECTION STUDY to be filled by {name} after reviewing the filled form "
                        "and evaluate the supplier.\n- All necessary documents to be collected and filed with this form.")
    ws["I85"] = "Page No 2"
    ws.print_area = "A2:J84"
    ws.page_setup.orientation = "portrait"
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.row_breaks.append(Break(id=60))


def _lists(wb, company):
    ws = wb.create_sheet("Lists")
    columns = {
        "A": ["Supplier group", *SupplierGroup.objects.filter(company=company, is_active=True).values_list("name", flat=True)],
        "B": ["Supplier category", *PartyCategory.objects.filter(company=company, is_active=True).values_list("name", flat=True)],
        "C": ["Credit days", *CREDIT_TERMS],
        "D": ["Organisation", *ORG_TYPES.values()],
        "E": ["Yes / No", "Yes", "No"],
        "F": ["State", *State.objects.order_by("name").values_list("name", flat=True)],
    }
    for col, values in columns.items():
        for i, v in enumerate(values, start=1):
            ws[f"{col}{i}"] = v
        ws.column_dimensions[col].width = 45 if col in "AB" else 16
    ws.sheet_state = "hidden"
    return {col: f"=Lists!${col}$2:${col}${max(2, len(values))}" for col, values in columns.items()}


def build(company, party=None):
    """The form as .xlsx bytes, blank or filled from a party."""
    wb = Workbook()
    ws = wb.active
    ws.title = "SUPPLIER REGISTRATION"
    _layout(ws, company)
    ranges = _lists(wb, company)
    for cell, col in (("C22", "A"), ("C23", "B"), ("C24", "C"), ("C18", "D"), ("D82", "E"), ("H9", "F"), ("H12", "F")):
        dv = DataValidation(type="list", formula1=ranges[col], allow_blank=True, showErrorMessage=False)
        ws.add_data_validation(dv)
        dv.add(cell)
    if party is not None:
        values = {
            "name": party.name, "address1": party.address1, "address2": party.address2, "city": party.city,
            "pincode": party.pincode, "state": party.state.name if party.state_id else "",
            "factory_address1": party.factory_address1 or ("SAME AS ABOVE" if party.pk else ""),
            "factory_address2": party.factory_address2, "factory_city": party.factory_city,
            "factory_pincode": party.factory_pincode, "factory_state": party.factory_state.name if party.factory_state_id else "",
            "landline": party.landline, "website": party.website, "contact_person": party.contact_person,
            "phone": party.phone, "contact_designation": party.contact_designation, "email": party.email,
            "contact2_name": party.contact2_name, "contact2_phone": party.contact2_phone,
            "contact2_designation": party.contact2_designation, "contact2_email": party.contact2_email,
            "organisation_type": ORG_TYPES.get(party.organisation_type, "") if party.organisation_type != "OTH"
            else f"Other: {party.organisation_other}",
            "gstin": party.gstin, "pan": party.pan, "quality_certification": party.quality_certification,
            "supplier_group": party.supplier_group.name if party.supplier_group_id else "",
            "category": party.category.name if party.category_id else "",
            "credit_days": party.credit_days or "Advance", "bank_account_no": party.bank_account_no,
            "bank_name": party.bank_name, "bank_ifsc": party.bank_ifsc, "registration_no": party.registration_no,
            "approved_items": party.approved_items, "yearly_audit": "Yes" if party.yearly_audit else "No",
        }
        for key, value in values.items():
            if value not in (None, ""):
                ws[CELLS[key]] = value
                if key == "bank_account_no":
                    ws[CELLS[key]].number_format = "@"
    for key in ("bank_account_no", "phone", "contact2_phone", "landline", "pincode", "factory_pincode"):
        ws[CELLS[key]].number_format = "@"  # keep leading zeros and long numbers as typed
    out = BytesIO()
    wb.save(out)
    return out.getvalue()


def _text(value):
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return re.sub(r"\s+", " ", str(value)).strip()


def _match(name, choices):
    key = _text(name).casefold()
    if not key:
        return None
    for obj in choices:
        if obj.name.strip().casefold() == key:
            return obj
    return None


def _state(name):
    key = _text(name)
    if not key:
        return None
    return State.objects.filter(name__iexact=key).first() or State.objects.filter(code=key.zfill(2)).first()


def parse(company, fileobj):
    """Read a filled form. Returns {"fields": {...}, "warnings": [...]}; nothing is saved."""
    try:
        wb = load_workbook(fileobj, data_only=True)
    except Exception:
        raise ValueError("This is not an Excel (.xlsx) file.")
    ws = next((s for s in wb.worksheets if _text(s["A6"].value).lower().startswith("name of supplier")), None)
    if ws is None:
        raise ValueError(f"This does not look like the vendor registration form {FORM_NO} (no 'Name of Supplier' in A6).")
    raw = {key: ws[cell].value for key, cell in CELLS.items()}
    t = {key: _text(v) for key, v in raw.items()}
    warnings = []
    fields = {k: t[k] for k in (
        "name", "address1", "address2", "city", "landline", "website", "contact_person", "contact_designation",
        "contact2_name", "contact2_designation", "registration_no", "approved_items",
    )}
    fields["name"] = fields["name"][:200]
    for key in ("phone", "contact2_phone"):
        fields[key] = t[key][:20]
    for key in ("email", "contact2_email"):
        fields[key] = t[key].lower() if "@" in t[key] else ""
        if t[key] and not fields[key]:
            warnings.append(f"'{t[key]}' is not an email address; left out.")
    fields["pincode"] = re.sub(r"\D", "", t["pincode"])[:6]
    state = _state(t["state"])
    fields["state"] = state.pk if state else None
    if t["state"] and not state:
        warnings.append(f"State '{t['state']}' not recognised.")

    if t["factory_address1"] and "same as above" not in t["factory_address1"].lower():
        fields.update({"factory_address1": t["factory_address1"][:100], "factory_address2": t["factory_address2"][:100],
                       "factory_city": t["factory_city"][:60], "factory_pincode": re.sub(r"\D", "", t["factory_pincode"])[:6]})
        fstate = _state(t["factory_state"])
        fields["factory_state"] = fstate.pk if fstate else None

    org = t["organisation_type"].lower()
    found = [code for code, label in ORG_TYPES.items() if label.lower().rstrip(".") in org]
    if org.startswith("other"):
        fields["organisation_type"], fields["organisation_other"] = "OTH", t["organisation_type"].split(":", 1)[-1].strip()[:60]
    elif len(found) == 1:
        fields["organisation_type"] = found[0]
    elif org:
        warnings.append("Type of organisation not clear on the form; choose it.")

    gstin = t["gstin"].upper().replace(" ", "")
    pan = t["pan"].upper().replace(" ", "")
    fields["gstin"], fields["pan"] = gstin, pan or (gstin[2:12] if len(gstin) == 15 else "")
    fields["registration"] = "REG" if gstin else "URP"
    if gstin and state and gstin[:2] != state.code:
        warnings.append("GSTIN state code does not match the state on the form.")

    fields["quality_certification"] = "; ".join(x for x in (t["quality_certification"], t["quality_certification2"]) if x)[:200]
    group = _match(t["supplier_group"], SupplierGroup.objects.filter(company=company))
    fields["supplier_group"] = group.pk if group else None
    if t["supplier_group"] and not group:
        warnings.append(f"Supplier group '{t['supplier_group']}' is not in the list.")
    category = _match(t["category"], PartyCategory.objects.filter(company=company))
    fields["category"] = category.pk if category else None
    if t["category"] and not category:
        warnings.append(f"Supplier category '{t['category']}' is not in the list.")
    days = re.sub(r"\D", "", t["credit_days"])
    fields["credit_days"] = int(days) if days else 0

    account = t["bank_account_no"].replace(" ", "")
    if isinstance(raw["bank_account_no"], float) and len(account) > 15:
        warnings.append("The bank account number was typed as a number in Excel and may have lost digits; check it with the cheque.")
    fields.update({"bank_account_no": account[:20], "bank_name": t["bank_name"][:100], "bank_ifsc": t["bank_ifsc"].upper().replace(" ", "")[:11]})
    fields["yearly_audit"] = t["yearly_audit"].lower().startswith("y")
    if not fields["name"]:
        warnings.append("The supplier name is empty.")
    return {"fields": fields, "warnings": warnings}
