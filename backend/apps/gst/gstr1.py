"""GSTR-1 data for a return period, in the GST portal's JSON layout.

Covers B2B, B2CL, B2CS, exports, credit/debit notes to registered parties
(CDNR) and the HSN summary. Replaces the legacy Excel-template export
(ppGetGSTR1_B2B, _B2CL, _B2CS, _CDNR, _EXP, _HSN).
"""

from collections import defaultdict
from decimal import Decimal

from apps.sales.models import DocStatus, InvoiceType, SalesInvoice, SalesNote

B2CL_LIMIT = Decimal("100000")  # inter-state B2C invoices above Rs 1 lakh are reported invoice-wise
INV_TYP = {
    InvoiceType.B2B: "R",
    InvoiceType.SEZ_WITH_PAY: "SEWP",
    InvoiceType.SEZ_WITHOUT_PAY: "SEWOP",
    InvoiceType.DEEMED_EXPORT: "DE",
}


def _f(value):
    return float(Decimal(value).quantize(Decimal("0.01")))


def _rate_items(doc):
    """Group a document's lines by GST rate (freight is folded into the highest rate)."""
    by_rate = defaultdict(lambda: defaultdict(Decimal))
    for line in doc.lines.all():
        bucket = by_rate[line.gst_rate]
        bucket["txval"] += line.taxable_value
        bucket["iamt"] += line.igst_amount
        bucket["camt"] += line.cgst_amount
        bucket["samt"] += line.sgst_amount
        bucket["csamt"] += line.cess_amount
    freight = getattr(doc, "freight_amount", Decimal(0))
    if freight and by_rate:
        top = max(by_rate)
        by_rate[top]["txval"] += freight
        if doc.igst_amount:
            by_rate[top]["iamt"] += doc.freight_tax
        else:
            by_rate[top]["camt"] += doc.freight_tax / 2
            by_rate[top]["samt"] += doc.freight_tax / 2
    return [
        {"num": n, "itm_det": {"rt": _f(rate), **{k: _f(v) for k, v in vals.items()}}}
        for n, (rate, vals) in enumerate(sorted(by_rate.items()), start=1)
    ]


def build(company, year, month, gstin=None):
    """GSTR-1 for one GSTIN: the company's own, or a plant registered separately (each files its own return)."""
    from apps.core.models import State
    from apps.core.seller import gstins_of

    gstin = gstin or company.gstin
    if gstin not in gstins_of(company):
        raise ValueError(f"{gstin} is not a GSTIN of this company.")
    period = f"{month:02d}{year}"
    invoices = SalesInvoice.objects.filter(
        company=company, seller_gstin=gstin, status=DocStatus.POSTED, date__year=year, date__month=month
    ).prefetch_related("lines").select_related("place_of_supply").order_by("date", "number")
    notes = SalesNote.objects.filter(
        company=company, seller_gstin=gstin, status=DocStatus.POSTED, date__year=year, date__month=month
    ).prefetch_related("lines").select_related("place_of_supply").order_by("date", "number")
    seller_state = State.objects.filter(code=gstin[:2]).values_list("code", flat=True).first() or company.state.code

    b2b, b2cl, exp = defaultdict(list), defaultdict(list), defaultdict(list)
    b2cs = defaultdict(lambda: defaultdict(Decimal))
    for inv in invoices:
        pos = inv.place_of_supply.code
        entry = {
            "inum": inv.number, "idt": inv.date.strftime("%d-%m-%Y"), "val": _f(inv.grand_total), "pos": pos,
        }
        if inv.invoice_type in INV_TYP:
            entry.update({"rchrg": "Y" if inv.reverse_charge else "N", "inv_typ": INV_TYP[inv.invoice_type], "itms": _rate_items(inv)})
            b2b[inv.bill_gstin].append(entry)
        elif inv.invoice_type in (InvoiceType.EXPORT_WITH_PAY, InvoiceType.EXPORT_WITHOUT_PAY):
            entry.pop("pos")
            entry["itms"] = [
                {"txval": i["itm_det"]["txval"], "rt": i["itm_det"]["rt"], "iamt": i["itm_det"]["iamt"], "csamt": i["itm_det"]["csamt"]}
                for i in _rate_items(inv)
            ]
            exp["WPAY" if inv.invoice_type == InvoiceType.EXPORT_WITH_PAY else "WOPAY"].append(entry)
        elif pos != seller_state and inv.grand_total > B2CL_LIMIT:
            entry["itms"] = _rate_items(inv)
            b2cl[pos].append(entry)
        else:
            for item in _rate_items(inv):
                d = item["itm_det"]
                key = ("INTER" if pos != seller_state else "INTRA", pos, d["rt"])
                for k in ("txval", "iamt", "camt", "samt", "csamt"):
                    b2cs[key][k] += Decimal(str(d[k]))

    cdnr = defaultdict(list)
    for note in notes:
        if not note.bill_gstin:
            continue  # unregistered notes go to CDNUR, not covered yet
        cdnr[note.bill_gstin].append({
            "ntty": "C" if note.note_type == "CN" else "D", "nt_num": note.number,
            "nt_dt": note.date.strftime("%d-%m-%Y"), "val": _f(note.grand_total), "pos": note.place_of_supply.code,
            "rchrg": "Y" if note.reverse_charge else "N", "inv_typ": INV_TYP.get(note.invoice_type, "R"),
            "itms": _rate_items(note),
        })

    hsn = defaultdict(lambda: defaultdict(Decimal))
    for doc, sign in [(i, 1) for i in invoices] + [(n, -1 if n.note_type == "CN" else 1) for n in notes]:
        for line in doc.lines.all():
            row = hsn[(line.hsn_code, line.uqc, line.gst_rate)]
            row["qty"] += line.qty * sign if doc.__class__ is SalesInvoice or doc.reason == "REJ" else 0
            row["txval"] += line.taxable_value * sign
            row["iamt"] += line.igst_amount * sign
            row["camt"] += line.cgst_amount * sign
            row["samt"] += line.sgst_amount * sign
            row["csamt"] += line.cess_amount * sign

    return {
        "gstin": gstin,
        "fp": period,
        "b2b": [{"ctin": ctin, "inv": invs} for ctin, invs in sorted(b2b.items())],
        "b2cl": [{"pos": pos, "inv": invs} for pos, invs in sorted(b2cl.items())],
        "b2cs": [
            {"sply_ty": sply, "pos": pos, "typ": "OE", "rt": rt, **{k: _f(v) for k, v in vals.items()}}
            for (sply, pos, rt), vals in sorted(b2cs.items())
        ],
        "exp": [{"exp_typ": typ, "inv": invs} for typ, invs in sorted(exp.items())],
        "cdnr": [{"ctin": ctin, "nt": nts} for ctin, nts in sorted(cdnr.items())],
        "hsn": {"data": [
            {"num": n, "hsn_sc": code, "uqc": uqc or "NA", "rt": _f(rt), "qty": float(vals["qty"]),
             **{k: _f(v) for k, v in vals.items() if k != "qty"}}
            for n, ((code, uqc, rt), vals) in enumerate(sorted(hsn.items()), start=1)
        ]},
        "summary": {
            "invoices": invoices.count(),
            "notes": notes.count(),
            "taxable_value": _f(sum((i.taxable_value for i in invoices), Decimal(0))),
            "tax": _f(sum((i.tax_amount for i in invoices), Decimal(0))),
        },
    }
