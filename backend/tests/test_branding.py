"""The group's name and logo in the header (GET/PUT /api/branding/, GET /api/branding/logo/)."""

import shutil
import struct
import tempfile
import zlib
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from django.db import IntegrityError, transaction

from apps.core.models import AuditLog, Branding, Company

URL = "/api/branding/"
MEDIA = tempfile.mkdtemp()


def png():
    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)

    raw = b"".join(b"\x00" + bytes([14, 111, 106] * 4) for _ in range(4))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 4, 4, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


@override_settings(MEDIA_ROOT=MEDIA)
class BrandingTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", stdout=StringIO())
        cls.company = Company.objects.get(code="HT1")
        cls.admin = get_user_model().objects.get(username="admin")
        cls.clerk = get_user_model().objects.get(username="billing")

    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        shutil.rmtree(MEDIA, ignore_errors=True)

    def client_for(self, user=None):
        client = APIClient()
        if user:
            client.force_authenticate(user)
            client.credentials(HTTP_X_COMPANY=str(self.company.pk))
        return client

    def test_anyone_reads_it_even_signed_out(self):
        res = self.client_for().get(URL)
        self.assertEqual(res.status_code, 200)
        # "organisation": the organisation of the address (TenantMiddleware); none when the request skips it.
        self.assertEqual({k: res.data[k] for k in ("name", "logo")}, {"name": "", "logo": None})
        self.assertIn("organisation", res.data)
        self.assertEqual(self.client_for().get(URL + "logo/").status_code, 404)

    def test_admin_sets_name_and_logo_and_it_is_served_as_a_picture(self):
        res = self.client_for(self.admin).put(
            URL, {"name": "  Hi-Tech Group ", "logo": SimpleUploadedFile("my logo.png", png(), "image/png")}, format="multipart")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["name"], "Hi-Tech Group")
        self.assertTrue(res.data["logo"].startswith("/api/branding/logo/?v="))
        self.assertEqual(Branding.objects.count(), 1)
        self.assertTrue(AuditLog.objects.filter(model="core.Branding").exists())
        pic = self.client_for().get(URL + "logo/")
        self.assertEqual(pic.status_code, 200)
        self.assertEqual(pic["Content-Type"], "image/png")
        self.assertEqual(pic["X-Content-Type-Options"], "nosniff")
        self.assertEqual(b"".join(pic.streaming_content), png())

    def test_a_new_logo_replaces_the_old_file_and_remove_clears_it(self):
        admin = self.client_for(self.admin)
        with self.captureOnCommitCallbacks(execute=True):
            admin.put(URL, {"logo": SimpleUploadedFile("a.png", png())}, format="multipart")
        first = Branding.get().logo.name
        storage = Branding.get().logo.storage
        with self.captureOnCommitCallbacks(execute=True):
            admin.put(URL, {"logo": SimpleUploadedFile("b.png", png())}, format="multipart")
        second = Branding.get().logo.name
        self.assertNotEqual(first, second)
        self.assertNotEqual(self.client_for().get(URL).data["logo"].split("v=")[1], first.rsplit("/", 1)[-1])
        self.assertFalse(storage.exists(first))
        self.assertTrue(storage.exists(second))
        with self.captureOnCommitCallbacks(execute=True):
            res = admin.put(URL, {"remove_logo": "1"}, format="multipart")
        self.assertIsNone(res.data["logo"])
        self.assertFalse(storage.exists(second))
        self.assertEqual(self.client_for().get(URL + "logo/").status_code, 404)

    def test_svg_html_and_big_files_are_refused(self):
        admin = self.client_for(self.admin)
        for name, body in [("x.svg", b"<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>"),
                           ("x.png", b"<html><script>alert(1)</script></html>"),
                           ("big.png", png() + b"\0" * (1024 * 1024))]:
            res = admin.put(URL, {"logo": SimpleUploadedFile(name, body)}, format="multipart")
            self.assertEqual(res.status_code, 400, name)
        self.assertFalse(Branding.get().logo)

    def test_only_who_may_change_company_settings_can_change_it(self):
        self.assertEqual(self.client_for().put(URL, {"name": "X"}, format="multipart").status_code, 401)
        self.assertEqual(self.client_for(self.clerk).put(URL, {"name": "X"}, format="multipart").status_code, 403)
        self.assertEqual(Branding.get().name, "")

    def test_there_is_only_ever_one_row_and_each_save_lands_on_it(self):
        admin = self.client_for(self.admin)
        admin.put(URL, {"name": "First"}, format="multipart")
        admin.put(URL, {"name": "Second"}, format="multipart")
        self.assertEqual(Branding.objects.count(), 1)
        self.assertEqual(self.client_for().get(URL).data["name"], "Second")
        with self.assertRaises(IntegrityError), transaction.atomic():
            Branding.objects.create(pk=2, name="Another")

    def test_every_new_logo_gets_a_new_address(self):
        admin = self.client_for(self.admin)
        seen = []
        for step in ["a", "b", "c", "remove", "d"]:
            with self.captureOnCommitCallbacks(execute=True):
                if step == "remove":
                    admin.put(URL, {"remove_logo": "1"}, format="multipart")
                    continue
                url = admin.put(URL, {"logo": SimpleUploadedFile(f"{step}.png", png())}, format="multipart").data["logo"]
            self.assertNotIn(url, seen)
            seen.append(url)
