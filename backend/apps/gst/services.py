import logging
from datetime import timedelta

from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils import timezone

from apps.core import audit
from apps.core.seller import seller_of

from . import payload as payload_builder
from .models import EInvoice
from .providers import ProviderError, get_provider

CANCEL_WINDOW = timedelta(hours=24)
logger = logging.getLogger(__name__)


def _gstin(einv):
    """The GSTIN the document was issued under: its plant's own, or the company's."""
    doc = einv.document
    if doc is None:  # typed by hand: the seller is in the request itself
        return (einv.request_payload.get("SellerDtls") or {}).get("Gstin", "")
    return getattr(doc, "seller_gstin", "") or seller_of(doc).gstin


def financial_year_of(day):
    """'2026-27' for any date from 1 April 2026 to 31 March 2027."""
    start = day.year if day.month >= 4 else day.year - 1
    return f"{start}-{str(start + 1)[2:]}"


def check_cancellable(einv):
    """Raise if the portal would refuse to cancel this IRN. Called before anything is sent anywhere."""
    if einv.status == EInvoice.Status.GENERATED and einv.ack_date and timezone.now() - einv.ack_date > CANCEL_WINDOW:
        raise ValidationError("The IRN is more than 24 hours old and cannot be cancelled. Issue a credit note instead.")


def generate(einv: EInvoice, *, user=None):
    """Request an IRN for one document. Failures are recorded and retried with backoff."""
    doc = einv.document
    einv.attempts += 1
    try:
        if doc is None:  # typed by hand: send the request as it was typed
            from datetime import datetime

            body = einv.request_payload
            year = financial_year_of(datetime.strptime(body["DocDtls"]["Dt"], "%d/%m/%Y").date())
        else:
            from apps.core.pincodes import check_document

            check_document(doc)  # a PIN code of another state: the IRP would refuse it, so stop here with a clear message
            body = payload_builder.build(doc)
            einv.request_payload = body
            year = doc.financial_year.name
        result = get_provider().generate_irn(body, year)
    except (ProviderError, ValidationError, KeyError, ValueError) as exc:
        einv.error = str(exc)[:2000]
        if einv.attempts >= settings.EINVOICE_MAX_ATTEMPTS:
            einv.status = EInvoice.Status.FAILED
        einv.next_attempt_at = timezone.now() + timedelta(minutes=2 ** einv.attempts)
        einv.save()
        audit.record("EINVOICE", doc or einv, user=user, changes={"result": "error", "error": einv.error})
        return einv

    einv.status = EInvoice.Status.GENERATED
    einv.irn, einv.ack_no, einv.ack_date, einv.signed_qr = result.irn, result.ack_no, result.ack_date, result.signed_qr
    einv.ewb_no, einv.ewb_date, einv.ewb_valid_until = result.ewb_no, result.ewb_date, result.ewb_valid_until
    if result.ewb_no:
        einv.ewb_vehicle_no = (body.get("EwbDtls") or {}).get("VehNo", "")
    einv.response = result.raw
    einv.error = ""
    einv.save()
    audit.record("EINVOICE", doc or einv, user=user, changes={"result": "generated", "irn": einv.irn, "ewb_no": einv.ewb_no})
    return einv


def process_due(limit=50, company=None):
    """Generate IRNs for everything waiting. Returns how many were attempted."""
    due = EInvoice.objects.filter(status=EInvoice.Status.PENDING, next_attempt_at__lte=timezone.now())
    if company is not None:
        due = due.filter(company=company)
    count = 0
    for einv in due.select_related("invoice", "note").order_by("next_attempt_at", "id")[:limit]:
        try:
            with transaction.atomic():
                locked = EInvoice.objects.select_for_update(skip_locked=True).filter(pk=einv.pk, status=EInvoice.Status.PENDING).first()
                if locked is None:
                    continue
                generate(locked)
                count += 1
        except Exception as exc:  # one bad invoice must not hold up the rest of the queue
            logger.exception("e-invoice %s failed unexpectedly", einv.pk)
            EInvoice.objects.filter(pk=einv.pk).update(
                attempts=einv.attempts + 1, error=f"Unexpected error: {exc}"[:500],
                next_attempt_at=timezone.now() + timedelta(minutes=15),
            )
            count += 1
    return count


def retry(einv: EInvoice, *, user=None):
    if einv.status not in (EInvoice.Status.FAILED, EInvoice.Status.PENDING):
        raise ValidationError("Only pending or failed e-invoices can be retried.")
    einv.status = EInvoice.Status.PENDING
    einv.attempts = 0
    einv.next_attempt_at = timezone.now()
    einv.save()
    return generate(einv, user=user)


