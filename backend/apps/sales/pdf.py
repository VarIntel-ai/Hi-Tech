"""Tax invoice and debit/credit note PDFs.

Content follows the legacy invoice layout: seller and buyer blocks, consignee,
place of supply, PO reference, vendor code, customer part codes, HSN-wise
lines, tax totals, amounts in words, transport details, IRN and QR code, bank
details, terms, and one page per copy (original / duplicate / triplicate).
"""

from decimal import Decimal
from xml.sax.saxutils import escape
from io import BytesIO

from django.utils import timezone
from reportlab.graphics.barcode.qr import QrCodeWidget
from reportlab.graphics.shapes import Drawing
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from .models import SalesInvoice
from .words import rupees_in_words

# Copy names as GST rule 46/48 words them.
INVOICE_COPIES = ["ORIGINAL FOR RECIPIENT", "DUPLICATE FOR TRANSPORTER", "TRIPLICATE FOR SUPPLIER", "EXTRA COPY"]

_styles = getSampleStyleSheet()
SMALL = ParagraphStyle("small", parent=_styles["Normal"], fontSize=7.5, leading=9)
SMALL_B = ParagraphStyle("smallb", parent=SMALL, fontName="Helvetica-Bold")
TITLE = ParagraphStyle("title", parent=_styles["Title"], fontSize=13, leading=15, spaceAfter=0)
HEAD = ParagraphStyle("head", parent=_styles["Normal"], fontSize=11, leading=13, fontName="Helvetica-Bold")
GRID = TableStyle([("GRID", (0, 0), (-1, -1), 0.4, colors.grey), ("VALIGN", (0, 0), (-1, -1), "TOP")])


def _money(value):
    return f"{Decimal(value):,.2f}"


def _qty(value):
    return f"{Decimal(value).normalize():f}"


def _rate(value):
    """Rates keep up to 4 decimals (22.8000 prints as 22.80, 22.8125 as 22.8125)."""
    value = Decimal(value)
    return f"{value:,.4f}" if value != value.quantize(Decimal("0.01")) else f"{value:,.2f}"


_ALLOWED_TAGS = ("<b>", "</b>", "<br/>")


def safe_markup(text):
    """Text typed by users (names, addresses, remarks) is shown as typed: only our own bold and
    line-break tags are kept, so a stray '<' or '&' can neither break the print nor add links or images."""
    text = escape(str(text or "")).replace("\n", "<br/>")
    for tag in _ALLOWED_TAGS:
        text = text.replace(escape(tag), tag)
    return text


def _local(value):
    """Stored times are UTC; print them in Indian time."""
    return timezone.localtime(value) if value else None


def _p(text, style=SMALL):
    return Paragraph(safe_markup(text), style)


def _qr(data, size=28 * mm):
    widget = QrCodeWidget(data)
    x1, y1, x2, y2 = widget.getBounds()
    drawing = Drawing(size, size, transform=[size / (x2 - x1), 0, 0, size / (y2 - y1), 0, 0])
    drawing.add(widget)
    return drawing


def render(doc, copies=None) -> bytes:
    is_invoice = isinstance(doc, SalesInvoice)
    copies = copies or (INVOICE_COPIES if is_invoice else ["ORIGINAL", "DUPLICATE"])
    buffer = BytesIO()
    pdf = SimpleDocTemplate(
        buffer, pagesize=A4, leftMargin=10 * mm, rightMargin=10 * mm, topMargin=8 * mm, bottomMargin=10 * mm,
        title=f"{doc} - {doc.company.name}",
    )
    story = []
    for i, copy in enumerate(copies):
        if i:
            story.append(PageBreak())
        story += _page(doc, copy, is_invoice)
    pdf.build(story)
    return buffer.getvalue()


