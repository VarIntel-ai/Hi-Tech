"""Who issues a document: the company, or one of its plants that has its own GST registration.

Everything GST-facing (tax split, e-invoice, e-way bill, GSTR-1, the printed bill) asks this module instead of
reading the company directly, so a company with one plant behaves exactly as a company without plants.
"""
from dataclasses import dataclass


@dataclass(frozen=True)
class Seller:
    gstin: str
    legal_name: str
    trade_name: str
    address1: str
    address2: str
    city: str
    state: object  # core.State
    pincode: str
    pan: str
    plant: object = None  # masters.Plant, when the address is a plant's

    @property
    def address(self):
        return ", ".join(p for p in [self.address1, self.address2] if p)


def plant_of(location):
    return getattr(location, "plant", None) if location is not None else None


def seller_for(company, location=None):
    """The GST identity of goods leaving `location` (a store). A plant with its own GSTIN issues under it, with its
    address; otherwise the company issues, from its registered office."""
    plant = plant_of(location)
    if plant is not None and plant.gstin and plant.gstin != company.gstin:
        return Seller(
            gstin=plant.gstin, legal_name=plant.legal_name or company.legal_name or company.name,
            trade_name=company.name, address1=plant.address1, address2=plant.address2, city=plant.city,
            state=plant.state, pincode=plant.pincode, pan=company.pan, plant=plant,
        )
    return Seller(
        gstin=company.gstin, legal_name=company.legal_name or company.name, trade_name=company.name,
        address1=company.address1, address2=company.address2, city=company.city, state=company.state,
        pincode=company.pincode, pan=company.pan,
    )


def seller_of(doc):
    """Seller of a sales document. A note follows the invoice it corrects; a posted document keeps its GSTIN."""
    company = doc.company
    against = getattr(doc, "against_invoice", None)
    if against is not None:
        return seller_of(against)
    seller = seller_for(company, getattr(doc, "location", None))
    frozen = getattr(doc, "seller_gstin", "")
    if frozen and frozen != seller.gstin:
        # The plant was changed after posting: what was filed stands. Find the plant that holds that GSTIN.
        from apps.masters.models import Plant

        if frozen == company.gstin:
            return seller_for(company)
        plant = Plant.objects.filter(company=company, gstin=frozen).first()
        if plant is not None:
            return seller_for(company, type("L", (), {"plant": plant})())
        # That registration was since replaced in the master: keep the GSTIN and the state it was issued in.
        from apps.core.models import State

        state = State.objects.filter(code=frozen[:2]).first() or seller.state
        return Seller(**{**seller.__dict__, "gstin": frozen, "state": state})
    return seller


def gstins_of(company):
    """Every GSTIN the company issues under: its own first, then plants registered separately."""
    from apps.masters.models import Plant

    from apps.sales.models import SalesInvoice, SalesNote

    own = [company.gstin] if company.gstin else []
    others = list(Plant.objects.filter(company=company).exclude(gstin="").values_list("gstin", flat=True))
    # GSTINs used on documents stay listed after a plant's registration changes, so their returns can still be filed.
    for model in (SalesInvoice, SalesNote):
        others += model.objects.filter(company=company).exclude(seller_gstin="").values_list("seller_gstin", flat=True).distinct()
    out = list(own)
    for g in others:
        if g not in out:
            out.append(g)
    return out


def is_own_gstin(company, gstin):
    """A GSTIN of this business: same PAN as the company (a registration of ours in some state)."""
    return bool(gstin) and len(gstin) == 15 and bool(company.pan) and gstin[2:12] == company.pan
