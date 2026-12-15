"""Gate entry copies and the photo tray: one file is held once, an attached photo never returns to the tray."""

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings

from apps.gate.models import GateCopy, GateEntry

from .test_gate import GateFlowTests

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


def png(name, salt=b""):
    return SimpleUploadedFile(name, PNG + salt, content_type="image/png")


@override_settings(MEDIA_ROOT="/tmp/erp-test-media")
class GateCopyTests(GateFlowTests):
    def _up(self, *files, entry=None):
        data = {"files": list(files)}
        if entry:
            data["entry"] = entry
        return self.client.post("/api/gate/copies/", data, format="multipart")

    def test_upload_to_entry_and_tray(self):
        e = self._gate_entry()
        r = self._up(png("challan.png", b"a"), entry=e["id"])
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual([c["name"] for c in self.client.get(f"/api/gate/copies/?entry={e['id']}").data], ["challan.png"])
        self._up(png("tray.png", b"b"))
        self.assertEqual([c["name"] for c in self.client.get("/api/gate/copies/?tray=1").data], ["tray.png"])
        self.assertTrue(self.client.get(f"/api/gate/entries/{e['id']}/").data["has_bill_copy"])

    def test_same_file_is_refused(self):
        e = self._gate_entry()
        self._up(png("one.png", b"x"), entry=e["id"])
        r = self._up(png("again.png", b"x"))
        self.assertEqual(r.data["added"], [])
        self.assertIn(e["number"], r.data["refused"][0]["reason"])
        self._up(png("tray.png", b"y"))
        r = self._up(png("tray-again.png", b"y"), entry=e["id"])
        self.assertIn("photo tray", r.data["refused"][0]["reason"])
        self.assertEqual(GateCopy.objects.count(), 2)

    def test_attached_photo_leaves_tray_for_good(self):
        e1, e2 = self._gate_entry(), self._gate_entry(challan_no="2147")
        cid = self._up(png("p.png", b"z")).data["added"][0]["id"]
        r = self.client.post(f"/api/gate/copies/{cid}/attach/", {"entry": e1["id"]}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(self.client.get("/api/gate/copies/?tray=1").data, [])
        r = self.client.post(f"/api/gate/copies/{cid}/attach/", {"entry": e2["id"]}, format="json")
        self.assertEqual(r.status_code, 400)
        # even after the entry is cancelled it stays with it, and cannot be deleted
        GateEntry.objects.filter(pk=e1["id"]).update(status=GateEntry.Status.CANCELLED)
        self.assertEqual(self.client.get("/api/gate/copies/?tray=1").data, [])
        self.assertEqual(self.client.delete(f"/api/gate/copies/{cid}/").status_code, 400)

    def test_wrong_type_refused_and_cancelled_entry_closed(self):
        e = self._gate_entry()
        r = self._up(SimpleUploadedFile("a.exe", b"MZ"))
        self.assertIn("PDF, JPG or PNG", r.data["refused"][0]["reason"])
        GateEntry.objects.filter(pk=e["id"]).update(status=GateEntry.Status.CANCELLED)
        self.assertEqual(self._up(png("c.png", b"c"), entry=e["id"]).status_code, 400)

    def test_old_bill_copy_upload_is_closed(self):
        e = self._gate_entry()
        r = self.client.post(f"/api/gate/entries/{e['id']}/bill-copy/", {"file": png("b.png", b"q")}, format="multipart")
        self.assertEqual(r.status_code, 400)

    def test_move_bill_copies_migration(self):
        import importlib

        from django.apps import apps as live_apps
        from django.core.files.base import ContentFile

        forwards = importlib.import_module("apps.gate.migrations.0005_move_bill_copies").forwards
        e1, e2, e3 = self._gate_entry(), self._gate_entry(challan_no="2147"), self._gate_entry(challan_no="2148")
        a, b = GateEntry.objects.get(pk=e1["id"]), GateEntry.objects.get(pk=e2["id"])
        a.bill_copy.save("old-a.png", ContentFile(PNG + b"same")); b.bill_copy.save("old-b.png", ContentFile(PNG + b"same"))
        GateEntry.objects.filter(pk=e3["id"]).update(bill_copy="gate/bill-copies/missing.png")
        forwards(live_apps, None)
        a.refresh_from_db(); b.refresh_from_db()
        copy = GateCopy.objects.get()
        self.assertEqual(copy.entry_id, a.pk)
        self.assertEqual(a.bill_copy.name, "")  # the copy alone owns the file now
        self.assertTrue(b.bill_copy.name)  # duplicate kept as a read-only older copy, not lost
        self.assertTrue(self.client.get(f"/api/gate/entries/{b.pk}/").data["has_legacy_bill_copy"])
        self.assertEqual(self.client.get(f"/api/gate/entries/{b.pk}/bill-copy/").status_code, 200)
        self.assertEqual(GateEntry.objects.get(pk=e3["id"]).bill_copy.name, "gate/bill-copies/missing.png")

    def test_lost_upload_race_is_refused_and_file_removed(self):
        from unittest import mock

        from django.db import IntegrityError

        stored = []

        def racing_save(obj, *a, **k):
            stored.append(obj.file.name)
            raise IntegrityError("duplicate key value violates unique constraint")

        with mock.patch.object(GateCopy, "save", racing_save):
            r = self._up(png("race.png", b"r"))
        self.assertEqual(r.data["added"], [])
        self.assertIn("already", r.data["refused"][0]["reason"])
        storage = GateCopy._meta.get_field("file").storage
        self.assertFalse(storage.exists(stored[0]))

    def test_older_bill_copy_still_blocks_reupload_after_its_twin_is_deleted(self):
        import importlib

        from django.apps import apps as live_apps
        from django.core.files.base import ContentFile

        forwards = importlib.import_module("apps.gate.migrations.0005_move_bill_copies").forwards
        e1, e2 = self._gate_entry(), self._gate_entry(challan_no="2149")
        content = PNG + b"twin"
        for pk, name in ((e1["id"], "t1.png"), (e2["id"], "t2.png")):
            GateEntry.objects.get(pk=pk).bill_copy.save(name, ContentFile(content))
        forwards(live_apps, None)
        copy = GateCopy.objects.get()
        self.assertEqual(self.client.delete(f"/api/gate/copies/{copy.pk}/").status_code, 204)
        r = self._up(SimpleUploadedFile("again.png", content, content_type="image/png"))
        self.assertEqual(r.data["added"], [])
        self.assertIn("older bill copy of gate entry", r.data["refused"][0]["reason"])

    def test_delete_refused_if_photo_was_attached_meanwhile(self):
        from unittest import mock

        from apps.gate import copies as views

        e = self._gate_entry()
        cid = self._up(png("m.png", b"m")).data["added"][0]["id"]
        real = views.get_object_or_404
        calls = []

        def interleave(*a, **k):
            calls.append(1)
            if len(calls) == 2:  # between the first read (tray) and the lock, someone attaches it
                GateCopy.objects.filter(pk=cid).update(entry_id=e["id"])
            return real(*a, **k)

        with mock.patch.object(views, "get_object_or_404", interleave):
            r = self.client.delete(f"/api/gate/copies/{cid}/")
        self.assertEqual(r.status_code, 400)
        # refused and nothing deleted (the simulated attach ran inside the refused transaction, so it rolled back too)
        self.assertTrue(GateCopy.objects.filter(pk=cid).exists())
