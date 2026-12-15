"""The gate entries a receipt may still be made against (?pending=true), as the old program's vsPendingGE pick list:
no live receipt yet (a saved draft is enough), only the user's own parties, oldest first."""
from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from rest_framework.test import APIClient

from apps.accounts.models import AccountGroup
from apps.core.models import CompanyMembership
from tests.test_gate import GateFlowTests


class PendingGateEntryTests(GateFlowTests):
    def setUp(self):
        super().setUp()
        self.new = self._gate_entry(challan_no="P-NEW", entry_at="2026-06-14T10:00:00+05:30")
        self.old = self._gate_entry(challan_no="P-OLD", entry_at="2026-06-10T10:00:00+05:30")
        self.mid = self._gate_entry(challan_no="P-MID", entry_at="2026-06-12T10:00:00+05:30")

    def _pending(self, client=None):
        res = (client or self.client).get("/api/gate/entries/", {"pending": "true", "entry_type": "JOB"})
        self.assertEqual(res.status_code, 200, res.data)
        return [r["challan_no"] for r in res.data["results"]]

    def test_oldest_first_and_saved_receipt_leaves_the_list(self):
        self.assertEqual(self._pending(), ["P-OLD", "P-MID", "P-NEW"])
        self._receipt(self.mid)  # saved, not yet authorised
        self.assertEqual(self._pending(), ["P-OLD", "P-NEW"])
        # The full gate list still shows it, waiting for authorisation
        self.assertIn("P-MID", [r["challan_no"] for r in self.client.get("/api/gate/entries/").data["results"]])

    def test_only_the_users_own_parties(self):
        company = self.party.company
        user = get_user_model().objects.create_user("gateclerk", password="x-test-only-1")
        user.user_permissions.add(Permission.objects.get(codename="view_gateentry"))
        m = CompanyMembership.objects.create(user=user, company=company, is_default=True)
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_COMPANY=str(company.pk))
        self.assertEqual(len(self._pending(client)), 3)  # nothing ticked: every party
        other = AccountGroup.objects.filter(company=company).exclude(pk=self.party.ledger.group_id).first()
        m.account_groups.set([other])
        self.assertEqual(self._pending(client), [])
        m.account_groups.set([self.party.ledger.group_id])
        self.assertEqual(len(self._pending(client)), 3)


# Borrow the gate tests' set-up only: their own tests already run in tests.test_gate.
for _name in dir(GateFlowTests):
    if _name.startswith("test_") and _name not in PendingGateEntryTests.__dict__:
        setattr(PendingGateEntryTests, _name, None)
