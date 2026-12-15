"""E-way bill print: one A4 page laid out like the portal's own print (EWB details, addresses, goods,
transport, vehicle), with the number as a barcode and a QR code, so the driver gets a sheet without anyone
logging in to the portal. Works for a stand-alone e-way bill and for one made with the IRN.

In practice mode (no real portal) the page says so in red: it is not a government document."""

from decimal import Decimal
from io import BytesIO
from types import SimpleNamespace

from django.conf import settings
from django.utils import timezone
from reportlab.graphics.barcode import code128
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from apps.core.models import State
from apps.sales.pdf import SMALL, SMALL_B, _local, _money, _p, _qr, _qty

from . import ewaybill
from .models import EInvoice, EwayBill
from .providers import ProviderError, get_provider
from .sandbox import parse_datetime

TITLE = ParagraphStyle("ewbtitle", parent=SMALL_B, fontSize=14, leading=17)
SECTION = ParagraphStyle("ewbsec", parent=SMALL_B, fontSize=8.5, leading=11, textColor=colors.white)
WARN = ParagraphStyle("ewbwarn", parent=SMALL_B, fontSize=9, leading=12, textColor=colors.HexColor("#c0262d"))
LINE = 0.4
BOX = TableStyle([("BOX", (0, 0), (-1, -1), LINE, colors.grey), ("INNERGRID", (0, 0), (-1, -1), LINE, colors.lightgrey),
                  ("VALIGN", (0, 0), (-1, -1), "TOP"), ("TOPPADDING", (0, 0), (-1, -1), 2.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5)])


def from_einvoice(einv: EInvoice):
    """The e-way bill made with the IRN, as an unsaved EwayBill built from its invoice, plus its lines."""
    data = ewaybill.prefill_from_invoice(einv.invoice)
    lines = [SimpleNamespace(**l) for l in data.pop("lines", [])]
    fields = {f.name: f for f in EwayBill._meta.concrete_fields}
    ewb = EwayBill(company=einv.company, **{fields[k].attname: v for k, v in data.items() if k in fields})
    ewb.ewb_no, ewb.ewb_date, ewb.valid_until = einv.ewb_no, einv.ewb_date, einv.ewb_valid_until
    ewb.vehicle_no = einv.ewb_vehicle_no or ewb.vehicle_no
    ewb.status = EwayBill.Status.GENERATED if einv.ewb_active else EwayBill.Status.CANCELLED
    return ewb, lines, einv.irn


def _num(value):
    """Portal numbers come as floats: as Decimal through their text, so 0.1 stays 0.1."""
    return None if value in (None, "") else Decimal(str(value))


def from_portal(ewb: EwayBill, lines):
    """Ask the portal for the e-way bill as it stands now and lay its details over ours (unsaved), so the print shows
    what the portal has: a vehicle changed there by the transporter, the current validity, a cancellation.
    Returns (ewb, lines, part_b_rows, source) where source says where the details came from."""
    try:
        d = get_provider().get_bill(ewb.from_gstin, ewb.ewb_no) or {}
    except (ProviderError, NotImplementedError, OSError) as exc:
        return ewb, lines, [], f"Portal not reachable ({str(exc)[:80]}): printed from the details saved in the ERP."
    if d.get("mock") or not d:
        return ewb, lines, [], "Practice mode: printed from the details saved in the ERP."
    text = lambda *keys: " ".join(str(d[k]).strip() for k in keys if d.get(k))
    for field, value in {
        "ewb_date": parse_datetime(d.get("ewayBillDate")), "valid_until": parse_datetime(d.get("validUpto")),
        "from_gstin": d.get("fromGstin"), "from_name": d.get("fromTrdName"), "from_address": text("fromAddr1", "fromAddr2"),
        "from_place": d.get("fromPlace"), "from_pincode": str(d.get("fromPincode") or ""),
        "to_gstin": d.get("toGstin"), "to_name": d.get("toTrdName"), "to_address": text("toAddr1", "toAddr2"),
        "to_place": d.get("toPlace"), "to_pincode": str(d.get("toPincode") or ""),
        "total_value": _num(d.get("totalValue")), "cgst_value": _num(d.get("cgstValue")), "sgst_value": _num(d.get("sgstValue")),
        "igst_value": _num(d.get("igstValue")), "cess_value": _num(d.get("cessValue")), "other_value": _num(d.get("otherValue")),
        "total_inv_value": _num(d.get("totInvValue")), "distance_km": d.get("actualDist"),
        "transporter_id": d.get("transporterId"), "transporter_name": d.get("transporterName"),
    }.items():
        if value not in (None, ""):
            setattr(ewb, field, value)
    if str(d.get("status") or "").upper() == "CNL":
        ewb.status = EwayBill.Status.CANCELLED
    items = d.get("itemList") or []
    if items:
        lines = [SimpleNamespace(product_name=i.get("productName") or "", product_desc=i.get("productDesc") or "",
                                 hsn_code=str(i.get("hsnCode") or ""), qty=_num(i.get("quantity")) or 0, unit=i.get("qtyUnit") or "",
                                 taxable_value=_num(i.get("taxableAmount")) or 0, cgst_rate=_num(i.get("cgstRate")) or 0,
                                 sgst_rate=_num(i.get("sgstRate")) or 0, igst_rate=_num(i.get("igstRate")) or 0, cess_rate=_num(i.get("cessRate")) or 0)
                 for i in items]
    # Every Part B the portal holds, oldest first; the latest one is the vehicle now.
    rows = sorted(d.get("VehiclListDetails") or [], key=lambda v: parse_datetime(v.get("enteredDate")) or timezone.now())
    if rows:
        last = rows[-1]
        ewb.vehicle_no = last.get("vehicleNo") or ewb.vehicle_no
        ewb.trans_mode = str(last.get("transMode") or ewb.trans_mode)
        ewb.trans_doc_no = last.get("transDocNo") or ewb.trans_doc_no
    return ewb, lines, rows, f"Details from the e-way bill portal, {timezone.localtime():%d/%m/%Y %I:%M %p}."


