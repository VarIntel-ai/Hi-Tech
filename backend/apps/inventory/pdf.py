"""Returnable issue (RGP out) printed as a delivery challan: the goods travel with it to the supplier and come back.

GST law (rule 55 of the CGST Rules) wants a delivery challan for goods sent for job work / repair without a sale; it
carries the value and the tax of each line, which CMC printed on the A0 challan (MIDATA SED_AMT / SHE_AMT / BED_AMT).
"""

from decimal import Decimal
from io import BytesIO

from reportlab.lib import colors
from reportlab.platypus import KeepTogether, Paragraph, Spacer, Table, TableStyle

from apps.purchase.pdf import CENTER_B, HEADER_BG, RIGHT, RIGHT_B, WIDTH, _company_block, _d, _doc, _party_block
from apps.sales.pdf import GRID, HEAD, SMALL, SMALL_B, TITLE, _p, _qty, safe_markup
from apps.sales.words import rupees_in_words

from .models import StockDocStatus


def render_returnable_issue(issue) -> bytes:
    from reportlab.lib.styles import ParagraphStyle

    buffer = BytesIO()
    company, party = issue.company, issue.party
    title = "DELIVERY CHALLAN (RETURNABLE)"
    if issue.status == StockDocStatus.CANCELLED:
        title += " - CANCELLED"
    elif issue.status == StockDocStatus.DRAFT:
        title += " - DRAFT"
    name = Table([[Paragraph(safe_markup(title), TITLE)],
                  [Paragraph(safe_markup(company.legal_name or company.name), ParagraphStyle("n", parent=HEAD, alignment=1, fontSize=14, leading=17))],
                  [_p(_company_block(company), CENTER_B)],
                  [_p(f"GSTIN : {company.gstin or '-'}    PAN : {company.pan or '-'}", CENTER_B)]], colWidths=[WIDTH])

    head = Table([
        [_p(f"<b>Sent to</b> ({party.code})<br/>{_party_block(party)}"),
         _p(f"<b>Challan No.</b> {issue.number or '(draft)'}<br/><b>Date</b> {_d(issue.date)}<br/>"
            f"<b>Vehicle No.</b> {safe_markup(issue.vehicle_no)}<br/>"
            f"<b>Expected back by</b> {_d(issue.expected_return_date) or '-'}<br/>"
            f"<b>Department</b> {safe_markup(issue.department.name) if issue.department_id else '-'}<br/>"
            f"<b>Purpose</b> {safe_markup(issue.purpose) or '-'}")],
    ], colWidths=[WIDTH * 0.55, WIDTH * 0.45])
    head.setStyle(TableStyle([*GRID.getCommands(), ("VALIGN", (0, 0), (-1, -1), "TOP")]))

    inter = bool(issue.igst_amount)
    cols = ["S.No", "Item Code", "Description", "HSN", "Quantity", "UOM", "Value", "GST %"] + (["IGST"] if inter else ["CGST", "SGST"])
    rows = [[_p(c, SMALL_B) for c in cols]]
    total_qty = Decimal(0)
    for line in issue.lines.select_related("item__uom"):
        total_qty += line.qty
        desc = safe_markup(line.item.name) + (f"<br/><font size=6>{safe_markup(line.remarks)}</font>" if line.remarks else "")
        row = [_p(line.line_no), _p(safe_markup(line.item.code)), _p(desc), _p(line.hsn_code), _p(_qty(line.qty), RIGHT),
               _p(line.item.uom.code), _p(f"{line.value:.2f}", RIGHT), _p(f"{line.gst_rate:g}", RIGHT)]
        row += [_p(f"{line.igst_amount:.2f}", RIGHT)] if inter else [_p(f"{line.cgst_amount:.2f}", RIGHT), _p(f"{line.sgst_amount:.2f}", RIGHT)]
        rows.append(row)
    widths = (0.05, 0.13, 0.3, 0.08, 0.1, 0.06, 0.12, 0.06, 0.1) if inter else (0.05, 0.12, 0.26, 0.08, 0.09, 0.06, 0.11, 0.05, 0.09, 0.09)
    lines_t = Table(rows, colWidths=[w * WIDTH for w in widths], repeatRows=1)
    lines_t.setStyle(TableStyle([*GRID.getCommands(), HEADER_BG]))

    totals = [["Total value", issue.taxable_value]]
    if inter:
        totals.append(["IGST", issue.igst_amount])
    else:
        totals += [["CGST", issue.cgst_amount], ["SGST", issue.sgst_amount]]
    totals.append(["Total with GST", issue.grand_total])
    totals_t = Table([[_p(a, SMALL_B), _p(f"{b:.2f}", RIGHT_B if a == "Total with GST" else RIGHT)] for a, b in totals],
                     colWidths=[WIDTH * 0.25, WIDTH * 0.15])
    summary = Table([[_p(f"<b>Total quantity :</b> {_qty(total_qty)}<br/><br/>Value in words: INR "
                         f"{rupees_in_words(issue.grand_total).upper()}"), totals_t]], colWidths=[WIDTH * 0.6, WIDTH * 0.4])
    summary.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.4, colors.grey), ("VALIGN", (0, 0), (-1, -1), "TOP")]))

    note = ("Goods sent for job work / repair and to be returned; not for sale. GST shown for valuation only "
            "(delivery challan under rule 55 of the CGST Rules).")
    sign = Table([[_p(f"{note}<br/>{safe_markup(issue.remarks)}" if issue.remarks else note),
                   _p(f"For <b>{safe_markup(company.legal_name or company.name)}</b><br/><br/><br/>Authorised Signatory", RIGHT)],
                  [_p("Received the above goods in good condition<br/><br/><br/>Receiver's signature"), _p("")]],
                 colWidths=[WIDTH * 0.6, WIDTH * 0.4])
    sign.setStyle(TableStyle([*GRID.getCommands(), ("VALIGN", (0, 0), (-1, -1), "TOP")]))

    story = [name, Spacer(1, 2), head, lines_t, summary, KeepTogether(sign)]
    _doc(buffer, f"RGP {issue.number} - {company.name}").build(story)
    return buffer.getvalue()