@transaction.atomic
def cancel_irn(einv: EInvoice, reason_code="2", remarks="Cancelled", *, user=None):
    """Cancel an IRN. The government portal only allows this within 24 hours of generation.
    An active e-way bill is cancelled first, as the portal requires."""
    # Wait for the worker if it is sending this document right now, then read what it saved.
    einv = EInvoice.objects.select_for_update().get(pk=einv.pk)
    if einv.status == EInvoice.Status.GENERATED:
        check_cancellable(einv)
        if einv.ewb_active:
            cancel_ewb(einv, reason_code=2, remarks=remarks, user=user)
        gstin = _gstin(einv)
        provider = get_provider()
        try:
            result = provider.cancel_irn(gstin, einv.irn, reason_code, remarks)
        except ProviderError as exc:
            # The reply to an earlier attempt may have been lost after the portal cancelled it: ask the portal.
            try:
                status = provider.irn_status(gstin, einv.irn)
            except ProviderError:
                status = None
            if status != "CNL":
                raise ValidationError(f"The e-invoice portal did not cancel the IRN: {exc}")
            result = {"Irn": einv.irn, "recovered": True, "error": str(exc)[:300]}
            logger.warning("IRN %s was already cancelled on the portal; recorded as cancelled", einv.irn)
        einv.response = {**einv.response, "cancel": result}
    einv.status = EInvoice.Status.CANCELLED
    einv.cancelled_at = timezone.now()
    einv.save()
    return einv


# ---- e-way bills -------------------------------------------------------

EWB_CANCEL_REASONS = {1: "Duplicate", 2: "Order cancelled", 3: "Data entry mistake", 4: "Others"}
VEHICLE_REASONS = {"1": "Break down", "2": "Transhipment", "3": "Others", "4": "First time"}


def _need_irn(einv):
    if einv.status != EInvoice.Status.GENERATED or not einv.irn:
        raise ValidationError("Generate the e-invoice (IRN) first.")
    if einv.invoice_id is None:
        raise ValidationError("E-way bills are made for invoices, not credit or debit notes.")


def _clean_vehicle(value):
    return "".join(ch for ch in (value or "").upper() if ch.isalnum())


def generate_ewb(einv: EInvoice, *, distance, trans_mode="1", vehicle_no="", transporter_gstin="", transporter_name="",
                 trans_doc_no="", trans_doc_date=None, user=None):
    """E-way bill for an invoice that already has an IRN (Part A from the e-invoice, Part B from here).
    Distance 0 lets the portal work it out from the PIN codes."""
    _need_irn(einv)
    if einv.ewb_active:
        raise ValidationError(f"E-way bill {einv.ewb_no} is already active for this invoice.")
    if einv.invoice_id:
        from apps.gst.ewaybill import live_ewb_no

        live = live_ewb_no(einv.invoice)
        if live:
            raise ValidationError(f"E-way bill {live} is already live for this invoice. Change its vehicle, or cancel it first.")
    vehicle_no = _clean_vehicle(vehicle_no)
    if trans_mode == "1" and not vehicle_no and not transporter_gstin:
        raise ValidationError({"vehicle_no": "Give the vehicle number, or the transporter's GSTIN to let them fill it in."})
    if trans_mode in ("2", "3", "4") and not trans_doc_no:
        raise ValidationError({"trans_doc_no": "Rail, air and ship need the transport document number."})
    if not 0 <= int(distance) <= 4000:
        raise ValidationError({"distance": "Distance must be between 0 and 4000 km."})
    details = {
        "Distance": int(distance), "TransMode": trans_mode, "TransId": transporter_gstin.upper(),
        "TransName": transporter_name, "TransDocNo": trans_doc_no,
        "TransDocDt": trans_doc_date.strftime("%d/%m/%Y") if trans_doc_date else "",
        "VehNo": vehicle_no, "VehType": "R" if vehicle_no else "",
    }
    provider = get_provider()
    try:
        result = provider.generate_ewb(_gstin(einv), einv.irn, details)
    except ProviderError as exc:
        from .ewaybill import _recover

        # A lost reply or a retry: the portal may already hold an e-way bill for this IRN. Use it, never make a second.
        result = _recover(provider.find_ewb_by_irn, _gstin(einv), einv.irn)
        if result is None:
            audit.record("EWAYBILL", einv.document, user=user, changes={"result": "error", "error": str(exc)})
            raise ValidationError(f"E-way bill not generated: {exc}")
        audit.record("EWAYBILL", einv.document, user=user, changes={"result": "recovered", "ewb_no": result.ewb_no, "error": str(exc)})
    einv.ewb_no, einv.ewb_date, einv.ewb_valid_until = result.ewb_no, result.ewb_date, result.valid_until
    einv.ewb_vehicle_no, einv.ewb_cancelled_at = vehicle_no, None
    einv.response = {**einv.response, "ewb": result.raw}
    einv.save()
    audit.record("EWAYBILL", einv.document, user=user, changes={"result": "generated", "ewb_no": einv.ewb_no})
    return einv