def _page(doc, copy, is_invoice):
    company = doc.company
    width = A4[0] - 20 * mm
    einv = getattr(doc, "einvoice", None)
    job_work = is_invoice and doc.job_work
    # CMC prints "Tax Invoice" on job work bills too, with the sale type (JOB WORK SALE) under it; a SERVICE bill
    # (BILLMAS.S_TYPE, every line a service) is titled "Service invoice".
    sale_type = doc.get_sale_type() if is_invoice else ""
    title = ("SERVICE INVOICE" if sale_type == "SERVICE" else "TAX INVOICE") if is_invoice else doc.get_note_type_display().upper()
    if doc.status == "X":
        title += " (CANCELLED)"
    elif doc.status == "D":
        title += " (DRAFT - NOT VALID)"

    tagline = (company.invoice_tagline or "").strip()
    # The plant's GSTIN and address when it is registered separately, else the company's.
    from apps.core.seller import seller_of

    s = seller_of(doc)
    seller = (
        f"<b>{s.legal_name}</b><br/>"
        + (tagline.replace("\n", "<br/>") + "<br/>" if tagline else "")
        + f"{s.address1} {s.address2}<br/>"
        f"{s.city} - {s.pincode}, {s.state.name} (State code {s.state.code})<br/>"
        f"GSTIN: <b>{getattr(doc, 'seller_gstin', '') or s.gstin or '-'}</b>  PAN: {company.pan or '-'}"
        + (f"  CIN: {company.cin}" if company.cin else "")
        + (f"<br/>Phone: {company.phone}  Email: {company.email}" if company.phone or company.email else "")
    )
    header = Table(
        [[_p(seller, ParagraphStyle("s", parent=SMALL, fontSize=8.5, leading=11)),
          [Paragraph(safe_markup(title), TITLE), *([_p("Job work", SMALL_B)] if job_work else []), _p(copy, SMALL_B)]]],
        colWidths=[width * 0.62, width * 0.38],
    )
    header.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("ALIGN", (1, 0), (1, 0), "RIGHT")]))

    meta = [
        ["Document no.", doc.number or "(draft)", "Date", doc.date.strftime("%d-%m-%Y")],
        ["Place of supply", f"{doc.place_of_supply.name} ({doc.place_of_supply.code})" if doc.place_of_supply else "-",
         "Reverse charge", "Yes" if doc.reverse_charge else "No"],
    ]
    if is_invoice:
        meta.append([
            "PO no. & date",
            f"{doc.customer_po_no} {doc.customer_po_date:%d-%m-%Y}" if doc.customer_po_date else (doc.customer_po_no or "-"),
            "Vendor code", (doc.vendor_code if doc.posted_at else doc.party.vendor_code) or "-",
        ])
        meta.append([
            # As billed: the due date frozen on the bill (CMC BILLMAS.CR_DAYS), not the party's credit days today.
            "Credit days", str(doc.credit_days) if doc.credit_days else "-",
            "Payment due date", doc.due_date.strftime("%d-%m-%Y") if doc.due_date else "-",
        ])
    elif doc.against_invoice_id:
        inv = doc.against_invoice
        meta.append(["Against invoice", f"{inv.number} dt. {inv.date:%d-%m-%Y}", "Reason", doc.get_reason_display()])
    if not is_invoice and doc.customer_ref_no:
        ref_date = f" dt. {doc.customer_ref_date:%d-%m-%Y}" if doc.customer_ref_date else ""
        meta.append(["Your debit note", f"{doc.customer_ref_no}{ref_date}", "GST reason", doc.get_gst_reason_display() or "-"])
    meta_t = Table([[_p(a, SMALL_B), _p(b), _p(c, SMALL_B), _p(d)] for a, b, c, d in meta],
                   colWidths=[width * 0.16, width * 0.34, width * 0.16, width * 0.34])
    meta_t.setStyle(GRID)

    party = doc.party
    # The party's print name (legacy ACMAS.AC_NAME_L) when set; the e-invoice keeps the legal name in bill_name.
    buyer = f"<b>{party.print_name.strip() or doc.bill_name}</b><br/>{doc.bill_address}<br/>{doc.bill_state.name if doc.bill_state else ''}" \
            f" (State code {doc.bill_state.code if doc.bill_state else '-'})<br/>GSTIN: <b>{doc.bill_gstin or 'Unregistered'}</b>"
    # CMC also prints the buyer's PAN, contact person, mobile and email.
    if party.pan:
        buyer += f"  PAN: {party.pan}"
    contact = "  ".join(x for x in (party.contact_person, party.phone) if x)
    if contact:
        buyer += f"<br/>Contact: {contact}"
    if party.email:
        buyer += f"<br/>Email: {party.email}"
    ship = getattr(doc, "ship_to", None)
    consignee = (
        f"<b>{ship.name}</b><br/>{ship.address1} {ship.address2}<br/>{ship.city} - {ship.pincode}, {ship.state.name}"
        f"<br/>GSTIN: {ship.gstin or '-'}" if ship else "Same as buyer"
    )
    parties = Table([[_p("NAME & ADDRESS OF BUYER", SMALL_B), _p("NAME & ADDRESS OF CONSIGNEE", SMALL_B)],
                     [_p(buyer), _p(consignee)]], colWidths=[width / 2, width / 2])
    parties.setStyle(GRID)

    lines = list(doc.lines.all())
    # Each tax with its own rate and amount, as CMC prints them (R_CGST / CGST_AMT ...) and GST rule 46 asks.
    inter_state = any(line.igst_amount for line in lines)
    tax_heads = ["IGST"] if inter_state else ["CGST", "SGST"]
    cols = ["#", "Description", "HSN/SAC", "Qty", "Unit", "Rate", "Disc.", "Taxable", *tax_heads, "Total"]
    rows = [[_p(c, SMALL_B) for c in cols]]
    for line in lines:
        desc = line.description
        code = getattr(line, "customer_item_code", "")
        if code:
            desc += f"<br/>Part no.: {code}"
        # Boxes and box breakdown, as CMC prints them (T_CASE, P_SIZE1 / P_SIZE2).
        boxes = getattr(line, "packets", 0)
        breakdown = getattr(line, "breakdown", "")
        if boxes or breakdown:
            # _p escapes the text (only <b> and <br/> survive), so no markup of our own here.
            box_text = f"Boxes: {boxes}" if boxes else ""
            if breakdown:
                box_text += f" ({breakdown})" if box_text else breakdown
            desc += f"<br/>{box_text}"
        if inter_state:
            taxes = [_tax_cell(line.gst_rate, line.igst_amount)]
        else:
            taxes = [_tax_cell(line.gst_rate / 2, line.cgst_amount), _tax_cell(line.gst_rate / 2, line.sgst_amount)]
        rows.append([
            _p(line.line_no), _p(desc), _p(line.hsn_code), _p(_qty(line.qty)), _p(line.uqc), _p(_rate(line.rate)),
            _p(_money(line.discount_amount)), _p(_money(line.taxable_value)), *taxes, _p(_money(line.line_total)),
        ])
    widths = (0.04, 0.19, 0.09, 0.07, 0.06, 0.07, 0.06, 0.11) + ((0.18,) if inter_state else (0.09, 0.09)) + (0.13,)
    lines_t = Table(rows, colWidths=[w * width for w in widths], repeatRows=1)
    lines_t.setStyle(TableStyle([*GRID.getCommands(), ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#eeeeee"))]))
    hsn_t = _hsn_summary(doc, lines, inter_state, width)

    totals = [["Total taxable value", _money(doc.taxable_value - getattr(doc, "freight_amount", 0))]]
    if is_invoice and doc.freight_amount:
        totals.append(["Freight & cartage", _money(doc.freight_amount)])
    for label, value in (("CGST", doc.cgst_amount), ("SGST", doc.sgst_amount), ("IGST", doc.igst_amount), ("Cess", doc.cess_amount)):
        if value:
            totals.append([label, _money(value)])
    if is_invoice and doc.tcs_amount:
        totals.append([f"TCS @ {doc.tcs_rate:g}%", _money(doc.tcs_amount)])
    if doc.round_off:
        totals.append(["Round off", _money(doc.round_off)])
    totals.append(["GRAND TOTAL", _money(doc.grand_total)])
    totals_t = Table([[_p(a, SMALL_B), _p(b, SMALL_B if a == "GRAND TOTAL" else SMALL)] for a, b in totals],
                     colWidths=[width * 0.22, width * 0.16])
    totals_t.setStyle(TableStyle([*GRID.getCommands(), ("ALIGN", (1, 0), (1, -1), "RIGHT")]))

    words = (
        f"<b>Amount in words:</b> {rupees_in_words(doc.grand_total)}<br/>"
        f"<b>GST in words:</b> {rupees_in_words(doc.tax_amount)}"
    )
    left = [_p(words)]
    if not is_invoice and _note_transport(doc):
        left += [Spacer(1, 2 * mm), _p(_note_transport(doc))]
    if is_invoice:
        ewb_no, ewb_until = _eway_bill(doc, einv)
        ewb_date = None
        if not ewb_no and doc.manual_ewb_no:
            # Made on the portal by hand (CMC ST38_NO): printed with its date when one was typed.
            ewb_no, ewb_date = doc.manual_ewb_no, doc.manual_ewb_date
        removal = _local(doc.removal_at or doc.posted_at)
        prepared = _local(doc.created_at)
        weight = f"{_qty(doc.gross_weight_kg)} kg" if doc.gross_weight_kg else "-"
        transport = (
            f"<b>Transporter:</b> {doc.transporter_name or '-'}  <b>Mode:</b> {doc.get_transport_mode_display()}  "
            f"<b>Vehicle no.:</b> {doc.vehicle_no or '-'}"
            + (f"  <b>Driver:</b> {doc.driver_name}" if doc.driver_name else "")
            + f"<br/><b>LR no.:</b> {doc.lr_no or '-'}  "
            f"<b>Packages:</b> {doc.packages or '-'}"
            + (f" ({doc.packing_note})" if doc.packing_note else "")
            + f"  <b>Gross weight:</b> {weight}"
            + (f"  <b>Doc. through:</b> {doc.doc_through}" if doc.doc_through else "")
            + "<br/>"
            f"<b>Date & time of preparation:</b> {prepared.strftime('%d-%m-%Y %I:%M %p') if prepared else '-'}  "
            f"<b>Date & time of removal:</b> {removal.strftime('%d-%m-%Y %I:%M %p') if removal else '-'}"
            + (f"<br/><b>E-way bill no.:</b> {ewb_no}" + (f" dt. {ewb_date:%d-%m-%Y}" if ewb_date else "")
               + (f"  valid until {ewb_until:%d-%m-%Y}" if ewb_until else "")
               if ewb_no else "")
        )
        left += [Spacer(1, 2 * mm), _p(transport)]
    if company.bank_account_no:
        left += [Spacer(1, 2 * mm), _p(
            f"<b>Bank:</b> {company.bank_name}, {company.bank_branch}<br/><b>A/c no.:</b> {company.bank_account_no}  "
            f"<b>IFSC:</b> {company.bank_ifsc}" + (f"  <b>MICR:</b> {company.bank_micr}" if company.bank_micr else "")
        )]
    if doc.remarks:
        left += [Spacer(1, 2 * mm), _p(f"<b>Remarks:</b> {doc.remarks}")]
    summary = Table([[left, totals_t]], colWidths=[width * 0.62, width * 0.38])
    summary.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"),
                                 ("LEFTPADDING", (1, 0), (1, 0), 0), ("RIGHTPADDING", (1, 0), (1, 0), 0)]))

    story = [header, Spacer(1, 2 * mm), meta_t, Spacer(1, 2 * mm), parties, Spacer(1, 2 * mm), lines_t,
             Spacer(1, 2 * mm), summary, Spacer(1, 2 * mm), hsn_t]
    if job_work:
        story += [Spacer(1, 2 * mm), *_annexure(doc, width)]

    if einv is not None and einv.irn:
        irn_text = (
            f"<b>IRN:</b> {einv.irn}<br/><b>Ack no.:</b> {einv.ack_no}  <b>Ack date:</b> "
            f"{_local(einv.ack_date):%d-%m-%Y %H:%M}"
        )
        irn_t = Table([[_p(irn_text), _qr(einv.signed_qr)]], colWidths=[width * 0.75, width * 0.25])
        irn_t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("BOX", (0, 0), (-1, -1), 0.4, colors.grey)]))
        story += [Spacer(1, 2 * mm), irn_t]

    terms = company.invoice_terms or "Subject to local jurisdiction."
    sign = Table(
        [[_p(f"<b>Terms & conditions</b><br/>{terms}"),
          _p(f"For <b>{s.legal_name}</b><br/><br/><br/><br/>{signatory_text(company)}")]],
        colWidths=[width * 0.62, width * 0.38],
    )
    sign.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.4, colors.grey), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                              ("ALIGN", (1, 0), (1, 0), "RIGHT")]))
    story += [Spacer(1, 2 * mm), KeepTogether(sign)]
    return story