def qr_text(ewb: EwayBill) -> str:
    """What the e-way bill's QR holds, as the portal prints it: number / GSTIN / generated."""
    generated = _local(ewb.ewb_date)
    return f"{ewb.ewb_no}/{ewb.from_gstin}/{generated:%d/%m/%Y %I:%M:%S %p}" if generated else ewb.ewb_no


def render(ewb: EwayBill, lines=None, irn: str = "") -> bytes:
    lines = list(ewb.lines.all()) if lines is None else lines
    ewb, lines, portal_rows, source = from_portal(ewb, lines)
    buffer = BytesIO()
    doc = SimpleDocTemplate(buffer, pagesize=A4, leftMargin=12 * mm, rightMargin=12 * mm, topMargin=10 * mm, bottomMargin=10 * mm,
                            title=f"E-way bill {ewb.ewb_no}")
    width = A4[0] - 24 * mm
    states = {s.pk: s.name for s in State.objects.filter(pk__in=[ewb.from_state_id, ewb.to_state_id, ewb.ship_to_state_id])}
    generated = _local(ewb.ewb_date)
    valid = _local(ewb.valid_until)
    story = []

    if settings.EINVOICE_PROVIDER == "mock":
        story += [_p("PRACTICE MODE: made without the government portal. This is not a valid e-way bill.", WARN), Spacer(1, 2 * mm)]
    if ewb.status == EwayBill.Status.CANCELLED:
        story += [_p("CANCELLED: this e-way bill is no longer valid.", WARN), Spacer(1, 2 * mm)]

    # Head: title and the number's QR (number / GSTIN / generated, as the portal prints it) and barcode.
    qr_data = qr_text(ewb)
    barcode = code128.Code128(ewb.ewb_no or "-", barHeight=11 * mm, barWidth=0.42 * mm, humanReadable=True)
    head = Table([[Paragraph("e-Way Bill", TITLE), _qr(qr_data, 26 * mm)], ["", barcode]],
                 colWidths=[width - 62 * mm, 62 * mm])
    head.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("ALIGN", (1, 0), (1, -1), "CENTER"), ("SPAN", (0, 0), (0, 1))]))
    story += [head, Spacer(1, 3 * mm)]

    def section(title):
        t = Table([[Paragraph(title, SECTION)]], colWidths=[width])
        t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#334155")), ("TOPPADDING", (0, 0), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 2)]))
        return t

    def facts(rows, cols=2):
        """Label/value pairs, `cols` pairs to a row."""
        cells, row = [], []
        for label, value in rows:
            row += [_p(label), _p(f"<b>{value}</b>" if value else "-")]
            if len(row) == cols * 2:
                cells.append(row)
                row = []
        if row:
            cells.append(row + [""] * (cols * 2 - len(row)))
        widths = [width / cols * 0.38, width / cols * 0.62] * cols
        t = Table(cells, colWidths=widths)
        t.setStyle(BOX)
        return t

    supply = f"{ewb.get_supply_type_display()} - {ewb.get_sub_supply_type_display()}{f' ({ewb.sub_supply_desc})' if ewb.sub_supply_desc else ''}"
    story += [section("1. E-WAY BILL DETAILS"), facts([
        ("E-Way Bill No.", ewb.ewb_no), ("Generated Date", f"{generated:%d/%m/%Y %I:%M %p}" if generated else ""),
        ("Generated By", f"{ewb.from_gstin}"), ("Valid Upto", f"{valid:%d/%m/%Y %I:%M %p}" if valid else "Not valid for movement yet (Part B pending)"),
        ("Mode", ewb.get_trans_mode_display()), ("Approx Distance", f"{ewb.distance_km} km" if ewb.distance_km else "As per portal"),
        ("Type", supply), ("Document Details", f"{ewb.get_doc_type_display()} - {ewb.doc_no} - {ewb.doc_date:%d/%m/%Y}"),
        ("Transaction Type", ewb.get_transaction_type_display()), ("IRN", irn[:32] + ("…" if len(irn) > 32 else "") if irn else ""),
    ]), Spacer(1, 3 * mm)]

    def party(who):
        g = lambda k: getattr(ewb, f"{who}_{k}") or ""
        sid = getattr(ewb, f"{who}_state_id")
        return _p(f"<b>GSTIN:</b> {g('gstin')}<br/><b>{g('name')}</b><br/>{g('address')}<br/>{g('place')} {g('pincode')}<br/>{states.get(sid, '')}")

    addr = Table([[_p("<b>From</b>"), _p("<b>To</b>")], [party("from"), party("to")]], colWidths=[width / 2, width / 2])
    addr.setStyle(BOX)
    story += [section("2. ADDRESS DETAILS"), addr, Spacer(1, 3 * mm)]

    rows = [[_p("<b>HSN</b>"), _p("<b>Product name & description</b>"), _p("<b>Quantity</b>"), _p("<b>Taxable amount (Rs.)</b>"), _p("<b>Tax rate (C+S+I+Cess)</b>")]]
    for l in lines:
        rate = f"{_qty(l.cgst_rate)}+{_qty(l.sgst_rate)}+{_qty(l.igst_rate)}+{_qty(l.cess_rate)}"
        rows.append([_p(l.hsn_code), _p(f"{l.product_name}{f' - {l.product_desc}' if l.product_desc else ''}"),
                     _p(f"{_qty(l.qty)} {l.unit}"), _p(_money(l.taxable_value)), _p(rate)])
    goods = Table(rows, colWidths=[width * 0.12, width * 0.43, width * 0.15, width * 0.15, width * 0.15], repeatRows=1)
    goods.setStyle(TableStyle([*BOX.getCommands(), ("ALIGN", (2, 1), (3, -1), "RIGHT"), ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#f1f5f9"))]))
    totals = Table([[_p(k) for k in ["Taxable value", "CGST", "SGST", "IGST", "Cess", "Other", "Total invoice value"]],
                    [_p(f"<b>{_money(v)}</b>") for v in [ewb.total_value, ewb.cgst_value, ewb.sgst_value, ewb.igst_value,
                                                        ewb.cess_value, ewb.other_value, ewb.total_inv_value]]],
                   colWidths=[width / 7] * 7)
    totals.setStyle(BOX)
    story += [section("3. GOODS DETAILS"), goods, totals, Spacer(1, 3 * mm)]

    story += [section("4. TRANSPORTATION DETAILS"), facts([
        ("Transporter ID & Name", " - ".join(x for x in [ewb.transporter_id, ewb.transporter_name] if x)),
        ("Transporter Doc. No. & Date", f"{ewb.trans_doc_no}{f' - {ewb.trans_doc_date:%d/%m/%Y}' if ewb.trans_doc_date else ''}" if ewb.trans_doc_no else ""),
    ]), Spacer(1, 3 * mm)]

    mode_name = dict(EwayBill._meta.get_field("trans_mode").choices)
    if portal_rows:
        part_b = [[_p(mode_name.get(str(v.get("transMode")), str(v.get("transMode") or ""))),
                   _p(v.get("vehicleNo") or " - ".join(x for x in [v.get("transDocNo"), v.get("transDocDate")] if x) or "-"),
                   _p(v.get("fromPlace") or ""), _p(str(v.get("enteredDate") or "")), _p(v.get("userGSTINTransin") or "")]
                  for v in reversed(portal_rows)]  # newest first, as the portal prints them
    else:
        part_b = [[_p(ewb.get_trans_mode_display()),
                   _p(ewb.vehicle_no or (f"{ewb.trans_doc_no}{f' - {ewb.trans_doc_date:%d/%m/%Y}' if ewb.trans_doc_date else ''}" if ewb.trans_doc_no else "-")),
                   _p(ewb.from_place), _p(f"{generated:%d/%m/%Y %I:%M %p}" if generated else ""), _p(ewb.from_gstin)]]
    veh = Table([[_p(f"<b>{h}</b>") for h in ["Mode", "Vehicle / Trans Doc No. & Dt.", "From", "Entered Date", "Entered By"]], *part_b],
                colWidths=[width * 0.12, width * 0.28, width * 0.2, width * 0.2, width * 0.2])
    veh.setStyle(BOX)
    story += [section("5. VEHICLE DETAILS"), veh, Spacer(1, 4 * mm)]

    story.append(Paragraph(f"{source} The official copy can be printed or checked on ewaybillgst.gov.in with the e-way bill number.",
                           ParagraphStyle("foot", parent=SMALL, textColor=colors.grey)))
    doc.build(story)
    return buffer.getvalue()
