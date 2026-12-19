"""PDI sheet: the pre-despatch inspection report of one inspected lot, laid out like the plant's paper form (QA-F-005)."""

from io import BytesIO

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import SimpleDocTemplate, Spacer, Table, TableStyle

from apps.masters.models import PartyItem
from apps.sales.pdf import SMALL, SMALL_B, _p, _qty

PAGE = landscape(A4)
WIDTH = PAGE[0] - 16 * mm
CENTER = ParagraphStyle("pdi_c", parent=SMALL, alignment=1)
CENTER_B = ParagraphStyle("pdi_cb", parent=SMALL_B, alignment=1)
NAME = ParagraphStyle("pdi_name", parent=SMALL_B, alignment=1, fontSize=15, leading=18)
TITLE = ParagraphStyle("pdi_title", parent=SMALL_B, alignment=1, fontSize=11, leading=14)
LINE = ("GRID", (0, 0), (-1, -1), 0.5, colors.black)
GREY = colors.HexColor("#eeeeee")


def _num(v):
    return f"{v.normalize():f}" if v is not None else ""


def _spec(p):
    """'Plating thickness Min: 8 micron' style text from the check sheet line."""
    if p.lsl is not None and p.usl is not None:
        limits = f"{_num(p.lsl)} to {_num(p.usl)}"
    elif p.lsl is not None:
        limits = f"Min: {_num(p.lsl)}"
    elif p.usl is not None:
        limits = f"Max: {_num(p.usl)}"
    else:
        limits = ""
    head = f"<b>{p.parameter}</b>" + (f" {limits}" if limits else "")
    more = " · ".join(x for x in (p.specification, p.method, p.instrument) if x)
    return head + (f"<br/>{more}" if more else "")