def signatory_text(company):
    """Under the signature: the authorised signatory's name and designation when set (CMC AU_NAME / AU_STAT),
    then "Authorised signatory", as CMC prints them."""
    name = (company.signatory_name or "").strip()
    designation = (company.signatory_designation or "").strip()
    parts = [p for p in (f"<b>{name}</b>" if name else "", designation) if p]
    return "<br/>".join([*parts, "Authorised signatory"])


def _note_transport(doc):
    """The transport block of a debit/credit note: how returned goods came back (CMC BILLMAS_DC VEH_NO, D_NAME,
    TRANSPORT, T_CASE, PACKING). Empty when none of it was filled."""
    if not (doc.vehicle_no or doc.driver_name or doc.transporter_name or doc.packages or doc.packing_note or doc.doc_through):
        return ""
    return (
        f"<b>Transporter:</b> {doc.transporter_name or '-'}  <b>Vehicle no.:</b> {doc.vehicle_no or '-'}"
        + (f"  <b>Driver:</b> {doc.driver_name}" if doc.driver_name else "")
        + f"<br/><b>Packages:</b> {doc.packages or '-'}" + (f" ({doc.packing_note})" if doc.packing_note else "")
        + (f"  <b>Doc. through:</b> {doc.doc_through}" if doc.doc_through else "")
    )


