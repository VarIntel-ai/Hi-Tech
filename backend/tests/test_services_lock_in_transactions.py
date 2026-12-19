"""Every service a screen calls that locks rows (select_for_update) runs in a transaction.

Django's TestCase wraps each test in a transaction, so a service that lost its @transaction.atomic still passes every
other test but fails on the server ("select_for_update cannot be used outside of a transaction"). That happened to
purchase order authorisation when a helper was added between the decorator and the function.
"""

import importlib
import inspect
import pkgutil

from django.test import SimpleTestCase

import apps


def _service_modules():
    for info in pkgutil.walk_packages(apps.__path__, "apps."):
        name = info.name
        if name.endswith(".services") or name.endswith(".buying"):
            yield importlib.import_module(name)


class ServicesLockInTransactionsTests(SimpleTestCase):
    def test_public_services_that_lock_rows_are_atomic(self):
        missing = []
        for module in _service_modules():
            for name, fn in inspect.getmembers(module, inspect.isfunction):
                if name.startswith("_") or fn.__module__ != module.__name__:
                    continue
                source = inspect.getsource(inspect.unwrap(fn))
                if "select_for_update" in source and not hasattr(fn, "__wrapped__") and "transaction.atomic" not in source:
                    missing.append(f"{module.__name__}.{name}")
        self.assertEqual(missing, [], "lock rows without @transaction.atomic")
