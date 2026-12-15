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


def _own(gstin):
    return (getattr(settings, "SANDBOX_IRP_CREDENTIALS", None) or {}).get(gstin) or {}


def irp_login(gstin):
    """(username, password) for `gstin`, or None when no login is set up for it.

    A GSTIN's own entry may give only the username or only the password; the other part then comes from the main
    login, as it always has. Once SANDBOX_IRP_GSTIN is set, that falling back is only for the main GSTIN: any
    other GSTIN needs both parts in its own entry."""
    own = _own(gstin)
    main_gstin = getattr(settings, "SANDBOX_IRP_GSTIN", "")
    if not main_gstin or main_gstin == gstin:
        username = own.get("username") or settings.SANDBOX_IRP_USERNAME
        password = own.get("password") or settings.SANDBOX_IRP_PASSWORD
    else:
        username, password = own.get("username"), own.get("password")
    return (username, password) if username and password else None


def irp_login_status(gstin):
    """own / main / missing, or not_needed when e-invoices don't go to a real portal (the mock provider) or there is
    no GSTIN."""
    if not gstin or settings.EINVOICE_PROVIDER != "sandbox":
        return NOT_NEEDED
    login = irp_login(gstin)
    if login is None:
        return MISSING
    return OWN if _own(gstin).get("username") else MAIN


def missing_message(gstin):
    return (f"The e-invoice portal API login is not set up for GSTIN {gstin}, so IRNs can't be made for it yet. "
            "Varintel adds it on the server: create an API user for this GSTIN on the e-invoice portal (with "
            "Quicko/Sandbox as GSP) and send it to Varintel. Bills can still be saved and posted meanwhile.")
