"""Books of account: trial balance, profit & loss, balance sheet, day book, bank reconciliation, Tally export."""

from collections import defaultdict
from decimal import Decimal
from xml.sax.saxutils import escape, quoteattr

from django.db.models import Sum

from .models import AccountGroup, AccountVoucher, LedgerAccount, Voucher, VoucherLine

ZERO = Decimal(0)
N = AccountGroup.Nature


def _movements(company, *, start=None, end=None, before=None):
    lines = VoucherLine.objects.filter(voucher__company=company, voucher__is_cancelled=False)
    if before is not None:
        lines = lines.filter(voucher__date__lt=before)
    if start is not None:
        lines = lines.filter(voucher__date__gte=start)
    if end is not None:
        lines = lines.filter(voucher__date__lte=end)
    return {r["account"]: (r["dr"] or ZERO, r["cr"] or ZERO) for r in lines.values("account").annotate(dr=Sum("debit"), cr=Sum("credit"))}


def trial_balance(company, start, end):
    """Opening, period debit/credit and closing per ledger (debit positive). Legacy S7036."""
    opening_moves = _movements(company, before=start)
    period = _movements(company, start=start, end=end)
    rows = []
    for acc in LedgerAccount.objects.filter(company=company).select_related("group").order_by("group__name", "name"):
        odr, ocr = opening_moves.get(acc.pk, (ZERO, ZERO))
        opening = acc.opening_balance + odr - ocr
        dr, cr = period.get(acc.pk, (ZERO, ZERO))
        closing = opening + dr - cr
        if not (opening or dr or cr):
            continue
        rows.append({"account": acc.pk, "code": acc.code, "name": acc.name, "group": acc.group.name, "nature": acc.group.nature,
                     "opening": str(opening), "debit": str(dr), "credit": str(cr), "closing": str(closing)})
    return rows


def profit_and_loss(company, start, end):
    """Income and expense ledgers for the period. Legacy S7016."""
    period = _movements(company, start=start, end=end)
    income, expense = defaultdict(list), defaultdict(list)
    for acc in LedgerAccount.objects.filter(company=company, group__nature__in=[N.INCOME, N.EXPENSE]).select_related("group"):
        dr, cr = period.get(acc.pk, (ZERO, ZERO))
        if not (dr or cr):
            continue
        if acc.group.nature == N.INCOME:
            income[acc.group.name].append({"code": acc.code, "name": acc.name, "amount": cr - dr, "account": acc.pk})
        else:
            expense[acc.group.name].append({"code": acc.code, "name": acc.name, "amount": dr - cr, "account": acc.pk})
    t_in = sum((r["amount"] for g in income.values() for r in g), ZERO)
    t_ex = sum((r["amount"] for g in expense.values() for r in g), ZERO)
    return {"income": _groups(income), "expense": _groups(expense), "total_income": str(t_in), "total_expense": str(t_ex),
            "net_profit": str(t_in - t_ex)}


def balance_sheet(company, as_on):
    """Assets against liabilities on a date, with profit to date. Legacy S7015. Closing stock is not in the books yet.

    A group with a balance-sheet schedule (AccountGroup.schedule, legacy AGROUP.SCH_CODE) is shown under that schedule
    line, added together with the other groups of the same line, and the lines come in schedule order; groups without
    one follow under their own name."""
    moves = _movements(company, end=as_on)
    assets, liabilities = defaultdict(list), defaultdict(list)
    order = {}
    profit = ZERO
    for acc in LedgerAccount.objects.filter(company=company).select_related("group"):
        dr, cr = moves.get(acc.pk, (ZERO, ZERO))
        bal = acc.opening_balance + dr - cr
        if not bal:
            continue
        group = acc.group
        nature = group.nature
        if nature in (N.INCOME, N.EXPENSE):
            profit -= bal  # income is a credit balance (negative)
            continue
        key = group.schedule or group.name
        if group.schedule:
            rank = group.schedule_order if group.schedule_order is not None else 998
            order[key] = min(order.get(key, (999, key)), (rank, key))
        else:
            order.setdefault(key, (999, key))
        row = {"code": acc.code, "name": acc.name, "account": acc.pk, "group_name": group.name}
        if bal > 0:
            assets[key].append({**row, "amount": bal})
        else:
            liabilities[key].append({**row, "amount": -bal})
    if profit > 0:
        liabilities["Profit & loss account"].append({"code": "", "name": "Profit to date", "amount": profit, "account": None})
    elif profit < 0:
        assets["Profit & loss account"].append({"code": "", "name": "Loss to date", "amount": -profit, "account": None})
    order["Profit & loss account"] = (1000, "")
    ta = sum((r["amount"] for g in assets.values() for r in g), ZERO)
    tl = sum((r["amount"] for g in liabilities.values() for r in g), ZERO)
    return {"assets": _groups(assets, order), "liabilities": _groups(liabilities, order), "total_assets": str(ta),
            "total_liabilities": str(tl), "difference": str(ta - tl)}


