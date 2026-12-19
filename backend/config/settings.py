"""Django settings for the High Tech ERP.

All environment-specific values come from environment variables so the same
image runs in development, Docker Compose and production.
"""

import json
import os
from pathlib import Path

from corsheaders.defaults import default_headers as default_cors_headers

BASE_DIR = Path(__file__).resolve().parent.parent


def env(name, default=None):
    return os.environ.get(name, default)


def env_bool(name, default=False):
    return str(env(name, default)).lower() in {"1", "true", "yes", "on"}


def env_list(name, default=""):
    return [x.strip() for x in str(env(name, default)).split(",") if x.strip()]


DEBUG = env_bool("DJANGO_DEBUG", False)
SECRET_KEY = env("DJANGO_SECRET_KEY") or ("dev-only-insecure-key" if DEBUG else None)
if not SECRET_KEY:
    raise RuntimeError("DJANGO_SECRET_KEY must be set when DJANGO_DEBUG is off")

ALLOWED_HOSTS = env_list("DJANGO_ALLOWED_HOSTS", "localhost,127.0.0.1,backend")
CSRF_TRUSTED_ORIGINS = env_list("DJANGO_CSRF_TRUSTED_ORIGINS", "http://localhost:8080,http://localhost:5173")

# Roles (groups) give rights; Manager Right adds every approve / authorise permission on top.
# Sign-in by the name used inside the request's organisation (apps/core/usernames.py); rights as Django's.
AUTHENTICATION_BACKENDS = [
    "apps.core.usernames.OrgModelBackend",
    "apps.core.auth_backends.ManagerRightBackend",
]

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "rest_framework",
    "rest_framework.authtoken",
    "django_filters",
    "corsheaders",
    "apps.core",
    "apps.console",
    "apps.masters",
    "apps.accounts",
    "apps.inventory",
    "apps.sales",
    "apps.gst",
    "apps.gate",
    "apps.purchase",
    "apps.despatch",
    "apps.production",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    # Which organisation the request is for, from its address; its database and rows only (apps/core/tenant.py).
    "apps.core.tenant.TenantMiddleware",
    # After the subscription's grace period the API is read-only (apps/core/licence.py).
    "apps.core.licence.LicenceMiddleware",
    # Office-network rule: signed-in requests from outside the organisation's allowed addresses are refused (network.py).
    "apps.core.network.NetworkMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "config.wsgi.application"

# PostgreSQL when POSTGRES_HOST is set (Docker), SQLite otherwise (local tests).
if env("POSTGRES_HOST"):
    _DB_OWNER = env("ERP_DB_OWNER", "0") == "1" or not env("POSTGRES_APP_USER", "")
    DATABASES = {
        "default": {
            "ENGINE": "django.db.backends.postgresql",
            "HOST": env("POSTGRES_HOST"),
            "PORT": env("POSTGRES_PORT", "5432"),
            "NAME": env("POSTGRES_DB", "erp"),
            # The app works through its own login, not a superuser, so the database's row-level security applies
            # (apps/core/rls.py). Migrations and setup run as the owner (ERP_DB_OWNER=1).
            "USER": env("POSTGRES_USER", "erp") if _DB_OWNER else env("POSTGRES_APP_USER"),
            "PASSWORD": env("POSTGRES_PASSWORD", "") if _DB_OWNER else env("POSTGRES_APP_PASSWORD", ""),
            "CONN_MAX_AGE": 60,
        }
    }
else:
    DATABASES = {"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": BASE_DIR / "db.sqlite3"}}

# One app, many organisations: each query goes to its organisation's database (apps/core/routing.py).
DATABASE_ROUTERS = ["apps.core.routing.DatabaseRouter"]

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "en-in"
TIME_ZONE = "Asia/Kolkata"
USE_I18N = True
USE_TZ = True

STATIC_URL = "/static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
MEDIA_ROOT = Path(env("MEDIA_ROOT", str(BASE_DIR / "media")))
FILE_UPLOAD_MAX_MEMORY_SIZE = 5 * 1024 * 1024
STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {
        "BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"
        if DEBUG
        else "whitenoise.storage.CompressedManifestStaticFilesStorage"
    },
}

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [
        "apps.core.authentication.ExpiringTokenAuthentication",
        "apps.core.authentication.OrgSessionAuthentication",
    ],
    "DEFAULT_PERMISSION_CLASSES": ["apps.core.permissions.ModelPermissions"],
    "DEFAULT_FILTER_BACKENDS": [
        "django_filters.rest_framework.DjangoFilterBackend",
        # Search ranks exact code / name matches first (apps/core/filters.py).
        "apps.core.filters.RankedSearchFilter",
        "apps.core.filters.RankedOrderingFilter",
        # Excel-style column filters and heading sort for views that declare grid_columns (apps/core/grid.py).
        "apps.core.grid.GridFilter",
    ],
    "DEFAULT_PAGINATION_CLASS": "apps.core.pagination.Pagination",
    "PAGE_SIZE": 50,
    "EXCEPTION_HANDLER": "apps.core.exceptions.exception_handler",
    "DEFAULT_THROTTLE_RATES": {"login": env("LOGIN_RATE", "20/min"), "login_user": env("LOGIN_USER_RATE", "8/min")},
}

# A sign-in lasts this many hours (0 = never expires).
AUTH_TOKEN_HOURS = int(env("AUTH_TOKEN_HOURS", "12"))
# The phone app stays signed in longer than the website: 30 days. The phone itself is locked by its owner, and
# a password change or a switched-off user still ends the app's sign-in at once.
APP_AUTH_TOKEN_HOURS = int(env("APP_AUTH_TOKEN_HOURS", str(30 * 24)))

