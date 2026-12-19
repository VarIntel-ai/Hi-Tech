"""Purchase order and purchase bill voucher PDFs, laid out like the legacy High Tech prints."""

from decimal import Decimal
from io import BytesIO

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from apps.sales.pdf import GRID, HEAD, SMALL, SMALL_B, TITLE, _money, _p, _qty, safe_markup, signatory_text
from apps.sales.words import rupees_in_words

from .models import BillStatus, PurchaseOrder

WIDTH = A4[0] - 20 * mm
CENTER_B = ParagraphStyle("cb", parent=SMALL_B, alignment=1, fontSize=8.5, leading=11)
RIGHT = ParagraphStyle("r", parent=SMALL, alignment=2)
RIGHT_B = ParagraphStyle("rb", parent=SMALL_B, alignment=2)
HEADER_BG = ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#eeeeee"))


def _doc(buffer, title):
    return SimpleDocTemplate(buffer, pagesize=A4, leftMargin=10 * mm, rightMargin=10 * mm, topMargin=8 * mm,
                             bottomMargin=10 * mm, title=title)


def _company_block(company):
    address = f"{company.address1} {company.address2}, {company.city} - {company.pincode} ({company.state.name})"
    contact = ", ".join(x for x in (f"Phone : {company.phone}" if company.phone else "",
                                     f"EMail : {company.email}" if company.email else "") if x)
    return address + (f", {contact}" if contact else "")


def _party_block(party):
    return (f"<b>{party.name_on_print}</b><br/>{party.address1} {party.address2}<br/>{party.city} [{party.state.name.upper()}]"
            f"{'-' + party.pincode if party.pincode else ''}<br/>GSTIN - {party.gstin or 'Unregistered'}"
            + (f"<br/>PAN - {party.pan}" if party.pan else ""))


def _tax(amount, rate):
    return f"{rate:g}%<br/>{amount:.2f}" if amount else "0.00"


def _d(value):
    return value.strftime("%d/%m/%Y") if value else ""


# ---------------------------------------------------------------- purchase order


def _payment_line(order):
    """Payment terms with the credit days (legacy POMAS.CR_DAYS): 'Payment: Against bill, 45 days credit'."""
    parts = [order.payment_terms] if order.payment_terms else []
    if order.credit_days:
        parts.append(f"{order.credit_days} days credit")
    return f"<br/>Payment: {', '.join(parts)}" if parts else ""


