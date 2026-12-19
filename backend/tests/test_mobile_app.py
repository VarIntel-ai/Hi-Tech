"""What the Android app needs from the server: requests from the app's origin, and the version check."""

from datetime import timedelta

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core.models import SessionToken

APP_ORIGIN = "https://localhost"


class AppVersionTests(TestCase):
    def test_version_needs_no_login(self):
        res = APIClient().get("/api/app/version/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(set(res.json()), {"min_version", "latest_version"})

    @override_settings(APP_MIN_VERSION="1.2.0", APP_LATEST_VERSION="1.4.1")
    def test_version_comes_from_settings(self):
        self.assertEqual(APIClient().get("/api/app/version/").json(), {"min_version": "1.2.0", "latest_version": "1.4.1"})


class AppCorsTests(TestCase):
    def test_app_origin_may_send_company_header(self):
        # The phone asks first (a "preflight") whether it may send the token and company headers.
        res = APIClient().options(
            "/api/auth/me/",
            HTTP_ORIGIN=APP_ORIGIN,
            HTTP_ACCESS_CONTROL_REQUEST_METHOD="GET",
            HTTP_ACCESS_CONTROL_REQUEST_HEADERS="authorization,x-company",
        )
        self.assertEqual(res.headers.get("Access-Control-Allow-Origin"), APP_ORIGIN)
        allowed = res.headers.get("Access-Control-Allow-Headers", "").lower()
        self.assertIn("x-company", allowed)
        self.assertIn("authorization", allowed)

    def test_unknown_origin_is_not_allowed(self):
        res = APIClient().get("/api/app/version/", HTTP_ORIGIN="https://evil.example.com")
        self.assertNotIn("Access-Control-Allow-Origin", res.headers)


class SignInPerDeviceTests(TestCase):
    """The phone app and the website each have their own sign-in: signing out on one leaves the other signed in."""

    PASSWORD = "Zinc-Tank-77"

    def setUp(self):
        cache.clear()
        self.user = get_user_model().objects.create_user("meena", password=self.PASSWORD)

    def _login(self, device=None):
        body = {"username": "meena", "password": self.PASSWORD, **({"device": device} if device else {})}
        res = APIClient().post("/api/auth/login/", body, format="json")
        self.assertEqual(res.status_code, 200, res.content)
        return res.json()["token"]

    def _client(self, token):
        c = APIClient()
        c.credentials(HTTP_AUTHORIZATION=f"Token {token}")
        return c

    def test_phone_and_website_sign_in_separately(self):
        web, app = self._login(), self._login("app")
        self.assertNotEqual(web, app)
        self.assertEqual(SessionToken.objects.get(key=app).device, "app")
        self.assertEqual(self._login(), web)  # signing in again on the website keeps its sign-in

        self.assertEqual(self._client(app).post("/api/auth/logout/").status_code, 204)
        self.assertEqual(self._client(app).get("/api/auth/me/").status_code, 401)
        self.assertEqual(self._client(web).get("/api/auth/me/").status_code, 200)  # website still signed in

        app = self._login("app")
        self.assertEqual(self._client(web).post("/api/auth/logout/").status_code, 204)
        self.assertEqual(self._client(app).get("/api/auth/me/").status_code, 200)  # phone still signed in

    def test_app_sign_in_lasts_30_days_website_12_hours(self):
        web, app = self._login(), self._login("app")
        SessionToken.objects.filter(key__in=[web, app]).update(created=timezone.now() - timedelta(days=29))
        self.assertEqual(self._client(web).get("/api/auth/me/").status_code, 401)  # website: over 12 hours
        self.assertEqual(self._client(app).get("/api/auth/me/").status_code, 200)  # phone: still inside 30 days
        SessionToken.objects.filter(key=app).update(created=timezone.now() - timedelta(days=31))
        self.assertEqual(self._client(app).get("/api/auth/me/").status_code, 401)

    def test_unknown_device_counts_as_website(self):
        self.assertEqual(SessionToken.objects.get(key=self._login("tv")).device, "web")

    def test_password_change_signs_out_everywhere_else(self):
        web, app = self._login(), self._login("app")
        res = self._client(app).post("/api/auth/change-password/", {"old_password": self.PASSWORD, "new_password": "Nickel-Bath-42"}, format="json")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(self._client(web).get("/api/auth/me/").status_code, 401)
        fresh = res.json()["token"]
        self.assertEqual(SessionToken.objects.get(key=fresh).device, "app")  # the phone that changed it stays in
        self.assertEqual(self._client(fresh).get("/api/auth/me/").status_code, 200)
