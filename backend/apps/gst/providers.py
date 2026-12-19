"""GST e-invoice and e-way bill providers.

`mock` returns realistic but fake IRNs and e-way bills so the whole flow can be
developed and tested without credentials. `sandbox` talks to Sandbox.co.in
(Quicko GSP); see sandbox.py. The provider is chosen with EINVOICE_PROVIDER.
"""

import base64
import hashlib
import json
import random
from dataclasses import dataclass
from datetime import timedelta
from zoneinfo import ZoneInfo

from django.conf import settings
from django.core.cache import cache
from django.core.exceptions import ImproperlyConfigured
from django.utils import timezone

IST = ZoneInfo("Asia/Kolkata")


@dataclass
class EwbResult:
    ewb_no: str
    ewb_date: object
    valid_until: object
    raw: dict


@dataclass
class IrnResult:
    irn: str
    ack_no: str
    ack_date: object
    signed_qr: str
    raw: dict
    ewb_no: str = ""
    ewb_date: object = None
    ewb_valid_until: object = None


class ProviderError(Exception):
    """A rejection or failure from the provider; the message is shown to users."""


class Provider:
    """All methods take the seller GSTIN so one server can serve several companies."""

    name = "base"

    def generate_irn(self, payload: dict, financial_year: str) -> IrnResult:
        raise NotImplementedError

    def cancel_irn(self, gstin: str, irn: str, reason_code: str, remarks: str) -> dict:
        raise NotImplementedError

    def irn_status(self, gstin: str, irn: str):
        """The portal's status of an IRN: "ACT" (active), "CNL" (cancelled) or None when it cannot say.
        Used when a cancel reply was lost."""
        raise NotImplementedError

    def generate_ewb(self, gstin: str, irn: str, details: dict) -> EwbResult:
        """E-way bill for an invoice that already has an IRN. `details` uses the NIC
        field names: Distance, TransMode, TransId, TransName, TransDocNo, TransDocDt, VehNo, VehType."""
        raise NotImplementedError

    def generate_bill(self, gstin: str, body: dict) -> EwbResult:
        """E-way bill without an IRN (Part A and B together). `body` is the NIC e-way bill request
        (supplyType, docType, fromGstin, itemList, totInvValue, transMode, vehicleNo ...)."""
        raise NotImplementedError

    def cancel_ewb(self, gstin: str, ewb_no: str, reason_code: int, remarks: str) -> dict:
        raise NotImplementedError

    def find_bill(self, gstin: str, doc_type: str, doc_no: str):
        """The active e-way bill already made for this document, or None. Used when a reply was lost."""
        raise NotImplementedError

    def find_ewb_by_irn(self, gstin: str, irn: str):
        """The e-way bill already made for this IRN, or None."""
        raise NotImplementedError

    def get_bill(self, gstin: str, ewb_no: str) -> dict:
        """The e-way bill as the portal holds it now (NIC GetEwayBill): ewayBillDate, validUpto, status (ACT/CNL),
        from/to details, totals, itemList and VehiclListDetails (every Part B, the latest last). Used for the print."""
        raise NotImplementedError

    def update_vehicle(self, gstin: str, ewb_no: str, details: dict) -> EwbResult:
        """Part B update. `details`: vehicleNo, fromPlace, fromState, reasonCode, reasonRem,
        transMode, transDocNo, transDocDate."""
        raise NotImplementedError