def render_order(order) -> bytes:
    buffer = BytesIO()
    company, party = order.company, order.party
    title = "PURCHASE ORDER" if order.po_type == PurchaseOrder.PoType.PURCHASE else order.get_po_type_display().upper()
    if order.status == PurchaseOrder.Status.CANCELLED:
        title += " (CANCELLED)"
    elif order.status == PurchaseOrder.Status.DRAFT:
        title += " (NOT AUTHORISED)"

    # The ISO form no. of the purchase order (CMC appsettings PO_FORM, e.g. FM/PR/01 REV NO. 1), top left.
    head = Table([[_p(company.po_form_no or "", SMALL_B), Paragraph(safe_markup(title), TITLE), _p("Page 1 of 1", RIGHT)]],
                 colWidths=[WIDTH * 0.25, WIDTH * 0.5, WIDTH * 0.25])
    name = Table([[Paragraph(safe_markup(company.legal_name or company.name), ParagraphStyle("n", parent=HEAD, alignment=1, fontSize=14, leading=17))],
                  [_p(_company_block(company), CENTER_B)]], colWidths=[WIDTH])
    ids = [
        [_p("GSTIN", SMALL_B), _p(company.gstin), _p("P.O. NO.", SMALL_B), _p(order.number)],
        [_p("PAN :", SMALL_B), _p(company.pan), _p("P.O. DATE", SMALL_B), _p(_d(order.date))],
        [_p("CIN :", SMALL_B), _p(company.cin), _p("REV NO:", SMALL_B), _p(order.revision_no)],
        [_p(""), _p(""), _p("REV DATE", SMALL_B), _p(_d(order.revision_date or order.date))],
    ]
    ids_t = Table(ids, colWidths=[WIDTH * 0.1, WIDTH * 0.45, WIDTH * 0.12, WIDTH * 0.33])

    own = f"{company.legal_name or company.name}<br/>{company.address1} {company.address2}<br/>{company.city}<br/>" \
          f"{company.state.name.upper()} - {company.pincode}" + (f"<br/>Phone : {company.phone}" if company.phone else "") \
          + (f"<br/>EMail : {company.email}" if company.email else "")
    parties = Table([
        [_p("Please quote P.O. No. & Date, Vendor code, Item code in all correspondence including our challans, Bill/Invoice etc.,"), "", ""],
        [_p(f"<b>VENDOR</b> {party.code}"), _p("<b>SHIPPING AT</b>"), _p("<b>Bill To</b>")],
        [_p(_party_block(party)), _p(order.shipping_at.replace("\n", "<br/>") if order.shipping_at else own), _p(own)],
    ], colWidths=[WIDTH * 0.4, WIDTH * 0.3, WIDTH * 0.3])
    parties.setStyle(TableStyle([*GRID.getCommands(), ("SPAN", (0, 0), (-1, 0))]))

    cols = ["S.No", "Item Code", "Description of item", "HSN/SAC", "GST %", "Quantity", "UOM", "Rate (in INR)", "Disc.", "Net Amount"]
    rows = [[_p(c, SMALL_B) for c in cols]]
    total_qty = Decimal(0)
    for line in order.lines.select_related("item__uom"):
        total_qty += line.qty
        tax_bits = [f"{k} {line.gst_rate:.2f}% : {v:.2f}" for k, v in
                    (("IGST", line.igst_amount), ("CGST", line.cgst_amount), ("SGST", line.sgst_amount)) if v]
        code = line.item.code + (f"<br/><font size=6>{'<br/>'.join(tax_bits)}</font>" if tax_bits else "")
        desc = line.description + (" <i>(free of cost)</i>" if line.line_type == "F" else "")
        if line.eta:
            desc += f"<br/><font size=6>Delivery by {_d(line.eta)}</font>"
        rows.append([_p(line.line_no), _p(code), _p(desc), _p(line.hsn_code), _p(f"{line.gst_rate:.2f}"),
                     _p(f"{line.qty:.2f}", RIGHT), _p(line.item.uom.code), _p(_qty(line.rate), RIGHT),
                     _p(f"{line.discount_pct:.2f}", RIGHT), _p(f"{line.taxable_value:.2f}", RIGHT)])
    lines_t = Table(rows, colWidths=[w * WIDTH for w in (0.05, 0.12, 0.25, 0.09, 0.06, 0.09, 0.06, 0.1, 0.07, 0.11)], repeatRows=1)
    lines_t.setStyle(TableStyle([*GRID.getCommands(), HEADER_BG]))

    totals = [["TOTAL TAXABLE", order.taxable_value], ["IGST", order.igst_amount], ["CGST", order.cgst_amount],
              ["SGST", order.sgst_amount]]
    if order.cess_amount:
        totals.append(["CESS", order.cess_amount])
    totals.append(["TOTAL", order.grand_total])
    totals_t = Table([[_p(a, SMALL_B if a in ("TOTAL", "TOTAL TAXABLE") else SMALL), _p(f"{b:.2f}", RIGHT_B if a == "TOTAL" else RIGHT)]
                      for a, b in totals], colWidths=[WIDTH * 0.25, WIDTH * 0.15])
    summary = Table([[_p(f"<b>TOTAL QUANTITY :</b> {total_qty:.2f}"), _p(f"<b>SUB TOTAL INR</b> {order.taxable_value:.2f}", RIGHT)],
                     ["", totals_t]], colWidths=[WIDTH * 0.6, WIDTH * 0.4])
    summary.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.4, colors.grey), ("VALIGN", (0, 0), (-1, -1), "TOP")]))

    terms = Table([
        [_p(f"<b>Terms & Conditions:</b><br/>{order.terms or ''}"
            + _payment_line(order)
            + (f"<br/>Quotation ref.: {order.quotation_ref} {_d(order.quotation_date)}" if order.quotation_ref else ""))],
        [Table([[_p(f"In word INR {rupees_in_words(order.grand_total).upper()}"),
                 _p(f"<b>Grand Total in INR</b>  <b>{order.grand_total:.2f}</b>", RIGHT)]], colWidths=[WIDTH * 0.65, WIDTH * 0.35])],
        [_p(f"<b>Special Instructions:</b><br/>{order.special_instructions or ''}")],
        [Table([[_p(f"<b>Validity From:</b> {_d(order.valid_from or order.date)} <b>Up To</b> {_d(order.valid_upto)}"),
                 _p(f"<b>{company.legal_name or company.name}</b><br/><br/><br/>Authorised Signature"
                    + (f"<br/><font size=6>Authorised by {order.authorised_by.get_full_name() or order.authorised_by.display_username}</font>"
                       if order.authorised_by_id else ""), RIGHT)]], colWidths=[WIDTH * 0.6, WIDTH * 0.4])],
        [_p("Copy : 1.Supplier 2. Purchase 3. Account        Prepared By        Checked By")],
    ], colWidths=[WIDTH])
    terms.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.4, colors.grey), ("LINEBELOW", (0, 0), (-1, -2), 0.4, colors.grey),
                               ("TOPPADDING", (0, 2), (0, 2), 4), ("BOTTOMPADDING", (0, 2), (0, 2), 30)]))
    footer = _p("We are pleased to confirm our acceptance to your above mentioned quotation to the extent and as per the details "
                "given below. You are requested to supply the following items as per terms & conditions here and as per general "
                "instructions of purchase. The supplies to be effected between 0900 hours to 1500 hours only.",
                ParagraphStyle("f", parent=SMALL, fontSize=6.5, leading=8))

    story = [head, name, ids_t, parties, lines_t, summary, KeepTogether(terms), Spacer(1, 1 * mm), footer]
    _doc(buffer, f"PO {order.number} - {company.name}").build(story)
    return buffer.getvalue()