# Which request header holds the visitor's own address (apps/core/audit.py client_ip(): the audit log and the
# office-network login rule). The backend is only reached through the frontend's nginx, which REPLACES
# X-Forwarded-For with the address that connected to it, so its first value can't be faked by the browser.
# When something else sits in front of nginx (on hitech.varintel.ai: Cloudflare's tunnel, so nginx only ever sees
# the tunnel), set CLIENT_IP_HEADER=CF-Connecting-IP: Cloudflare writes that header itself. Only name a header that
# the proxy in front always sets; any other can be typed in by whoever sends the request.
CLIENT_IP_HEADER = env("CLIENT_IP_HEADER", "X-Forwarded-For")

# Behind HTTPS (set SECURE_HTTPS=1 on the server once the site has a certificate).
if env_bool("SECURE_HTTPS", False):
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
    SESSION_COOKIE_SECURE = True
    CSRF_COOKIE_SECURE = True
    SECURE_HSTS_SECONDS = 31536000
    SECURE_SSL_REDIRECT = env_bool("SECURE_SSL_REDIRECT", False)

# The Android app (Capacitor) loads its screens from https://localhost on the phone and calls this server from there.
CORS_ALLOWED_ORIGINS = env_list("CORS_ALLOWED_ORIGINS", "http://localhost:5173,https://localhost,capacitor://localhost")
# The app sends the chosen company in X-Company; browsers only let it through when the server allows that header.
CORS_ALLOW_HEADERS = (*default_cors_headers, "x-company")
# Lets the app read a PDF's file name when it downloads one.
CORS_EXPOSE_HEADERS = ["Content-Disposition"]

# Android app versions (see GET /api/app/version/). An app older than APP_MIN_VERSION is asked to update
# before it can be used; one older than APP_LATEST_VERSION only gets a gentle note.
APP_MIN_VERSION = env("APP_MIN_VERSION", "1.0.0")
APP_LATEST_VERSION = env("APP_LATEST_VERSION", "1.0.0")

# Email: console in development; set EMAIL_BACKEND/EMAIL_HOST etc. for real delivery.
EMAIL_BACKEND = env("EMAIL_BACKEND", "django.core.mail.backends.console.EmailBackend")
EMAIL_HOST = env("EMAIL_HOST", "")
EMAIL_PORT = int(env("EMAIL_PORT", "587"))
EMAIL_HOST_USER = env("EMAIL_HOST_USER", "")
EMAIL_HOST_PASSWORD = env("EMAIL_HOST_PASSWORD", "")
EMAIL_USE_TLS = env_bool("EMAIL_USE_TLS", True)
DEFAULT_FROM_EMAIL = env("DEFAULT_FROM_EMAIL", "billing@example.com")
# Warning emails (low stock, bills stuck without an e-invoice) go to the company's own address and to these, e.g. the
# people who support the software. Comma separated.
ALERT_EMAILS = [e.strip() for e in env("ALERT_EMAILS", "").split(",") if e.strip()]

# Automation (see apps/gst/management/commands/run_automation.py)
EINVOICE_PROVIDER = env("EINVOICE_PROVIDER", "mock")
EINVOICE_MAX_ATTEMPTS = int(env("EINVOICE_MAX_ATTEMPTS", "5"))
# A posted sales invoice waits this long for its transport details (step 2 on the invoice page) before the
# worker makes its IRN on its own. "Generate IRN" on the page does it at once. 0 = no wait.
EINVOICE_HOLD_MINUTES = int(env("EINVOICE_HOLD_MINUTES", "30"))
# Sandbox.co.in (EINVOICE_PROVIDER=sandbox). Keys stay in the server's .env only.
SANDBOX_BASE_URL = env("SANDBOX_BASE_URL", "https://test-api.sandbox.co.in")
SANDBOX_API_KEY = env("SANDBOX_API_KEY", "")
SANDBOX_API_SECRET = env("SANDBOX_API_SECRET", "")
SANDBOX_AUTH_VERSION = env("SANDBOX_AUTH_VERSION", "1.0")
SANDBOX_IRP_USERNAME = env("SANDBOX_IRP_USERNAME", "")  # the taxpayer's e-invoice portal API user
SANDBOX_IRP_PASSWORD = env("SANDBOX_IRP_PASSWORD", "")
# One portal API user per GSTIN when a plant is registered separately:
# {"06AAAAA0000A1Z5": {"username": "...", "password": "..."}}. A GSTIN not listed uses the pair above.
SANDBOX_IRP_CREDENTIALS = json.loads(env("SANDBOX_IRP_CREDENTIALS", "") or "{}")
# The GSTIN the main login above belongs to. Set it once a second GSTIN exists: other GSTINs without their own login
# are then reported as "login missing" instead of trying the main login. Empty = the main login is used for all.
SANDBOX_IRP_GSTIN = env("SANDBOX_IRP_GSTIN", "").strip().upper()
SANDBOX_TIMEOUT = int(env("SANDBOX_TIMEOUT", "30"))
AUTO_EMAIL_INVOICES = env_bool("AUTO_EMAIL_INVOICES", True)

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {"console": {"class": "logging.StreamHandler"}},
    "root": {"handlers": ["console"], "level": env("LOG_LEVEL", "INFO")},
}
