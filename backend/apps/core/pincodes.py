"""PIN code against state (SYS-11).

The e-invoice (IRP) and e-way bill portals refuse a document whose PIN code does not belong to the state it names,
and the clerk only finds out after posting. With the PIN code list loaded (core.Pincode, `load_pincodes`):

- a party, store, plant or company saved with a PIN code of another state gets a warning (not a block);
- the e-invoice and e-way bill are stopped before anything is sent, with a message that says which address to fix.

A PIN code not in the list is not judged: the list may be older than the code. With the list empty nothing is checked.
"""

import re

from django.core.exceptions import ValidationError

# CMC's MASTER_PINCODE spells some states differently from core.State (GST state list).
STATE_ALIASES = {
    "ORISSA": "ODISHA",
    "PONDICHERRY": "PUDUCHERRY",
    "LAKSHWADEEP": "LAKSHADWEEP",
    "DADRA AND NAGAR HAVELI": "DADRA AND NAGAR HAVELI AND DAMAN AND DIU",
    "DAMAN AND DIU": "DADRA AND NAGAR HAVELI AND DAMAN AND DIU",
}


def normalise_state_name(name):
    """'JAMMU & KASHMIR' -> 'JAMMU AND KASHMIR'; aliases above to the GST state list's names."""
    text = re.sub(r"\s+", " ", (name or "").upper().replace("&", " AND ")).strip()
    return STATE_ALIASES.get(text, text)


def states_of(code):
    """The State rows a PIN code belongs to ([] when the code is not in the list)."""
    from .models import Pincode

    code = (code or "").strip()
    if not re.fullmatch(r"\d{6}", code):
        return []
    return [p.state for p in Pincode.objects.filter(code=code).select_related("state")]


def mismatch(pincode, state, *, where=""):
    """A message when `pincode` is in the list but not in `state`; '' when it fits, is unknown, or a part is missing."""
    if not pincode or state is None:
        return ""
    states = states_of(pincode)
    if not states or any(s.pk == state.pk for s in states):
        return ""
    names = " / ".join(s.name for s in states)
    prefix = f"{where}: " if where else ""
    return f"{prefix}PIN code {pincode} is in {names}, not {state.name}."


def warning_for(obj, *, pincode_field="pincode", state_field="state"):
    """The warning for a saved record with a PIN code and a state (serializers show it after saving)."""
    state = getattr(obj, state_field, None) if getattr(obj, f"{state_field}_id", None) else None
    return mismatch(getattr(obj, pincode_field, ""), state)


def check_document(doc):
    """Stop an e-invoice whose buyer, seller, ship-to or dispatch PIN code is in another state than the one sent."""
    from apps.core.seller import seller_of
    from apps.sales.models import InvoiceType, SalesInvoice

    errors = []
    is_export = getattr(doc, "invoice_type", None) in (InvoiceType.EXPORT_WITH_PAY, InvoiceType.EXPORT_WITHOUT_PAY)
    party = doc.party
    if not is_export:
        errors.append(mismatch(party.pincode, party.state, where=f"Buyer {party.code} ({party.name})"))
    s = seller_of(doc)
    errors.append(mismatch(s.pincode, s.state, where="Our address (seller)"))
    ship_to = getattr(doc, "ship_to", None)
    if ship_to is not None:
        errors.append(mismatch(ship_to.pincode, ship_to.state, where=f"Ship-to address {ship_to.name}"))
    disp = doc.dispatch_from() if isinstance(doc, SalesInvoice) else None
    if disp is not None:
        errors.append(mismatch(disp["pincode"], disp["state"], where=f"Dispatch-from address {disp['name']}"))
    errors = [e for e in errors if e]
    if errors:
        raise ValidationError(" ".join(errors) + " The portal refuses such a document: correct the PIN code or the state, then send it again.")


def check_eway_bill(ewb):
    """{field: message} for an e-way bill whose from / to PIN code is in another state than the one it names."""
    errors = {}
    msg = mismatch(ewb.from_pincode, ewb.from_state if ewb.from_state_id else None, where="From")
    if msg:
        errors["from_pincode"] = msg
    to_state = ewb.ship_to_state if ewb.ship_to_state_id else (ewb.to_state if ewb.to_state_id else None)
    msg = mismatch(ewb.to_pincode, to_state, where="To")
    if msg:
        errors["to_pincode"] = msg
    return errors
