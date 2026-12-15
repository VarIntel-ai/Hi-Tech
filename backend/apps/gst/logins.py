"""Which e-invoice portal API login a GSTIN uses.

Every GSTIN signs in to the e-invoice portal with its own API user. Varintel keeps them on the server:
SANDBOX_IRP_CREDENTIALS holds one per GSTIN, and SANDBOX_IRP_USERNAME / SANDBOX_IRP_PASSWORD is the main login.

The main login belongs to one GSTIN. SANDBOX_IRP_GSTIN says which: once it is set, any other GSTIN without its own
login is reported as missing instead of quietly trying the main login (which the portal then refuses with a
confusing error). Left empty, every GSTIN without its own login uses the main one, as before.
"""

from django.conf import settings

OWN = "own"
MAIN = "main"
MISSING = "missing"
NOT_NEEDED = "not_needed"


def irp_login(gstin):
    """(username, password) for `gstin`, or None when no login is set up for it."""
    own = (getattr(settings, "SANDBOX_IRP_CREDENTIALS", None) or {}).get(gstin) or {}
    if own.get("username") and own.get("password"):
        return own["username"], own["password"]
    main_gstin = getattr(settings, "SANDBOX_IRP_GSTIN", "")
    if settings.SANDBOX_IRP_USERNAME and settings.SANDBOX_IRP_PASSWORD and (not main_gstin or main_gstin == gstin):
        return settings.SANDBOX_IRP_USERNAME, settings.SANDBOX_IRP_PASSWORD
    return None


def irp_login_status(gstin):
    """own / main / missing, or not_needed when e-invoices don't go to a real portal (the mock provider) or there is
    no GSTIN."""
    if not gstin or settings.EINVOICE_PROVIDER != "sandbox":
        return NOT_NEEDED
    own = (getattr(settings, "SANDBOX_IRP_CREDENTIALS", None) or {}).get(gstin) or {}
    if own.get("username") and own.get("password"):
        return OWN
    return MAIN if irp_login(gstin) else MISSING


def missing_message(gstin):
    return (f"The e-invoice portal API login is not set up for GSTIN {gstin}, so IRNs can't be made for it yet. "
            "Varintel adds it on the server: create an API user for this GSTIN on the e-invoice portal (with "
            "Quicko/Sandbox as GSP) and send it to Varintel. Bills can still be saved and posted meanwhile.")
