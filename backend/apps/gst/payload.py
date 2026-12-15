"""Build the e-invoice request in the government (NIC) schema, version 1.1."""

from decimal import Decimal

from apps.core.seller import seller_of
from apps.sales.models import InvoiceType, SalesInvoice

FREIGHT_SAC = "996511"  # road transport of goods


def _num(value, places=2):
    return float(Decimal(value).quantize(Decimal(1).scaleb(-places)))


def _pin(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return 999999


def _doc_type(doc):
    if isinstance(doc, SalesInvoice):
        return "INV"
    return "CRN" if doc.note_type == "CN" else "DBN"


def build(doc):
    company = doc.company
    is_export = doc.invoice_type in (InvoiceType.EXPORT_WITH_PAY, InvoiceType.EXPORT_WITHOUT_PAY)
    party = doc.party
    buyer = {
        "Gstin": "URP" if is_export else doc.bill_gstin,
        "LglNm": doc.bill_name,
        "Pos": "96" if is_export else doc.place_of_supply.code,
        "Addr1": party.address1[:100],
        "Loc": party.city[:50],
        "Pin": 999999 if is_export else _pin(party.pincode),
        "Stcd": "96" if is_export else party.state.code,
    }
    if party.address2:
        buyer["Addr2"] = party.address2[:100]
    if party.phone:
        buyer["Ph"] = "".join(ch for ch in party.phone if ch.isdigit())[:12]
    if party.email:
        buyer["Em"] = party.email

    # The plant's own GSTIN and address when it is registered separately, else the company's.
    s = seller_of(doc)
    seller = {
        "Gstin": doc.seller_gstin or s.gstin,
        "LglNm": s.legal_name,
        "TrdNm": s.trade_name,
        "Addr1": s.address1[:100],
        "Loc": s.city[:50],
        "Pin": _pin(s.pincode),
        "Stcd": s.state.code,
    }
    if s.address2:
        seller["Addr2"] = s.address2[:100]

    items = []
    for line in doc.lines.select_related("item__hsn"):
        gross = line.taxable_value + line.discount_amount
        items.append(
            {
                "SlNo": str(len(items) + 1),
                "PrdDesc": line.description[:300],
                "IsServc": "Y" if line.item.hsn.is_service else "N",
                "HsnCd": line.hsn_code,
                "Qty": _num(line.qty, 3),
                "Unit": line.uqc or "NOS",
                "UnitPrice": _num(line.rate, 3),
                "TotAmt": _num(gross),
                "Discount": _num(line.discount_amount),
                "AssAmt": _num(line.taxable_value),
                "GstRt": _num(line.gst_rate),
                "IgstAmt": _num(line.igst_amount),
                "CgstAmt": _num(line.cgst_amount),
                "SgstAmt": _num(line.sgst_amount),
                "CesRt": _num(line.cess_rate),
                "CesAmt": _num(line.cess_amount),
                "TotItemVal": _num(line.line_total),
            }
        )

    freight = getattr(doc, "freight_amount", Decimal(0))
    if freight:
        rate = max((l.gst_rate for l in doc.lines.all()), default=Decimal(0))
        tax = doc.freight_tax
        inter = doc.igst_amount > 0
        items.append(
            {
                "SlNo": str(len(items) + 1),
                "PrdDesc": "Freight & cartage",
                "IsServc": "Y",
                "HsnCd": FREIGHT_SAC,
                "UnitPrice": _num(freight, 3),
                "TotAmt": _num(freight),
                "AssAmt": _num(freight),
                "GstRt": _num(rate),
                "IgstAmt": _num(tax if inter else 0),
                "CgstAmt": _num(0 if inter else tax / 2),
                "SgstAmt": _num(0 if inter else tax / 2),
                "TotItemVal": _num(freight + tax),
            }
        )

    payload = {
        "Version": "1.1",
        "TranDtls": {
            "TaxSch": "GST",
            "SupTyp": "B2B" if doc.invoice_type == InvoiceType.B2B else doc.invoice_type,
            "RegRev": "Y" if doc.reverse_charge else "N",
            "IgstOnIntra": "N",
        },
        "DocDtls": {"Typ": _doc_type(doc), "No": doc.number, "Dt": doc.date.strftime("%d/%m/%Y")},
        "SellerDtls": seller,
        "BuyerDtls": buyer,
        "ItemList": items,
        "ValDtls": {
            "AssVal": _num(doc.taxable_value),
            "CgstVal": _num(doc.cgst_amount),
            "SgstVal": _num(doc.sgst_amount),
            "IgstVal": _num(doc.igst_amount),
            "CesVal": _num(doc.cess_amount),
            "OthChrg": _num(getattr(doc, "tcs_amount", 0)),
            "RndOffAmt": _num(doc.round_off),
            "TotInvVal": _num(doc.grand_total),
        },
    }

    # Rule 53(1A): a credit or debit note names the invoice it corrects (number and date) as the preceding document.
    original = getattr(doc, "against_invoice", None)
    if original is not None and original.number:
        payload["RefDtls"] = {"PrecDocDtls": [{"InvNo": original.number[:16], "InvDt": original.date.strftime("%d/%m/%Y")}]}

    ship_to = getattr(doc, "ship_to", None)
    if ship_to is not None:
        payload["ShipDtls"] = {
            "Gstin": ship_to.gstin or "URP",
            "LglNm": ship_to.name,
            "Addr1": ship_to.address1[:100],
            "Loc": ship_to.city[:50],
            "Pin": _pin(ship_to.pincode),
            "Stcd": ship_to.state.code,
        }

    disp = doc.dispatch_from() if isinstance(doc, SalesInvoice) else None
    if disp is not None:
        payload["DispDtls"] = {
            "Nm": disp["name"],
            "Addr1": disp["address"],
            "Loc": disp["place"] or disp["address"][:50],
            "Pin": _pin(disp["pincode"]),
            "Stcd": disp["state"].code,
        }

    goods = [i for i in items if i["IsServc"] == "N"]
    # The portal refuses an e-way bill with the IRN when every line is a service (e.g. job work charges, SAC 99...);
    # those invoices get a separate e-way bill.
    # Job work invoices too: their e-way bill must carry the value of the customer's parts (stand-alone e-way bill).
    from apps.gst.models import EwayBill

    has_own_ewb = isinstance(doc, SalesInvoice) and EwayBill.objects.filter(invoice=doc, status=EwayBill.Status.GENERATED).exists()
    if isinstance(doc, SalesInvoice) and goods and not doc.job_work and not has_own_ewb and (doc.distance_km or doc.distance_auto) \
            and (doc.vehicle_no or doc.transporter_gstin or (doc.transport_mode != "1" and doc.lr_no)):
        # Distance 0 asks the portal to work it out from the PIN codes.
        ewb = {"Distance": 0 if doc.distance_auto else doc.distance_km, "TransMode": doc.transport_mode}
        if doc.transporter_gstin:
            ewb["TransId"] = doc.transporter_gstin
        if doc.transporter_name:
            ewb["TransName"] = doc.transporter_name
        if doc.lr_no:
            ewb["TransDocNo"] = doc.lr_no
        if doc.lr_no and doc.lr_date:  # the date belongs to a transport document; alone it means nothing
            ewb["TransDocDt"] = doc.lr_date.strftime("%d/%m/%Y")
        if doc.vehicle_no:
            ewb["VehNo"] = doc.vehicle_no.replace(" ", "").upper()
            ewb["VehType"] = doc.vehicle_type or "R"
        payload["EwbDtls"] = ewb
    return payload