def _tax_cell(rate, amount):
    return _p(f"{rate:g}%<br/>{_money(amount)}")


def _hsn_summary(doc, lines, inter_state, width):
    """HSN-wise tax summary, as CMC prints it under the lines (vsBillHSNValue): one row per HSN and rate."""
    from apps.masters.models import Hsn

    groups = {}
    for line in lines:
        g = groups.setdefault((line.hsn_code, line.gst_rate), {"taxable": Decimal(0), "cgst": Decimal(0),
                                                               "sgst": Decimal(0), "igst": Decimal(0)})
        g["taxable"] += line.taxable_value
        g["cgst"] += line.cgst_amount
        g["sgst"] += line.sgst_amount
        g["igst"] += line.igst_amount
    names = dict(Hsn.objects.filter(company=doc.company, code__in={code for code, _ in groups}).values_list("code", "description"))
    tax_heads = ["IGST rate", "IGST amount"] if inter_state else ["CGST rate", "CGST amount", "SGST rate", "SGST amount"]
    data = [[_p(h, SMALL_B) for h in ["HSN/SAC", "Description", "Taxable value", *tax_heads, "Total tax"]]]
    total = {"taxable": Decimal(0), "cgst": Decimal(0), "sgst": Decimal(0), "igst": Decimal(0)}
    for (code, rate), g in groups.items():
        for k in total:
            total[k] += g[k]
        taxes = ([f"{rate:g}%", _money(g["igst"])] if inter_state
                 else [f"{rate / 2:g}%", _money(g["cgst"]), f"{rate / 2:g}%", _money(g["sgst"])])
        data.append([_p(code), _p(names.get(code, "")), _p(_money(g["taxable"])), *[_p(t) for t in taxes],
                     _p(_money(g["cgst"] + g["sgst"] + g["igst"]))])
    taxes = [""] + [_p(_money(total["igst"]), SMALL_B)] if inter_state else \
        ["", _p(_money(total["cgst"]), SMALL_B), "", _p(_money(total["sgst"]), SMALL_B)]
    data.append([_p("Total", SMALL_B), "", _p(_money(total["taxable"]), SMALL_B), *taxes,
                 _p(_money(total["cgst"] + total["sgst"] + total["igst"]), SMALL_B)])
    widths = (0.1, 0.3, 0.14) + ((0.12, 0.17) if inter_state else (0.07, 0.11, 0.07, 0.11)) + (0.1,)
    widths = [w / sum(widths) * width for w in widths]
    table = Table(data, colWidths=widths, repeatRows=1)
    table.setStyle(TableStyle([*GRID.getCommands(), ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#eeeeee"))]))
    return KeepTogether(table)


def _eway_bill(doc, einv):
    """The live e-way bill for this invoice: made with the IRN, or made on its own from the invoice."""
    if einv is not None and einv.ewb_active:
        return einv.ewb_no, _local(einv.ewb_valid_until)
    from apps.gst.models import EwayBill

    ewb = (EwayBill.objects.filter(invoice=doc, status=EwayBill.Status.GENERATED).exclude(ewb_no="")
           .order_by("-ewb_date", "-pk").first())
    if ewb is None:
        return "", None
    return ewb.ewb_no, _local(ewb.valid_until)


def _annexure(doc, width):
    """The "Job work only" annexure: which customer challans these parts came on, and what is left."""
    from .services import job_work_annexure

    rows = job_work_annexure(doc)
    head = ["57(F)4 no. - date", "Item", "Unit", "Received qty", "Received value", "Desp. qty before",
            "Desp. qty now", "Desp. value", "Balance qty"]
    data = [[_p(h, SMALL_B) for h in head]]
    for r in rows:
        data.append([
            _p(f"{r['f57_no']}  {r['f57_date']:%d-%m-%y}"), _p(f"{r['item_code']}<br/>{r['item_name']}"), _p(r["uom"]),
            _p(_qty(r["received_qty"])), _p(_money(r["received_value"])), _p(_qty(r["previous_qty"])),
            _p(_qty(r["qty"])), _p(_money(r["value"])), _p(_qty(r["balance_qty"])),
        ])
    if not rows:
        data.append([_p("No customer challan linked to this invoice.")] + [""] * 8)
    goods_value = sum((r["value"] for r in rows), start=Decimal(0))
    data.append([_p("Total", SMALL_B), "", "", "", "", "", _p(_qty(sum((r["qty"] for r in rows), start=Decimal(0))), SMALL_B),
                 _p(_money(goods_value), SMALL_B), ""])
    table = Table(data, colWidths=[w * width for w in (0.13, 0.2, 0.06, 0.09, 0.1, 0.1, 0.1, 0.11, 0.11)], repeatRows=1)
    table.setStyle(TableStyle([*GRID.getCommands(), ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#eeeeee")),
                               ("SPAN", (0, len(data) - 1), (5, len(data) - 1))]))
    note = _p(
        f"<b>Original value of goods despatched:</b> {_money(goods_value)}    "
        f"<b>E-way bill value (goods + this invoice):</b> {_money(goods_value + doc.grand_total)}"
    )
    return [KeepTogether([Paragraph("ANNEXURE - JOB WORK ONLY", HEAD), Spacer(1, 1 * mm), table, Spacer(1, 1 * mm), note])]