def _groups(groups, order=None):
    out = []
    for name in sorted(groups, key=(lambda n: order.get(n, (999, n))) if order else None):
        rows = sorted(groups[name], key=lambda r: r["name"])
        out.append({"group": name, "total": str(sum((r["amount"] for r in rows), ZERO)),
                    "ledgers": [{**r, "amount": str(r["amount"])} for r in rows]})
    return out


AS_PER_DETAILS = "As per details"


def particulars(lines):
    """Legacy VDATA.PARTICULAR: for each of `lines` (voucher lines), the ledger on the other side of its voucher, i.e.
    the largest line of the opposite side (a customer's sales bill line shows 'SALE GST', the sales line shows the
    customer). 'As per details' when the voucher has no line on the other side. Returns {line id: name}."""
    lines = list(lines)
    by_voucher = {}
    for other in (VoucherLine.objects.filter(voucher_id__in={l.voucher_id for l in lines}).order_by("id")
                  .values("id", "voucher_id", "debit", "credit", "account__name")):
        by_voucher.setdefault(other["voucher_id"], []).append(other)
    out = {}
    for line in lines:
        side = "credit" if line.debit > 0 else "debit"
        best = None
        for other in by_voucher.get(line.voucher_id, []):
            if other["id"] != line.pk and other[side] > 0 and (best is None or other[side] > best[side]):
                best = other
        out[line.pk] = best["account__name"] if best else AS_PER_DETAILS
    return out


def day_book(company, start, end, voucher_type=None):
    qs = (Voucher.objects.filter(company=company, date__gte=start, date__lte=end)
          .prefetch_related("lines__account").order_by("date", "id"))
    if voucher_type:
        qs = qs.filter(voucher_type=voucher_type)
    return [{
        "id": v.pk, "date": v.date.isoformat(), "voucher_type": v.voucher_type, "voucher_type_display": v.get_voucher_type_display(),
        "number": v.number, "narration": v.narration, "is_cancelled": v.is_cancelled,
        "source_model": v.source_model, "source_id": v.source_id,
        "amount": str(sum((l.debit for l in v.lines.all()), ZERO)),
        "lines": [{"account": l.account.name, "code": l.account.code, "debit": str(l.debit), "credit": str(l.credit)} for l in v.lines.all()],
    } for v in qs]


def bank_reconciliation(book, as_on):
    """Balance as per our books, entries not yet cleared by the bank, and the balance the bank should show."""
    lines = VoucherLine.objects.filter(account=book, voucher__is_cancelled=False, voucher__date__lte=as_on)
    t = lines.aggregate(dr=Sum("debit"), cr=Sum("credit"))
    book_balance = book.opening_balance + (t["dr"] or ZERO) - (t["cr"] or ZERO)
    vouchers = {v.voucher_id: v for v in AccountVoucher.objects.filter(
        book=book, status=AccountVoucher.Status.POSTED, voucher__isnull=False)}
    rows, unc_dr, unc_cr = [], ZERO, ZERO
    for line in lines.select_related("voucher").order_by("voucher__date", "voucher_id"):
        av = vouchers.get(line.voucher_id)
        cleared = av.cleared_on if av else None
        pending = cleared is None or cleared > as_on
        if pending:
            unc_dr += line.debit
            unc_cr += line.credit
        rows.append({
            "account_voucher": av.pk if av else None, "date": line.voucher.date.isoformat(), "number": line.voucher.number,
            "voucher_type": line.voucher.get_voucher_type_display(), "narration": line.voucher.narration,
            "cheque_no": av.cheque_no if av else "", "cheque_date": av.cheque_date.isoformat() if av and av.cheque_date else None,
            "debit": str(line.debit), "credit": str(line.credit), "cleared_on": cleared.isoformat() if cleared else None,
            "pending": pending,
        })
    return {"book_balance": str(book_balance), "uncleared_deposits": str(unc_dr), "uncleared_payments": str(unc_cr),
            "bank_balance": str(book_balance - unc_dr + unc_cr), "rows": rows}


TALLY_TYPES = {"SAL": "Sales", "PUR": "Purchase", "CRN": "Credit Note", "DBN": "Debit Note", "RCT": "Receipt",
               "PMT": "Payment", "CTR": "Contra", "JRN": "Journal"}


