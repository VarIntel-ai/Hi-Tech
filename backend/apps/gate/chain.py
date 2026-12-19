"""The process chain of a document: every document before and after it in the same flow, for the common
"process chain" card shown on document pages.

Job work:  customer order -> gate entry -> material receipt (job work) -> sale invoice (parts sent back)
Purchase:  purchase order -> gate entry -> material receipt (purchase)

The chain is built around the gate entries the document belongs to (an invoice may return parts of several).
Cancelled documents are left out.
"""
from django.db.models import Sum
from django.utils import timezone

from .models import GateEntry, JobWorkReceipt

KINDS = ("gate_entry", "jw_receipt", "purchase_receipt", "invoice", "nrgp")


def _entries(companies, kind, pk):
    from apps.purchase.models import MaterialReceipt
    from apps.sales.models import JobWorkReturn

    entries = GateEntry.objects.filter(company__in=companies)
    if kind == "gate_entry":
        return list(entries.filter(pk=pk))
    if kind == "jw_receipt":
        return list(entries.filter(receipts__pk=pk))
    if kind == "purchase_receipt":
        ids = MaterialReceipt.objects.filter(company__in=companies, pk=pk).values("gate_entry_id")
        return list(entries.filter(pk__in=ids))
    if kind == "invoice":
        ids = JobWorkReturn.objects.filter(invoice_id=pk, invoice__company__in=companies).values("receipt_line__receipt__gate_entry_id")
        return list(entries.filter(pk__in=ids).order_by("entry_at"))
    if kind == "nrgp":
        from .models import NrgpLine

        ids = NrgpLine.objects.filter(challan_id=pk, challan__company__in=companies).values("receipt_line__receipt__gate_entry_id")
        return list(entries.filter(pk__in=ids).order_by("entry_at"))
    raise ValueError(kind)


def _doc(kind, obj_id, number, sub, to, current_kind, current_id):
    return {"kind": kind, "id": obj_id, "number": number or "Draft", "sub": sub, "to": to,
            "current": kind == current_kind and obj_id == current_id}


def process_chain(companies, kind, pk):
    from apps.purchase.models import MaterialReceipt
    from apps.sales.models import JobWorkReturn

    entries = _entries(companies, kind, pk)
    if not entries:
        return {"flow": None, "steps": []}
    ids = [e.pk for e in entries]
    purchase = all(e.entry_type == GateEntry.EntryType.PURCHASE for e in entries)
    if not purchase and not all(e.entry_type == GateEntry.EntryType.JOB_WORK for e in entries):
        return {"flow": None, "steps": []}  # returnable, sale return, NRGP, ...: no order-to-invoice flow to show
    d = lambda k, i, n, s, t: _doc(k, i, n, s, t, kind, pk)  # noqa: E731

    if purchase:
        from apps.purchase.models import PurchaseOrder

        from django.db.models import Q

        # The PO a gate line names, and the PO the receipt lines were booked against (they can differ, or the gate
        # line may name none).
        orders = (PurchaseOrder.objects.filter(Q(lines__gate_lines__gate_entry_id__in=ids)
                                               | Q(lines__receipt_lines__receipt__gate_entry_id__in=ids, lines__receipt_lines__receipt__status__in=["D", "A"]))
                  .distinct().order_by("date", "pk"))
        order_docs = [d("purchase_order", o.pk, o.number, f"{o.date:%d-%m-%Y}", f"/purchase/orders/{o.pk}") for o in orders]
    else:
        from apps.sales.models import CustomerOrder

        orders = (CustomerOrder.objects.filter(lines__gate_lines__gate_entry_id__in=ids).distinct().order_by("date", "pk"))
        order_docs = [d("customer_order", o.pk, o.customer_po_no or o.number,
                        f"{o.number} · {o.date:%d-%m-%Y}" if o.customer_po_no else f"{o.date:%d-%m-%Y}", f"/sales/orders/{o.pk}")
                      for o in orders]

    gate_docs = [d("gate_entry", e.pk, e.number, f"Challan {e.challan_no or '—'} · {timezone.localtime(e.entry_at):%d-%m-%Y}", f"/gate/entries/{e.pk}")
                 for e in entries]
    steps = [
        {"label": "Purchase order" if purchase else "Customer order", "docs": order_docs,
         "empty": "Not against an order"},
        {"label": "Gate entry (party challan)", "docs": gate_docs, "empty": ""},
    ]
    if purchase:
        receipts = (MaterialReceipt.objects.filter(gate_entry_id__in=ids).exclude(status="X").order_by("date", "pk"))
        steps.append({"label": "Material receipt (purchase)", "empty": "Not received yet",
                      "docs": [d("purchase_receipt", m.pk, m.number, f"{m.date:%d-%m-%Y}", f"/purchase/receipts/{m.pk}") for m in receipts]})
        return {"flow": "purchase", "steps": steps}

    receipts = list(JobWorkReceipt.objects.filter(gate_entry_id__in=ids).exclude(status=JobWorkReceipt.Status.CANCELLED)
                    .select_related("series").order_by("date", "pk"))
    steps.append({"label": "Material receipt (job work)", "empty": "Not received yet",
                  "docs": [d("jw_receipt", r.pk, r.number, f"{r.series.code} · {r.date:%d-%m-%Y}"
                             + ("" if r.status == JobWorkReceipt.Status.AUTHORISED else " · awaiting authorisation"),
                             f"/gate/receipts/{r.pk}") for r in receipts]})
    returns = (JobWorkReturn.objects.filter(receipt_line__receipt__in=receipts).exclude(invoice__status="X")
               .values("invoice_id", "invoice__number", "invoice__date").annotate(qty=Sum("qty"))
               .order_by("invoice__date", "invoice_id"))
    steps.append({"label": "Sale invoice (parts sent back)", "empty": "No invoice yet",
                  "docs": [d("invoice", x["invoice_id"], x["invoice__number"],
                             f"{x['invoice__date']:%d-%m-%Y} · {x['qty'].normalize():,f} pcs", f"/sales/invoices/{x['invoice_id']}")
                           for x in returns]})
    from .models import NrgpChallan, NrgpLine

    nrgps = (NrgpLine.objects.filter(receipt_line__receipt__in=receipts).exclude(challan__status=NrgpChallan.Status.CANCELLED)
             .values("challan_id", "challan__number", "challan__date", "challan__reason").annotate(qty=Sum("qty"))
             .order_by("challan__date", "challan_id"))
    if nrgps or kind == "nrgp":
        reasons = dict(NrgpChallan.Reason.choices)
        steps.append({"label": "NRGP (bins, rework back)", "empty": "None",
                      "docs": [d("nrgp", x["challan_id"], x["challan__number"],
                                 f"{x['challan__date']:%d-%m-%Y} · {reasons.get(x['challan__reason'], '')} · {x['qty'].normalize():,f}",
                                 f"/sales/nrgp/{x['challan_id']}") for x in nrgps]})
    return {"flow": "job_work", "steps": steps}
