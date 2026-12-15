"""Sandbox.co.in (Quicko GSP) e-invoice and e-way bill provider.

Two logins are involved:
1. The ASP login with SANDBOX_API_KEY / SANDBOX_API_SECRET (POST /authenticate),
   valid 24 hours.
2. The taxpayer's e-invoice portal API user (SANDBOX_IRP_USERNAME /
   SANDBOX_IRP_PASSWORD for the company's GSTIN). Its token is used for both
   e-invoice and e-way bill calls.

Tokens are cached server-side and never logged. Every response arrives as HTTP
200 with {code, data, ...}; business failures are inside `data`.
Docs: https://developer.sandbox.co.in/api-reference/gst/overview
"""

import http.client
import json
import logging
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from zoneinfo import ZoneInfo

from django.conf import settings
from django.core.cache import cache
from django.core.exceptions import ImproperlyConfigured

from .providers import EwbResult, IrnResult, Provider, ProviderError

log = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")
API_TOKEN_KEY = "sandbox:api-token"
TAXPAYER_TOKEN_KEY = "sandbox:taxpayer-token:{gstin}"


class _AuthExpired(ProviderError):
    pass


def parse_datetime(value):
    """Sandbox returns '2024-02-22 17:23:00' (e-invoice) or '01/05/2024 07:04:00 PM' (e-way bill), in IST."""
    if not value:
        return None
    for fmt in ("%Y-%m-%d %H:%M:%S", "%d/%m/%Y %I:%M:%S %p", "%d/%m/%Y %H:%M:%S", "%d/%m/%Y"):
        try:
            return datetime.strptime(str(value).strip(), fmt).replace(tzinfo=IST)
        except ValueError:
            continue
    return None


def _registered_total(d):
    """The total the IRP has on record for an IRN, from the reply or its signed invoice (a JWT); None if not given."""
    import base64

    if d.get("TotInvVal") is not None:
        return d["TotInvVal"]
    signed = d.get("SignedInvoice") or ""
    try:
        body = signed.split(".")[1]
        data = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
        data = json.loads(data["data"]) if isinstance(data.get("data"), str) else data.get("data", data)
        return (data.get("ValDtls") or {}).get("TotInvVal")
    except (IndexError, ValueError, KeyError, TypeError, AttributeError):
        return None


def _errors(data):
    """Turn any of Sandbox's error shapes into one readable message."""
    details = data.get("ErrorDetails") or []
    if details:
        return "; ".join(f"{e.get('ErrorCode', '')}: {e.get('ErrorMessage', '')}".strip(": ") for e in details)
    err = data.get("error")
    if isinstance(err, dict):
        if err.get("errorCodes"):
            codes = [c for c in str(err["errorCodes"]).split(",") if c.strip()]
            return "E-way bill error " + ", ".join(codes) + _ewb_hint(codes)
        if err.get("message"):
            return f"{err.get('error_cd', '')}: {err['message']}".strip(": ")
    return data.get("message") or "The GST portal rejected the request."


EWB_HINTS = {
    "238": "invalid auth token", "604": "e-way bill already generated for this document",
    "212": "invalid consignee GSTIN", "312": "e-way bill cannot be cancelled after 24 hours",
    "315": "e-way bill already cancelled", "357": "e-way bill not found",
}


def _ewb_hint(codes):
    hints = [EWB_HINTS[c.strip()] for c in codes if c.strip() in EWB_HINTS]
    return f" ({'; '.join(hints)})" if hints else ""