def render_pdi(insp) -> bytes:
    line = insp.production_line
    item, wo = line.item, line.wo_line.work_order
    company, party = insp.company, wo.party
    qs = getattr(company, "quality_settings", None)
    readings = list(insp.readings.select_related("parameter").order_by("parameter__line_no"))
    params = [r.parameter for r in readings]
    cols = min(max([5, *(p.sample_size for p in params), *(len(r.values) for r in readings)]), 10)

    entry = PartyItem.current(party, item, insp.date) if party else None
    part_no = (entry.customer_item_code if entry and entry.customer_item_code else "") or item.code
    part_no += f"<br/>({item.code})" if part_no != item.code else ""
    passed = insp.accepted_qty + (insp.dev_ok_qty or 0)
    sample = max([p.sample_size for p in params] or [0])

    # Column widths: S.No, part no, part name, despatched, sample, specification, n observations, remarks.
    fixed = [0.04, 0.10, 0.14, 0.09, 0.06, 0.22, 0.10]
    obs_w = (1 - sum(fixed)) / cols
    widths = [w * WIDTH for w in fixed[:6]] + [obs_w * WIDTH] * cols + [fixed[6] * WIDTH]
    last = len(widths) - 1
    first_obs = 6

    tagline = (company.invoice_tagline or "").strip()
    title = "PRE DISPATCH INSPECTION REPORT" + (" (CANCELLED)" if insp.is_cancelled else "")
    head_left = [_p(company.legal_name or company.name, NAME)] + ([_p(tagline, ParagraphStyle("pdi_tag", parent=CENTER_B, fontSize=9, leading=11))] if tagline else [])
    doc_ref = _p(qs.pdi_doc_ref if qs and qs.pdi_doc_ref else "", SMALL)
    info = Table([
        [_p("<b>CUSTOMER NAME:-</b>"), _p(party.name if party else ""), _p("<b>DATE:-</b>"), _p(insp.date.strftime("%d/%m/%Y"))],
        [_p("<b>CHALLAN / INVOICE No.</b>"), _p(insp.challan_no), _p("<b>PLATING TYPE:-</b>"), _p(insp.plating_type)],
        [_p("<b>LOT / PRODUCTION</b>"), _p(" · ".join(x for x in (wo.lot_no and f"Lot {wo.lot_no}", line.entry.number, wo.number) if x)),
         _p("<b>COLOUR:-</b>"), _p(insp.colour)],
    ], colWidths=[w * (WIDTH - 12) for w in (0.16, 0.44, 0.14, 0.26)])
    info.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("BOTTOMPADDING", (0, 0), (-1, -1), 2), ("TOPPADDING", (0, 0), (-1, -1), 2)]))

    rows = [
        [head_left] + [""] * (last - 1) + [doc_ref],
        [info] + [""] * last,
        [_p(title, TITLE)] + [""] * (last - 1) + [_p("<b>REMARKS</b>", CENTER)],
        [_p(t, CENTER_B) for t in ("S. NO.", "PART NO", "PART NAME", "DISPATCHED<br/>QTY", "SAMPLE<br/>QTY", "SPECIFICATION", "OBSERVATION")]
        + [""] * (cols - 1) + [""],
        [""] * first_obs + [_p(str(k + 1), CENTER_B) for k in range(cols)] + [""],
    ]
    style = [
        LINE, ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("SPAN", (0, 0), (last - 1, 0)), ("SPAN", (0, 1), (last, 1)), ("SPAN", (0, 2), (last - 1, 2)),
        ("SPAN", (first_obs, 3), (first_obs + cols - 1, 3)), ("SPAN", (last, 2), (last, 4)),
        ("BACKGROUND", (0, 2), (-1, 4), GREY),
    ]
    for c in range(first_obs):
        style.append(("SPAN", (c, 3), (c, 4)))

    start = len(rows)
    for r in readings:
        p = r.parameter
        verdict = "OK" if r.is_ok else "<b>NOT OK</b>"
        if r.values:
            obs = [_p(str(v), CENTER) for v in r.values[:cols]] + [""] * (cols - len(r.values[:cols]))
        else:
            obs = [_p(r.observation or ("OK" if r.is_ok else "NOT OK"), CENTER)] + [""] * (cols - 1)
            style.append(("SPAN", (first_obs, len(rows)), (first_obs + cols - 1, len(rows))))
        rows.append(["", "", "", "", "", _p(_spec(p))] + obs + [_p(verdict, CENTER)])
        if r.values and not r.is_ok:
            style.append(("TEXTCOLOR", (first_obs, len(rows) - 1), (first_obs + cols - 1, len(rows) - 1), colors.red))
    if not readings:
        rows.append(["", "", "", "", "", _p("No check sheet readings were recorded.")] + [""] * cols + [""])
        style.append(("SPAN", (first_obs, len(rows) - 1), (first_obs + cols - 1, len(rows) - 1)))
    end = len(rows) - 1
    part = [_p("1", CENTER), _p(part_no, CENTER), _p(item.name, CENTER), _p(_qty(passed), CENTER), _p(str(sample or ""), CENTER)]
    for c, cell in enumerate(part):
        rows[start][c] = cell
        style.append(("SPAN", (c, start), (c, end)))

    summary = (f"Lot {_qty(line.ok_qty)} {item.uom.code}: accepted <b>{_qty(insp.accepted_qty)}</b>"
               + (f", rejected {_qty(insp.rejected_qty)}" + (f" ({insp.reject_reason.name})" if insp.reject_reason_id else "") if insp.rejected_qty else "")
               + (f", on hold {_qty(insp.hold_qty)}" if insp.hold_qty else "")
               + (f"; hold decided: OK {_qty(insp.dev_ok_qty)}, rejected {_qty(insp.dev_reject_qty)}, rework {_qty(insp.dev_rework_qty)}" if insp.decision_at else "")
               + (f".  Report no. {insp.form_no}" if insp.form_no else "")
               + (f".  Remarks: {insp.remarks}" if insp.remarks else ""))
    rows.append([_p(summary)] + [""] * last)
    style.append(("SPAN", (0, len(rows) - 1), (last, len(rows) - 1)))

    table = Table(rows, colWidths=widths, repeatRows=5)
    table.setStyle(TableStyle(style))
    inspector = (insp.inspected_by.get_full_name() or insp.inspected_by.username) if insp.inspected_by_id else ""
    signs = Table([[_p(f"<b>INSPECTED BY:</b> {inspector}"), _p("<b>CHECKED BY</b>"), _p("<b>APPROVED BY</b>")]], colWidths=[WIDTH / 3] * 3)
    signs.setStyle(TableStyle([("TOPPADDING", (0, 0), (-1, -1), 14)]))

    buffer = BytesIO()
    SimpleDocTemplate(buffer, pagesize=PAGE, leftMargin=8 * mm, rightMargin=8 * mm, topMargin=8 * mm, bottomMargin=8 * mm,
                      title=f"PDI {item.code} {insp.date:%d-%m-%Y}").build([table, Spacer(1, 6 * mm), signs])
    return buffer.getvalue()
