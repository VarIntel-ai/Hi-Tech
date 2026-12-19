"""Column filters and heading sort on the users list; it pages only when the grid asks (apps/core/grid.py)."""
from tests import test_users


class UserGridTests(test_users.UserAdminTests):
    def test_user_filters_sort_and_paging(self):
        self._ok(self._new(), 201)
        self.assertIsInstance(self._ok(self.client.get("/api/users/")), list)   # pickers: every user, no pages
        page = self._ok(self.client.get("/api/users/", {"page": 1, "page_size": 25}))
        self.assertGreaterEqual(page["count"], 3)

        def names(**params):
            return [u["username"] for u in self._ok(self.client.get("/api/users/", {"page_size": 25, **params}))["results"]]

        self.assertEqual(names(f_person="ravi"), ["ravi.k"])
        clerks = names(f_roles="billing clerk")
        self.assertIn("ravi.k", clerks)
        self.assertNotIn("office", clerks)
        self.assertIn("ravi.k", names(f_status="yes"))
        self.assertNotIn("ravi.k", names(f_status="no"))
        self.assertEqual(names(f_last_login_from="2000-01-01", f_person="ravi"), [])
        everyone = names(sort="person")
        self.assertEqual(names(sort="-person"), list(reversed(everyone)))


for _name in dir(test_users.UserAdminTests):
    if _name.startswith("test_") and _name not in UserGridTests.__dict__:
        setattr(UserGridTests, _name, None)