# ---------------------------------------------------------------- purchase bill voucher


def render_bill(bill) -> bytes:
    buffer = BytesIO()
    company, party = bill.company, bill.party
    title = company.legal_name or company.name
    if bill.status == BillStatus.CANCELLED:
        title += " (CANCELLED)"
    elif bill.status == BillStatus.DRAFT:
        title += " (DRAFT)"
    name = Table([[Paragraph(safe_markup(title), ParagraphStyle("n", parent=HEAD, alignment=1, fontSize=13, leading=16))],
                  [_p(_company_block(company), ParagraphStyle("c", parent=SMALL, alignment=1))]], colWidths=[WIDTH])

    head = Table([
        [_p("<b>Voucher No.</b> " + (bill.number or "(draft)")), _p("<b>Voucher Date</b> " + _d(bill.date))],
        [_p(f"<b>Vendor Code</b> {party.code}<br/>{_party_block(party)}"),
         _p(f"<b>Bill No.</b> {bill.bill_no}    <b>Date</b> {_d(bill.bill_date)}<br/>"
            f"<b>RRGR No.</b> {bill.rrgr_no}    <b>Date</b> {_d(bill.rrgr_date)}<br/>"
            f"<b>Transporter</b> {bill.transporter}<br/><b>Vehicle No.</b> {bill.vehicle_no}")],
    ], colWidths=[WIDTH * 0.55, WIDTH * 0.45])
    head.setStyle(TableStyle([("LINEBELOW", (0, -1), (-1, -1), 0.6, colors.black), ("VALIGN", (0, 0), (-1, -1), "TOP")]))

    cols = ["SL", "MR No. / Date", "PO No. / Date", "Item Code / HSN", "Item Name", "Quantity", "Rate", "Disc.", "Taxable",
            "IGST", "CGST", "SGST"]
    rows = [[_p(c, SMALL_B) for c in cols]]
    total_qty = Decimal(0)
    for line in bill.lines.select_related("item", "mrn_line__receipt", "mrn_line__po_line__order"):
        total_qty += line.qty
        mrn = line.mrn_line
        po = mrn.po_line.order if mrn and mrn.po_line_id else None
        rows.append([
            _p(line.line_no), _p(f"{mrn.receipt.number}<br/>{_d(mrn.receipt.date)}" if mrn else "-"),
            _p(f"{po.number}<br/>{_d(po.date)}" if po else "-"), _p(f"{line.item.code}<br/>{line.hsn_code}"),
            _p(line.description), _p(_qty(line.qty), RIGHT), _p(f"{line.rate:.2f}", RIGHT), _p(f"{line.discount_pct:.2f}", RIGHT),
            _p(f"{line.taxable_value:.2f}", RIGHT), _p(_tax(line.igst_amount, line.gst_rate), RIGHT),
            _p(_tax(line.cgst_amount, line.gst_rate / 2), RIGHT), _p(_tax(line.sgst_amount, line.gst_rate / 2), RIGHT),
        ])
    lines_t = Table(rows, colWidths=[w * WIDTH for w in (0.04, 0.1, 0.1, 0.1, 0.16, 0.07, 0.07, 0.05, 0.09, 0.08, 0.07, 0.07)], repeatRows=1)
    lines_t.setStyle(TableStyle([*GRID.getCommands(), HEADER_BG]))

    left = [
        ("Basic Value", bill.taxable_value - bill.charges), ("Pack. & Forward", bill.packing_forwarding), ("Freight", bill.freight),
        ("Insurance Charges", bill.insurance), ("IGST", bill.igst_amount), ("CGST", bill.cgst_amount), ("SGST", bill.sgst_amount),
        ("CESS", bill.cess_amount), ("Miscellaneous Charges", bill.other_add), ("Less Discount", bill.other_less),
        ("TCS", bill.tcs_amount), ("Rounding Off (+/-)", bill.round_off), ("Total Bill Amount", bill.grand_total),
    ]
    right = [
        ("GST MODVAT", "True" if bill.itc_eligible else "False"), ("Total Qty", _qty(total_qty)), ("Doc.Type", "Invoice"),
        ("TDS", f"@ {bill.tds_rate:g}% on {bill.tds_basic:.2f}"), ("TDS Amount", f"{bill.tds_amount:.2f}"),
        ("Net Amount", f"{bill.net_payable:.2f}"),
    ]
    lt = Table([[_p(a, SMALL_B), _p(f"{b:.2f}", RIGHT)] for a, b in left], colWidths=[WIDTH * 0.3, WIDTH * 0.15])
    lt.setStyle(TableStyle([("LINEABOVE", (0, -1), (-1, -1), 0.6, colors.black)]))
    rt = Table([[_p(a, SMALL_B), _p(b, RIGHT)] for a, b in right], colWidths=[WIDTH * 0.3, WIDTH * 0.25])
    totals = Table([[lt, rt]], colWidths=[WIDTH * 0.45, WIDTH * 0.55])
    totals.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LINEBELOW", (0, 0), (-1, -1), 0.6, colors.black)]))

    story = [name, Spacer(1, 2 * mm), head, Spacer(1, 2 * mm), lines_t, Spacer(1, 2 * mm), totals]
    if bill.voucher_id:
        vrows = [[_p(c, SMALL_B) for c in ("SL.", "A/C", "PARTICULAR", "DEBIT", "CREDIT")]]
        dr = cr = Decimal(0)
        for n, vl in enumerate(bill.voucher.lines.select_related("account"), start=1):
            dr += vl.debit
            cr += vl.credit
            vrows.append([_p(n), _p(vl.account.code), _p(vl.account.name.upper()),
                          _p(f"{vl.debit:.2f}" if vl.debit else "", RIGHT), _p(f"{vl.credit:.2f}" if vl.credit else "", RIGHT)])
        vrows.append([_p("TOTAL", SMALL_B), "", "", _p(f"{dr:.2f}", RIGHT_B), _p(f"{cr:.2f}", RIGHT_B)])
        vt = Table(vrows, colWidths=[w * WIDTH for w in (0.06, 0.14, 0.5, 0.15, 0.15)])
        vt.setStyle(TableStyle([("LINEBELOW", (0, 0), (-1, 0), 0.6, colors.black), ("LINEABOVE", (0, -1), (-1, -1), 0.6, colors.black),
                                ("LINEBELOW", (0, -1), (-1, -1), 0.6, colors.black)]))
        story += [Spacer(1, 6 * mm), vt]
    prepared = bill.posted_by.get_full_name() or bill.posted_by.display_username if bill.posted_by_id else ""
    story += [Spacer(1, 3 * mm), _p(f"Remarks: {bill.remarks}"), Spacer(1, 10 * mm),
              Table([[_p(f"<b>Prepared By</b> {prepared}"), _p("<b>Checked By</b>"), _p("<b>Accounts Manager</b>", RIGHT)]],
                    colWidths=[WIDTH / 3] * 3)]
    _doc(buffer, f"Purchase bill {bill.number} - {company.name}").build(story)
    return buffer.getvalue()


