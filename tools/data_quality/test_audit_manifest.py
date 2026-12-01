"""audit_manifest judges a Tier 4 base on the served set (#437)."""

from __future__ import annotations

import os
import unittest
from types import SimpleNamespace
from unittest import mock

from tools.data_quality import audit_manifest


class _Query:
    def __init__(self, rows):
        self.rows = rows

    def __getattr__(self, name):
        return lambda *args, **kwargs: self

    def execute(self):
        return SimpleNamespace(data=self.rows)


class _Client:
    def __init__(self, rows):
        self.rows = rows

    def table(self, name):
        return _Query(self.rows)


SHA = "c" * 64


class ServedFieldCount(unittest.TestCase):
    def test_overlay_fields_count_when_versions_are_on_the_row_only(self):
        artifact = {"id": "a1", "document_id": "d1", "producer": "tier4_docling", "producer_version": "0.3.43",
                    "schema_version": "2025-26",
                    "notes": {"source_sha256": SHA, "stats": {"schema_fields_populated": 2},
                              "values": {"A.101": {"value": "x"}, "A.102": {"value": "y"}}}}
        overlay = {"id": "ov", "kind": "cleaned", "producer": "tier2_template_overlay", "producer_version": "0.7.0",
                   "schema_version": "2025-26", "created_at": "2026-11-20T00:00:00+00:00",
                   "notes": {"source_sha256": SHA, "held": False,
                             "values": {f"B.{100 + i}": {"value": "5", "emission_class": "numeric"} for i in range(40)}}}
        with mock.patch.dict(os.environ, {"OVERLAY_SERVE_CLASSES": ""}):
            self.assertEqual(audit_manifest.served_field_count(_Client([overlay]), artifact), 42)
            self.assertEqual(audit_manifest.served_field_count(_Client([]), artifact), 2)


if __name__ == "__main__":
    unittest.main()
