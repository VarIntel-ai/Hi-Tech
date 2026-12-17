"""Boxes on a bill line, as CMC works them out (BILLDATA.T_CASE, AVG_QTY, P_SIZE1, P_SIZE2).

CMC writes the box breakdown as "<pieces per box> X <full boxes>", then the odd box as "<rest> X 1":
1261 pieces at 300 a box -> "300 X 4" and "61 X 1", 5 boxes.
"""

import math
from decimal import Decimal

ZERO = Decimal(0)


def _num(value):
    """1261.000 -> '1261', 12.500 -> '12.5'."""
    text = f"{Decimal(value).normalize():f}"
    return text


def boxes_for(qty, pack_qty):
    """Boxes needed for qty at pack_qty a box; 0 when pieces per box is not set."""
    qty, pack_qty = Decimal(qty or 0), Decimal(pack_qty or 0)
    if pack_qty <= 0 or qty <= 0:
        return 0
    return int(math.ceil(qty / pack_qty))


def breakdown_parts(qty, pack_qty):
    """CMC's P_SIZE1 and P_SIZE2: full boxes, then the odd box. [] when pieces per box is not set."""
    qty, pack_qty = Decimal(qty or 0), Decimal(pack_qty or 0)
    if pack_qty <= 0 or qty <= 0:
        return []
    full = int(qty // pack_qty)
    rest = qty - pack_qty * full
    parts = []
    if full:
        parts.append(f"{_num(pack_qty)} X {full}")
    if rest:
        parts.append(f"{_num(rest)} X 1")
    return parts


def breakdown_text(qty, pack_qty):
    return " + ".join(breakdown_parts(qty, pack_qty))


def default_pack_qty(line):
    """Pieces per box for a bill line: the order line's, else the item's standard pack (legacy AVG_QTY)."""
    ol = getattr(line, "order_line", None)
    if ol is not None and ol.pack_qty:
        return ol.pack_qty
    return line.item.pack_qty or ZERO


def fill_boxes(line):
    """Fill a line's pieces per box and boxes when neither was given (a line typed in or made by Autopack)."""
    if not line.pack_qty and not line.packets:
        line.pack_qty = default_pack_qty(line)
        line.packets = boxes_for(line.qty, line.pack_qty)
    elif line.pack_qty and not line.packets:
        line.packets = boxes_for(line.qty, line.pack_qty)
