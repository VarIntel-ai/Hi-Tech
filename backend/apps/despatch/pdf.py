"""Packing list print (one page per list, legacy S5016 print)."""

from decimal import Decimal
from io import BytesIO

from django.utils import timezone
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, Spacer, Table, TableStyle

from apps.purchase.pdf import CENTER_B, HEADER_BG, RIGHT, RIGHT_B, WIDTH, _company_block, _d, _doc, _party_block
from apps.sales.pdf import GRID, HEAD, SMALL_B, TITLE, _p, _qty, safe_markup
from apps.masters.models import PartyItem

from .models import PackingList


def render_packing(packing) -> bytes:
    buffer = BytesIO()
    company, party = packing.company, packing.party
    title = "PACKING LIST" + (" (CANCELLED)" if packing.status == PackingList.Status.CANCELLED else "")
    story = [
        Paragraph(safe_markup(company.legal_name or company.name), ParagraphStyle("n", parent=HEAD, alignment=1, fontSize=14, leading=17)),
        _p(_company_block(company), CENTER_B),
        Spacer(1, 2 * mm),
        Paragraph(safe_markup(title), TITLE),
        Spacer(1, 2 * mm),
    ]
    consignee = packing.ship_to
    cons = (f"<b>{consignee.name}</b><br/>{consignee.address1} {consignee.address2}<br/>{consignee.city}"
            if consignee else "Same as customer")
    head = Table([
        [_p("<b>Customer</b>"), _p("<b>Consignee</b>"), _p("<b>Packing list</b>")],
        [_p(_party_block(party)), _p(cons), _p(
            f"No. <b>{packing.number}</b><br/>Date {_d(packing.date)}<br/>From {packing.location.code}"
            + (f" / rack {packing.rack}" if packing.rack else "")
            + f"<br/>Packing: {packing.get_pack_type_display()}"
            + (f"<br/>Despatch {timezone.localtime(packing.removal_at):%d/%m/%Y %H:%M}" if packing.removal_at else "")
            + (f"<br/>Vehicle {packing.vehicle_no}" if packing.vehicle_no else "")
            + (f"<br/>Transporter {packing.transporter_name}" if packing.transporter_name else ""))],
    ], colWidths=[WIDTH * 0.38, WIDTH * 0.32, WIDTH * 0.30])
    head.setStyle(TableStyle([*GRID.getCommands(), HEADER_BG]))
    story += [head, Spacer(1, 3 * mm)]

    cols = ["S.No", "Item code", "Description", "Cust. part no.", "Order / DI", "Qty", "UOM", "Per pkt", "Pkts", "Net wt (kg)"]
    rows = [[_p(c, SMALL_B) for c in cols]]
    tq, tp, tw = Decimal(0), 0, Decimal(0)
    for line in packing.lines.select_related("item__uom", "order_line__order", "di_line"):
        entry = PartyItem.current(party, line.item, packing.date)
        ref = line.order_line.order.number + (f"<br/>DI {line.di_line.di_no}" if line.di_line_id else "")
        name = line.item.name + (" <i>(expired)</i>" if line.expired_at else "")
        rows.append([_p(line.line_no), _p(line.item.code), _p(name), _p(entry.customer_item_code if entry else ""), _p(ref),
                     _p(_qty(line.qty), RIGHT), _p(line.item.uom.code), _p(_qty(line.pack_qty) if line.pack_qty else "", RIGHT),
                     _p(line.packets, RIGHT), _p(_qty(line.net_weight_kg), RIGHT)])
        tq += line.qty
        tp += line.packets
        tw += line.net_weight_kg
    rows.append([_p(""), _p(""), _p("Total", SMALL_B), _p(""), _p(""), _p(_qty(tq), RIGHT_B), _p(""), _p(""),
                 _p(tp, RIGHT_B), _p(_qty(tw), RIGHT_B)])
    t = Table(rows, colWidths=[w * WIDTH for w in (0.05, 0.12, 0.23, 0.11, 0.12, 0.08, 0.06, 0.07, 0.06, 0.10)], repeatRows=1)
    t.setStyle(TableStyle([*GRID.getCommands(), HEADER_BG]))
    story += [t, Spacer(1, 3 * mm)]
    weights = Table([[_p(f"Net weight: <b>{_qty(packing.net_weight_kg)} kg</b>"),
                      _p(f"Packing weight: <b>{_qty(packing.tare_weight_kg)} kg</b>"),
                      _p(f"Gross weight: <b>{_qty(packing.gross_weight_kg)} kg</b>")]], colWidths=[WIDTH / 3] * 3)
    weights.setStyle(GRID)
    story += [weights]
    if packing.remarks:
        story += [Spacer(1, 2 * mm), _p(f"Remarks: {packing.remarks}")]
    story += [Spacer(1, 14 * mm), Table([[_p("Packed by"), _p("Checked by"), _p(f"For {company.legal_name or company.name}", RIGHT)]],
                                         colWidths=[WIDTH / 3] * 3)]
    _doc(buffer, f"Packing list {packing.number}").build(story)
    return buffer.getvalue()