class SandboxProvider(Provider):
    name = "sandbox"

    def __init__(self):
        self.base = settings.SANDBOX_BASE_URL.rstrip("/")
        self.key = settings.SANDBOX_API_KEY
        self.secret = settings.SANDBOX_API_SECRET
        if not self.key or not self.secret:
            raise ImproperlyConfigured("SANDBOX_API_KEY and SANDBOX_API_SECRET must be set for the sandbox provider.")

    # ---- HTTP ---------------------------------------------------------
    def _request(self, method, path, *, body=None, headers=None, version="1.0.0"):
        h = {"x-api-key": self.key, "x-api-version": version, "Accept": "application/json"}
        if body is not None:
            h["Content-Type"] = "application/json"
        h.update(headers or {})
        req = urllib.request.Request(
            self.base + path, method=method, headers=h, data=json.dumps(body).encode() if body is not None else None
        )
        try:
            with urllib.request.urlopen(req, timeout=settings.SANDBOX_TIMEOUT) as resp:
                payload = json.loads(resp.read() or b"{}")
        except urllib.error.HTTPError as exc:
            text = exc.read().decode(errors="replace")[:500]
            if exc.code in (401, 403):
                raise _AuthExpired(text)
            try:
                payload = json.loads(text)
            except ValueError:
                raise ProviderError(f"GST provider error {exc.code}: {text[:200]}")
        except (urllib.error.URLError, OSError, http.client.HTTPException) as exc:
            raise ProviderError(f"Could not reach the GST provider: {exc}")
        except ValueError:
            raise ProviderError("The GST provider sent a reply that could not be read. Try again.")
        if not isinstance(payload, dict):
            raise ProviderError("The GST provider sent a reply that could not be read. Try again.")
        code = payload.get("code")
        if code in (401, 403):
            raise _AuthExpired(str(payload.get("message", "")))
        if code not in (None, 200) and "data" not in payload:
            raise ProviderError(f"GST provider error {code}: {payload.get('message', '')}")
        return payload

    # ---- tokens -------------------------------------------------------
    def api_token(self, force=False):
        token = None if force else cache.get(API_TOKEN_KEY)
        if token:
            return token
        try:
            payload = self._request(
                "POST", "/authenticate", headers={"x-api-secret": self.secret}, version=settings.SANDBOX_AUTH_VERSION
            )
        except _AuthExpired:
            raise ProviderError("Sandbox rejected the API key or secret. Check SANDBOX_API_KEY / SANDBOX_API_SECRET.")
        token = (payload.get("data") or {}).get("access_token") or payload.get("access_token")
        if not token:
            raise ProviderError(f"Sandbox login failed: {payload.get('message') or _errors(payload.get('data') or {})}")
        cache.set(API_TOKEN_KEY, token, 23 * 3600)
        return token

    def taxpayer_token(self, gstin, force=False):
        key = TAXPAYER_TOKEN_KEY.format(gstin=gstin)
        token = None if force else cache.get(key)
        if token:
            return token
        own = (getattr(settings, "SANDBOX_IRP_CREDENTIALS", None) or {}).get(gstin) or {}
        username = own.get("username") or settings.SANDBOX_IRP_USERNAME
        password = own.get("password") or settings.SANDBOX_IRP_PASSWORD
        if not username or not password:
            raise ProviderError(
                f"The e-invoice portal API login is not set up for {gstin}. Create an API user for this GSTIN on the "
                "e-invoice portal (linked to Quicko/Sandbox as GSP) and set SANDBOX_IRP_USERNAME / SANDBOX_IRP_PASSWORD, "
                "or add it to SANDBOX_IRP_CREDENTIALS for a plant with its own GSTIN."
            )
        body = {"username": username, "password": password, "gstin": gstin}
        path = f"/gst/compliance/e-invoice/tax-payer/authenticate?force={'true' if force else 'false'}"
        try:
            payload = self._request("POST", path, body=body, headers={"authorization": self.api_token()})
        except _AuthExpired:
            payload = self._request("POST", path, body=body, headers={"authorization": self.api_token(force=True)})
        data = payload.get("data") or {}
        token = data.get("access_token")
        if not token:
            raise ProviderError(f"E-invoice portal login failed: {_errors(data)}")
        expiry_ms = data.get("expiry")
        ttl = int(expiry_ms / 1000 - time.time()) - 600 if expiry_ms else 5 * 3600
        cache.set(key, token, max(ttl, 60))
        return token

    def _call(self, gstin, method, path, body=None):
        """A taxpayer call; on an expired token log in again once."""
        try:
            return self._request(method, path, body=body, headers={"authorization": self.taxpayer_token(gstin)})
        except _AuthExpired:
            return self._request(method, path, body=body, headers={"authorization": self.taxpayer_token(gstin, force=True)})

    @staticmethod
    def _einv_data(payload):
        data = payload.get("data") or {}
        if str(data.get("Status")) == "1" and data.get("Data"):
            return data["Data"], data
        raise ProviderError(_errors(data))

    @staticmethod
    def _ewb_data(payload):
        data = payload.get("data") or {}
        if str(data.get("status")) == "1" and data.get("data"):
            return data["data"]
        raise ProviderError(_errors(data))

    # ---- e-invoice ----------------------------------------------------
    def _irn_result(self, d, raw):
        return IrnResult(
            irn=d["Irn"], ack_no=str(d.get("AckNo", "")), ack_date=parse_datetime(d.get("AckDt")),
            signed_qr=d.get("SignedQRCode", ""), raw=raw,
            ewb_no=str(d["EwbNo"]) if d.get("EwbNo") else "",
            ewb_date=parse_datetime(d.get("EwbDt")), ewb_valid_until=parse_datetime(d.get("EwbValidTill")),
        )

    def generate_irn(self, payload, financial_year):
        gstin = payload["SellerDtls"]["Gstin"]
        resp = self._call(gstin, "POST", "/gst/compliance/e-invoice/tax-payer/invoice", payload)
        data = resp.get("data") or {}
        if str(data.get("Status")) != "1":
            # Already registered (e.g. a retry after a timeout): fetch the existing IRN instead of failing.
            irn = next(
                (i["Desc"].get("Irn") for i in data.get("InfoDtls") or []
                 if i.get("InfCd") == "DUPIRN" and isinstance(i.get("Desc"), dict)),
                None,
            )
            if irn:
                d, _ = self._einv_data(self._call(gstin, "GET", f"/gst/compliance/e-invoice/tax-payer/invoice/{irn}"))
                # The IRP already holds this number. Take its IRN only if it was made for these same values: a
                # bill corrected after a lost reply must not carry the old bill's IRN and QR.
                theirs = _registered_total(d)
                ours = (payload.get("ValDtls") or {}).get("TotInvVal")
                if theirs is not None and ours is not None and abs(float(theirs) - float(ours)) > 0.5:
                    raise ProviderError(
                        f"2150: The IRP already holds an IRN for {payload['DocDtls']['No']} with a total of {theirs}, "
                        f"but this bill totals {ours}. Cancel that IRN on the e-invoice portal, or bring the bill "
                        f"back to what was sent.")
                return self._irn_result(d, {"duplicate": True, "Irn": irn})
            raise ProviderError(_errors(data))
        d = data["Data"]
        raw = {k: v for k, v in d.items() if k not in ("SignedInvoice",)}
        return self._irn_result(d, raw)

    def cancel_irn(self, gstin, irn, reason_code, remarks):
        body = {"Irn": irn, "CnlRsn": str(reason_code), "CnlRem": (remarks or "Cancelled")[:100]}
        d, _ = self._einv_data(self._call(gstin, "POST", f"/gst/compliance/e-invoice/tax-payer/invoice/{irn}/cancel", body))
        return d

    def irn_status(self, gstin, irn):
        """GET e-invoice by IRN: data.Data.Status is ACT or CNL. 2148/2283 mean the portal will not say."""
        data = (self._call(gstin, "GET", f"/gst/compliance/e-invoice/tax-payer/invoice/{irn}").get("data") or {})
        d = data.get("Data")
        if str(data.get("Status")) == "1" and isinstance(d, dict) and d.get("Status"):
            return str(d["Status"]).upper()
        if any(str(e.get("ErrorCode")) in ("2148", "2283") for e in data.get("ErrorDetails") or []):
            return None
        raise ProviderError(_errors(data))

    # ---- e-way bill ---------------------------------------------------
    def generate_ewb(self, gstin, irn, details):
        body = {"Irn": irn, **{k: v for k, v in details.items() if v not in (None, "")}}
        d, raw = self._einv_data(self._call(gstin, "POST", f"/gst/compliance/e-invoice/tax-payer/invoice/{irn}/e-way-bill", body))
        return EwbResult(str(d["EwbNo"]), parse_datetime(d.get("EwbDt")), parse_datetime(d.get("EwbValidTill")),
                         {**d, "info": raw.get("InfoDtls")})

    def generate_bill(self, gstin, body):
        d = self._ewb_data(self._call(gstin, "POST", "/gst/compliance/e-way-bill/consignor/bill", body))
        return EwbResult(str(d["ewayBillNo"]), parse_datetime(d.get("ewayBillDate")), parse_datetime(d.get("validUpto")), d)

    def find_bill(self, gstin, doc_type, doc_no):
        """GET e-way bill by document data; NIC answers 418 when there is none (only active bills count)."""
        query = urllib.parse.urlencode({"document_type": doc_type, "document_number": doc_no})
        data = (self._call(gstin, "GET", f"/gst/compliance/e-way-bill/consignor/bill?{query}").get("data") or {})
        if str(data.get("status")) == "1" and data.get("data"):
            d = data["data"]
            return EwbResult(str(d["ewayBillNo"]), parse_datetime(d.get("ewayBillDate")), parse_datetime(d.get("validUpto")),
                             {**d, "recovered": True})
        codes = str(((data.get("error") or {}).get("errorCodes")) or "")
        if "418" in codes.split(","):
            return None
        raise ProviderError(_errors(data))

    def find_ewb_by_irn(self, gstin, irn):
        data = (self._call(gstin, "GET", f"/gst/compliance/e-invoice/tax-payer/invoice/{irn}/e-way-bill").get("data") or {})
        d = data.get("Data")
        if str(data.get("Status")) == "1" and d and d.get("EwbNo") and str(d.get("Status") or "ACT").upper() == "ACT":
            return EwbResult(str(d["EwbNo"]), parse_datetime(d.get("EwbDt")), parse_datetime(d.get("EwbValidTill")), {**d, "recovered": True})
        if (str(data.get("Status")) == "1" and d) or any(str(e.get("ErrorCode")) == "4005" for e in data.get("ErrorDetails") or []):
            return None
        raise ProviderError(_errors(data))

    def cancel_ewb(self, gstin, ewb_no, reason_code, remarks):
        body = {"ewbNo": int(ewb_no), "cancelRsnCode": int(reason_code), "cancelRmrk": (remarks or "Cancelled")[:50]}
        return self._ewb_data(self._call(gstin, "POST", f"/gst/compliance/e-way-bill/consignor/bill/{ewb_no}/cancel", body))

    def get_bill(self, gstin, ewb_no):
        return self._ewb_data(self._call(gstin, "GET", f"/gst/compliance/e-way-bill/consignor/bill/{ewb_no}"))

    def update_vehicle(self, gstin, ewb_no, details):
        body = {"ewbNo": int(ewb_no), **{k: v for k, v in details.items() if v not in (None, "")}}
        d = self._ewb_data(self._call(gstin, "PUT", f"/gst/compliance/e-way-bill/consignor/bill/{ewb_no}/vehicle", body))
        return EwbResult(str(ewb_no), parse_datetime(d.get("vehUpdDate")), parse_datetime(d.get("validUpto")), d)
