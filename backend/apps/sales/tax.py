"""GST arithmetic on plain values, shared by saving, previewing and tests.

Rules:
- Line taxable value = qty x rate less discount, rounded to paise.
- Same state (seller state == place of supply): CGST and SGST at half the rate each.
- Different state, SEZ or export with payment: IGST at the full rate.
- SEZ or export without payment (under LUT): zero tax.
- Freight is taxed at the highest GST rate among the lines (legacy behaviour).
- TCS, if any, is charged on taxable value plus tax.
- The invoice total is rounded to the nearest rupee when round-off is on.
- Tax amounts that fall exactly on half a paise: CMC rounds them to even on bills (and the app does the same on
  invoices and orders: 46,000+ of High Tech's CJ/AG lines match only that way), but half up on credit and debit
  notes. Callers pass the rule; qty x rate is always rounded half up.
"""

from dataclasses import dataclass, field
from decimal import ROUND_HALF_EVEN, ROUND_HALF_UP, Decimal

ZERO = Decimal("0")
INTRA, INTER, NIL = "INTRA", "INTER", "NIL"


# How a tax amount on exactly half a paise is rounded: bills and orders as CMC bills, notes as CMC notes.
BILL_TAX_ROUNDING = ROUND_HALF_EVEN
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


def _split_tax(base: Decimal, rate: Decimal, kind: str, rounding=ROUND_HALF_UP):
    if kind == NIL or not rate:
        return ZERO, ZERO, ZERO
    if kind == INTER:
        return ZERO, ZERO, q2(base * rate / 100, rounding)
    half = q2(base * rate / 200, rounding)
    return half, half, ZERO


def compute_line(line: LineIn, kind: str, tax_rounding=ROUND_HALF_UP) -> LineOut:
    gross = q2(Decimal(line.qty) * Decimal(line.rate))
    discount = q2(gross * Decimal(line.discount_pct or 0) / 100)
    taxable = gross - discount
    cgst, sgst, igst = _split_tax(taxable, Decimal(line.gst_rate), kind, tax_rounding)
    cess = ZERO if kind == NIL else q2(taxable * Decimal(line.cess_rate or 0) / 100, tax_rounding)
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