def tally_xml(company, start, end):
    """Tally XML (Import Data → Vouchers) with ledger entries only, like the old "Post Voucher in Tally".

    Tally convention: debit amounts are negative with ISDEEMEDPOSITIVE = Yes.
    """
    vouchers = (Voucher.objects.filter(company=company, date__gte=start, date__lte=end, is_cancelled=False)
                .prefetch_related("lines__account__group").order_by("date", "id"))
    ledgers = {}
    parts = []
    for v in vouchers:
        entries = []
        party = None
        for l in v.lines.all():
            ledgers[l.account.pk] = l.account
            amount = l.credit - l.debit
            if party is None and l.account.group.name in ("Sundry Debtors", "Sundry Creditors"):
                party = l.account.name
            entries.append(
                "<ALLLEDGERENTRIES.LIST>"
                f"<LEDGERNAME>{escape(l.account.name)}</LEDGERNAME>"
                f"<ISDEEMEDPOSITIVE>{'Yes' if amount < 0 else 'No'}</ISDEEMEDPOSITIVE>"
                f"<AMOUNT>{amount:.2f}</AMOUNT>"
                "</ALLLEDGERENTRIES.LIST>")
        vtype = TALLY_TYPES.get(v.voucher_type, "Journal")
        parts.append(
            f'<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER REMOTEID={quoteattr(f"{company.code}-{v.pk}")} VCHTYPE="{vtype}" ACTION="Create">'
            f"<DATE>{v.date:%Y%m%d}</DATE><VOUCHERTYPENAME>{vtype}</VOUCHERTYPENAME>"
            f"<VOUCHERNUMBER>{escape(v.number)}</VOUCHERNUMBER><NARRATION>{escape(v.narration)}</NARRATION>"
            + (f"<PARTYLEDGERNAME>{escape(party)}</PARTYLEDGERNAME>" if party else "")
            + "".join(entries) + "</VOUCHER></TALLYMESSAGE>")
    masters = [
        f'<TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME={quoteattr(a.name)} ACTION="Create">'
        f"<NAME.LIST><NAME>{escape(a.name)}</NAME></NAME.LIST><PARENT>{escape(a.group.name)}</PARENT></LEDGER></TALLYMESSAGE>"
        for a in ledgers.values()
    ]
    body = "".join(masters + parts)
    return ('<?xml version="1.0" encoding="UTF-8"?><ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>'
            "<BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Masters</REPORTNAME>"
            f"<STATICVARIABLES><SVCURRENTCOMPANY>{escape(company.legal_name or company.name)}</SVCURRENTCOMPANY></STATICVARIABLES>"
            f"</REQUESTDESC><REQUESTDATA>{body}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>")


def tds_register(company, start, end, section=None):
    """TDS deducted on purchase bills (legacy TDS register): one row per bill, plus totals by section and month
    (what is paid by challan 281 each month and filed in the quarterly 26Q)."""
    from apps.purchase.models import BillStatus, PurchaseBill

    bills = (PurchaseBill.objects.filter(company=company, status=BillStatus.POSTED, tds_amount__gt=0,
                                         date__gte=start, date__lte=end)
             .select_related("party", "tds_section").order_by("date", "number"))
    if section:
        bills = bills.filter(tds_section_id=section) if section != "none" else bills.filter(tds_section__isnull=True)
    rows, summary = [], defaultdict(lambda: {"bills": 0, "base": ZERO, "tds": ZERO})
    for b in bills:
        code = b.tds_section.code if b.tds_section_id else ""
        deductee = b.party.deductee_type
        rows.append({
            "bill": b.pk, "number": b.number, "date": b.date, "bill_no": b.bill_no, "bill_date": b.bill_date,
            "party": b.party_id, "party_code": b.party.code, "party_name": b.party.name, "pan": b.party.pan,
            "deductee": "Company" if deductee == "C" else "Other", "section": code, "base": str(b.tds_basic),
            "rate": str(b.tds_rate), "tds": str(b.tds_amount), "bill_total": str(b.grand_total),
        })
        key = (code, b.date.strftime("%Y-%m"), deductee)
        s = summary[key]
        s["bills"] += 1
        s["base"] += b.tds_basic
        s["tds"] += b.tds_amount
    totals = [{"section": k[0], "month": k[1], "deductee": "Company" if k[2] == "C" else "Other", "bills": v["bills"],
               "base": str(v["base"]), "tds": str(v["tds"])} for k, v in sorted(summary.items())]
    return {"rows": rows, "summary": totals, "total": str(sum((b.tds_amount for b in bills), ZERO))}
