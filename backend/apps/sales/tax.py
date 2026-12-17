"""GST arithmetic on plain values, shared by saving, previewing and tests.

Rules:
- Line taxable value = qty x rate less discount, rounded to paise.
- Same state (seller state == place of supply): CGST and SGST at half the rate each.
- Different state, SEZ or export with payment: IGST at the full rate.
- SEZ or export without payment (under LUT): zero tax.
- Freight is taxed at the highest GST rate among the lines (legacy behaviour).
- TCS, if any, is charged on taxable value plus tax.
- The invoice total is rounded to the nearest rupee when round-off is on.
- Tax on a bill line is worked out as CMC does: line value x tax % / 100 in floating point (a double), then
  rounded to paise half to even on value x 100. A value that should fall on half a paise is often a hair under or
  over it as a double, so it can round down where exact arithmetic rounds up (1,525.50 x 9% = 137.295 -> 137.29).
  This matches all 29,204 of High Tech's CJ and AG bills since Apr-2025 (every rate, CGST and IGST); exact
  half-to-even missed 125 of them by a paisa. Credit and debit notes round half up. Callers pass the rule; qty x
  rate is always rounded half up.
"""

import math
from dataclasses import dataclass, field
from decimal import ROUND_HALF_EVEN, ROUND_HALF_UP, Decimal

ZERO = Decimal("0")
INTRA, INTER, NIL = "INTRA", "INTER", "NIL"


# How a tax amount on exactly half a paise is rounded: bills and orders as CMC bills, notes as CMC notes.
CMC_DOUBLE = "CMC_DOUBLE"  # bills: floating point as CMC, see above
BILL_TAX_ROUNDING = CMC_DOUBLE
NOTE_TAX_ROUNDING = ROUND_HALF_UP


def q2(value, rounding=ROUND_HALF_UP) -> Decimal:
    return Decimal(value).quantize(Decimal("0.01"), rounding=rounding)


def supply_kind(seller_state: str, place_of_supply: str, invoice_type: str) -> str:
    if invoice_type in ("SEZWOP", "EXPWOP"):
        return NIL
    if invoice_type in ("SEZWP", "EXPWP"):
        return INTER
    return INTRA if seller_state == place_of_supply else INTER


@dataclass
class LineIn:
    qty: Decimal
    rate: Decimal
    gst_rate: Decimal
    discount_pct: Decimal = ZERO
    cess_rate: Decimal = ZERO


@dataclass
class LineOut:
    discount_amount: Decimal
    taxable_value: Decimal
    cgst_amount: Decimal
    sgst_amount: Decimal
    igst_amount: Decimal
    cess_amount: Decimal
    line_total: Decimal


@dataclass
class Totals:
    lines: list = field(default_factory=list)
    taxable_value: Decimal = ZERO
    cgst_amount: Decimal = ZERO
    sgst_amount: Decimal = ZERO
    igst_amount: Decimal = ZERO
    cess_amount: Decimal = ZERO
    freight_amount: Decimal = ZERO
    freight_tax: Decimal = ZERO
    freight_rate: Decimal = ZERO
    tcs_amount: Decimal = ZERO
    round_off: Decimal = ZERO
    grand_total: Decimal = ZERO


def _double_round(x: float) -> Decimal:
    """Round a double to paise half to even on x x 100, as CMC's Math.Round does."""
    y = x * 100.0
    f = math.floor(y)
    d = y - f
    r = f + 1 if d > 0.5 else f if d < 0.5 else (f if f % 2 == 0 else f + 1)
    return Decimal(r) / 100


def tax_on(base: Decimal, pct: Decimal, rounding=ROUND_HALF_UP) -> Decimal:
    """Tax at pct % of base, rounded to paise by the given rule."""
    if rounding == CMC_DOUBLE:
        return _double_round(float(base) * float(pct) / 100).quantize(Decimal("0.01"))
    return q2(Decimal(base) * Decimal(pct) / 100, rounding)


def _split_tax(base: Decimal, rate: Decimal, kind: str, rounding=ROUND_HALF_UP):
    if kind == NIL or not rate:
        return ZERO, ZERO, ZERO
    if kind == INTER:
        return ZERO, ZERO, tax_on(base, rate, rounding)
    half = tax_on(base, Decimal(rate) / 2, rounding)
    return half, half, ZERO


def compute_line(line: LineIn, kind: str, tax_rounding=ROUND_HALF_UP) -> LineOut:
    gross = q2(Decimal(line.qty) * Decimal(line.rate))
    discount = q2(gross * Decimal(line.discount_pct or 0) / 100)
    taxable = gross - discount
    cgst, sgst, igst = _split_tax(taxable, Decimal(line.gst_rate), kind, tax_rounding)
    cess = ZERO if kind == NIL else tax_on(taxable, Decimal(line.cess_rate or 0), tax_rounding)
    return LineOut(discount, taxable, cgst, sgst, igst, cess, taxable + cgst + sgst + igst + cess)


def compute_document(lines, kind, *, freight=ZERO, tcs_rate=ZERO, round_off=True, tax_rounding=ROUND_HALF_UP) -> Totals:
    t = Totals()
    for line in lines:
        out = compute_line(line, kind, tax_rounding)
        t.lines.append(out)
        t.taxable_value += out.taxable_value
        t.cgst_amount += out.cgst_amount
        t.sgst_amount += out.sgst_amount
        t.igst_amount += out.igst_amount
        t.cess_amount += out.cess_amount

    freight = q2(freight or 0)
    if freight:
        t.freight_amount = freight
        t.freight_rate = max((Decimal(l.gst_rate) for l in lines), default=ZERO)
        cgst, sgst, igst = _split_tax(freight, t.freight_rate, kind, tax_rounding)
        t.freight_tax = cgst + sgst + igst
        t.taxable_value += freight
        t.cgst_amount += cgst
        t.sgst_amount += sgst
        t.igst_amount += igst

    tax = t.cgst_amount + t.sgst_amount + t.igst_amount + t.cess_amount
    t.tcs_amount = q2((t.taxable_value + tax) * Decimal(tcs_rate or 0) / 100)
    before_round = t.taxable_value + tax + t.tcs_amount
    if round_off:
        t.grand_total = before_round.quantize(Decimal("1"), rounding=ROUND_HALF_UP)
        t.round_off = t.grand_total - before_round
    else:
        t.grand_total = before_round
    return t