# ---------------------------------------------------------------- purchase return / debit note


def render_return(ret) -> bytes:
    """Goods sent back to a supplier. Against a passed bill it is also our debit note."""
    buffer = BytesIO()
    company, party = ret.company, ret.party
    title = "DEBIT NOTE / PURCHASE RETURN" if ret.bill_id else "PURCHASE RETURN CHALLAN"
    if ret.status == BillStatus.CANCELLED:
        title += " (CANCELLED)"
    elif ret.status == BillStatus.DRAFT:
        title += " (DRAFT)"
    name = Table([
        [Paragraph(safe_markup(company.legal_name or company.name), ParagraphStyle("n", parent=HEAD, alignment=1, fontSize=13, leading=16))],
        [_p(_company_block(company), ParagraphStyle("c", parent=SMALL, alignment=1))],
        [_p(f"GSTIN : {company.gstin or '-'}", CENTER_B)],
        [Paragraph(title, ParagraphStyle("t", parent=TITLE, alignment=1))],
    ], colWidths=[WIDTH])

    ewb = ret.eway_bills.filter(status="GENERATED").order_by("-ewb_date").first()
    against = (f"<b>Against Bill</b> {ret.bill.bill_no}    <b>Date</b> {_d(ret.bill.bill_date)}<br/>"
               f"<b>Our Voucher</b> {ret.bill.number}" if ret.bill_id else "<b>Against Bill</b> -")
    head = Table([
        [_p("<b>Return No.</b> " + (ret.number or "(draft)")), _p("<b>Date</b> " + _d(ret.date))],
        [_p(f"<b>To (Supplier)</b> {party.code}<br/>{_party_block(party)}"),
         _p(f"{against}<br/><b>Reason</b> {ret.reason}<br/>"
            f"<b>Transporter</b> {ret.transporter}<br/><b>Vehicle No.</b> {ret.vehicle_no}"
            + (f"<br/><b>E-way Bill</b> {ewb.ewb_no}    {_d(ewb.ewb_date)}" if ewb else ""))],
    ], colWidths=[WIDTH * 0.55, WIDTH * 0.45])
    head.setStyle(TableStyle([("LINEBELOW", (0, -1), (-1, -1), 0.6, colors.black), ("VALIGN", (0, 0), (-1, -1), "TOP")]))

    cols = ["SL", "Item Code / HSN", "Item Name", "MR No.", "Qty", "Unit", "Rate", "Taxable", "IGST", "CGST", "SGST", "Total"]
    rows = [[_p(c, SMALL_B) for c in cols]]
    total_qty = Decimal(0)
    for line in ret.lines.select_related("item", "mrn_line__receipt"):
        total_qty += line.qty
        rows.append([
            _p(line.line_no), _p(f"{line.item.code}<br/>{line.hsn_code}"), _p(line.description or line.item.name),
            _p(line.mrn_line.receipt.number if line.mrn_line_id else "-"), _p(_qty(line.qty), RIGHT), _p(line.uqc),
            _p(f"{line.net_rate:.2f}", RIGHT), _p(f"{line.taxable_value:.2f}", RIGHT), _p(_tax(line.igst_amount, line.gst_rate), RIGHT),
            _p(_tax(line.cgst_amount, line.gst_rate / 2), RIGHT), _p(_tax(line.sgst_amount, line.gst_rate / 2), RIGHT),
            _p(f"{line.line_total:.2f}", RIGHT),
        ])
    lines_t = Table(rows, colWidths=[w * WIDTH for w in (0.045, 0.1, 0.16, 0.11, 0.07, 0.06, 0.07, 0.085, 0.08, 0.075, 0.075, 0.07)],
                    repeatRows=1)
    lines_t.setStyle(TableStyle([*GRID.getCommands(), HEADER_BG]))

    sums = [("Total Qty", _qty(total_qty)), ("Taxable Value", f"{ret.taxable_value:.2f}"), ("IGST", f"{ret.igst_amount:.2f}"),
            ("CGST", f"{ret.cgst_amount:.2f}"), ("SGST", f"{ret.sgst_amount:.2f}"), ("CESS", f"{ret.cess_amount:.2f}"),
            ("Total Value", f"{ret.grand_total:.2f}")]
    st = Table([[_p(a, SMALL_B), _p(b, RIGHT_B if a == "Total Value" else RIGHT)] for a, b in sums],
               colWidths=[WIDTH * 0.2, WIDTH * 0.15])
    st.setStyle(TableStyle([("LINEABOVE", (0, -1), (-1, -1), 0.6, colors.black)]))
    words = _p(f"<b>Amount in words:</b> {rupees_in_words(ret.grand_total)}")
    totals = Table([[words, st]], colWidths=[WIDTH * 0.65, WIDTH * 0.35])
    totals.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LINEBELOW", (0, 0), (-1, -1), 0.6, colors.black)]))

    note = ("We have debited your account with the above amount for the goods returned." if ret.bill_id
            else "The above goods are returned to you. Please acknowledge receipt.")
    prepared = (ret.posted_by.get_full_name() or ret.posted_by.display_username) if ret.posted_by_id else ""
    story = [name, Spacer(1, 2 * mm), head, Spacer(1, 2 * mm), lines_t, Spacer(1, 2 * mm), totals, Spacer(1, 3 * mm),
             _p(note), _p(f"Remarks: {ret.remarks}") if ret.remarks else Spacer(1, 0), Spacer(1, 12 * mm),
             KeepTogether(Table([[_p(f"<b>Prepared By</b> {prepared}"), _p("<b>Receiver's Signature</b>", CENTER_B),
                                  _p(f"<b>For {company.legal_name or company.name}</b><br/><br/><br/>{signatory_text(company)}", RIGHT)]],
                                colWidths=[WIDTH / 3] * 3, style=[("VALIGN", (0, 0), (-1, -1), "BOTTOM")]))]
    _doc(buffer, f"Purchase return {ret.number} - {company.name}").build(story)
    return buffer.getvalue()