def _ewb_validity(now, distance):
    days = max(1, -(-int(distance or 1) // 200))  # one day per 200 km, rounded up
    # Valid until midnight (Indian time) of the last day
    return (timezone.localtime(now, IST) + timedelta(days=days)).replace(hour=23, minute=59, second=0, microsecond=0)


class MockProvider(Provider):
    """Deterministic fake IRN: SHA-256 of seller GSTIN, year, document type and number (as NIC does)."""

    name = "mock"

    def generate_irn(self, payload, financial_year):
        seller = payload["SellerDtls"]["Gstin"]
        doc = payload["DocDtls"]
        if not payload["ItemList"]:
            raise ProviderError("2189: Item list cannot be empty")
        irn = hashlib.sha256(f"{seller}{financial_year}{doc['Typ']}{doc['No']}".encode()).hexdigest()
        now = timezone.now()
        ack_no = str(random.randint(10**14, 10**15 - 1))
        qr_body = {
            "SellerGstin": seller,
            "BuyerGstin": payload["BuyerDtls"]["Gstin"],
            "DocNo": doc["No"],
            "DocTyp": doc["Typ"],
            "DocDt": doc["Dt"],
            "TotInvVal": payload["ValDtls"]["TotInvVal"],
            "ItemCnt": len(payload["ItemList"]),
            "MainHsnCode": payload["ItemList"][0]["HsnCd"],
            "Irn": irn,
            "IrnDt": now.strftime("%Y-%m-%d %H:%M:%S"),
        }
        signed_qr = "MOCK." + base64.urlsafe_b64encode(json.dumps(qr_body).encode()).decode().rstrip("=")
        result = IrnResult(irn=irn, ack_no=ack_no, ack_date=now, signed_qr=signed_qr, raw={"mock": True, **qr_body})
        ewb = payload.get("EwbDtls")
        # Distance 0 asks the portal to work it out from the PIN codes; the real portal does, so practice does too
        # (a day's validity, as for a short trip) rather than silently leaving the e-way bill out.
        if ewb is not None and ewb.get("Distance") is not None:
            result.ewb_no = str(random.randint(10**11, 10**12 - 1))
            result.ewb_date = now
            result.ewb_valid_until = _ewb_validity(now, ewb["Distance"] or 1)
        return result

    def cancel_irn(self, gstin, irn, reason_code, remarks):
        key = "mock-irn-cnl:" + irn
        if cache.get(key):
            raise ProviderError("9999: Invoice is not active")
        cache.set(key, True, 7 * 24 * 3600)
        return {"Irn": irn, "CancelDate": timezone.now().strftime("%Y-%m-%d %H:%M:%S"), "mock": True}

    def irn_status(self, gstin, irn):
        return "CNL" if cache.get("mock-irn-cnl:" + irn) else "ACT"

    # The portal side of the mock: what has been made, so duplicates and lookups behave like NIC.
    @staticmethod
    def _key(*parts):
        return "mock-ewb:" + ":".join(str(p).upper() for p in parts)

    def _remember(self, key, result):
        cache.set(key, result, 7 * 24 * 3600)
        cache.set(self._key("no", result.ewb_no), key, 7 * 24 * 3600)

    def generate_ewb(self, gstin, irn, details):
        if not details.get("VehNo") and not details.get("TransId"):
            raise ProviderError("4015: Either vehicle number or transporter id is required")
        if cache.get(self._key(gstin, "irn", irn)):
            raise ProviderError("4002: EwayBill is already generated for this IRN")
        now = timezone.now()
        ewb_no = str(random.randint(10**11, 10**12 - 1))
        result = EwbResult(ewb_no, now, _ewb_validity(now, details.get("Distance") or 100), {"mock": True, "EwbNo": ewb_no})
        self._remember(self._key(gstin, "irn", irn), result)
        return result

    def find_bill(self, gstin, doc_type, doc_no):
        return cache.get(self._key(gstin, doc_type, doc_no))

    def find_ewb_by_irn(self, gstin, irn):
        return cache.get(self._key(gstin, "irn", irn))

    def generate_bill(self, gstin, body):
        items = body.get("itemList") or []
        if not items:
            raise ProviderError("E-way bill error 4005 (item list is empty)")
        if all(str(i.get("hsnCode", "")).startswith("99") for i in items):
            raise ProviderError("E-way bill error 4008 (at least one item must have the HSN code of goods)")
        if body.get("transMode") == "1" and not body.get("vehicleNo") and not body.get("transporterId"):
            raise ProviderError("4015: Either vehicle number or transporter id is required")
        key = self._key(gstin, body.get("docType", ""), body.get("docNo", ""))
        if cache.get(key):
            raise ProviderError("E-way bill error 604 (e-way bill already generated for this document)")
        now = timezone.now()
        ewb_no = str(random.randint(10**11, 10**12 - 1))
        valid = _ewb_validity(now, body.get("transDistance") or 100) if body.get("vehicleNo") else None
        result = EwbResult(ewb_no, now, valid, {"mock": True, "ewayBillNo": ewb_no})
        self._remember(key, result)
        return result

    def cancel_ewb(self, gstin, ewb_no, reason_code, remarks):
        key = cache.get(self._key("no", ewb_no))
        if key:
            cache.delete(key)  # only active e-way bills are found again
        return {"ewayBillNo": ewb_no, "cancelDate": timezone.now().strftime("%d/%m/%Y %I:%M:%S %p"), "mock": True}

    def update_vehicle(self, gstin, ewb_no, details):
        now = timezone.now()
        return EwbResult(ewb_no, now, _ewb_validity(now, 100), {"mock": True, "vehUpdDate": now.isoformat()})

    def get_bill(self, gstin, ewb_no):
        # The practice portal keeps nothing worth printing: the print uses the ERP's own details.
        return {"ewbNo": int(ewb_no), "mock": True}


def get_provider() -> Provider:
    from .sandbox import SandboxProvider

    providers = {"mock": MockProvider, "sandbox": SandboxProvider}
    name = settings.EINVOICE_PROVIDER
    try:
        return providers[name]()
    except KeyError:
        raise ImproperlyConfigured(
            f"E-invoice provider '{name}' is not available. Implement it in apps/gst/providers.py."
        )