def cancel_ewb(einv: EInvoice, *, reason_code=2, remarks="", user=None):
    if not einv.ewb_active:
        raise ValidationError("There is no active e-way bill to cancel.")
    if einv.ewb_date and timezone.now() - einv.ewb_date > CANCEL_WINDOW:
        raise ValidationError("The e-way bill is more than 24 hours old and cannot be cancelled on the portal.")
    provider = get_provider()
    try:
        result = provider.cancel_ewb(_gstin(einv), einv.ewb_no, int(reason_code), remarks or EWB_CANCEL_REASONS.get(int(reason_code), ""))
    except ProviderError as exc:
        # A lost reply: if the portal no longer has an active e-way bill for this IRN, it was cancelled.
        try:
            still_active = provider.find_ewb_by_irn(_gstin(einv), einv.irn)
        except ProviderError:
            still_active = True
        if still_active:
            raise ValidationError(f"E-way bill not cancelled: {exc}")
        result = {"ewbNo": einv.ewb_no, "recovered": True, "error": str(exc)[:300]}
    einv.ewb_cancelled_at = timezone.now()
    einv.response = {**einv.response, "ewb_cancel": result}
    einv.save()
    audit.record("EWAYBILL", einv.document, user=user, changes={"result": "cancelled", "ewb_no": einv.ewb_no})
    return einv


def update_vehicle(einv: EInvoice, *, vehicle_no, from_place, reason_code="1", reason_remarks="", trans_mode="1",
                   trans_doc_no="", trans_doc_date=None, user=None):
    """Change the vehicle (Part B), e.g. after a breakdown. The new validity comes back from the portal."""
    if not einv.ewb_active:
        raise ValidationError("There is no active e-way bill.")
    vehicle_no = _clean_vehicle(vehicle_no)
    if not vehicle_no:
        raise ValidationError({"vehicle_no": "Give the new vehicle number."})
    if not from_place:
        raise ValidationError({"from_place": "Give the place the goods are moving from now."})
    details = {
        "vehicleNo": vehicle_no, "fromPlace": from_place[:50], "fromState": int(seller_of(einv.document).state.code),
        "reasonCode": str(reason_code), "reasonRem": (reason_remarks or VEHICLE_REASONS.get(str(reason_code), ""))[:50],
        "transMode": trans_mode, "transDocNo": trans_doc_no,
        "transDocDate": trans_doc_date.strftime("%d/%m/%Y") if trans_doc_date else "", "vehicleType": "R",
    }
    try:
        result = get_provider().update_vehicle(_gstin(einv), einv.ewb_no, details)
    except ProviderError as exc:
        raise ValidationError(f"Vehicle not updated: {exc}")
    old = einv.ewb_vehicle_no
    einv.ewb_vehicle_no = vehicle_no
    if result.valid_until:
        einv.ewb_valid_until = result.valid_until
    einv.response = {**einv.response, "ewb_vehicle": result.raw}
    einv.save()
    audit.record("EWAYBILL", einv.document, user=user, changes={"vehicle": [old, vehicle_no]})
    return einv


def ewb_ending_today(company, today=None):
    """E-way bills that stop being valid today and were made before yesterday, as (made with the e-invoice,
    made on their own). A one-day local e-way bill made yesterday always ends today and the goods have normally
    arrived, so those are left out: raising them every day would be noise nobody can act on."""
    from .models import EwayBill

    today = today or timezone.localdate()
    made_before = today - timedelta(days=1)
    units = company if isinstance(company, (list, tuple)) else [company]  # one unit, or the units ticked in the header
    with_einvoice = (EInvoice.objects.filter(company__in=units, ewb_valid_until__date=today, ewb_date__date__lt=made_before,
                                             ewb_cancelled_at__isnull=True).exclude(ewb_no=""))
    own = EwayBill.objects.filter(company__in=units, status=EwayBill.Status.GENERATED, valid_until__date=today,
                                  ewb_date__date__lt=made_before, cancelled_at__isnull=True)
    return with_einvoice, own
