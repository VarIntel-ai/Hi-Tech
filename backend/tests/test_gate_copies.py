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
