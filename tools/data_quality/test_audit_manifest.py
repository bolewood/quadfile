"""audit_manifest judges a Tier 4 base on the served set (#437)."""

from __future__ import annotations

import os
import unittest
from pathlib import Path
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


TEMPLATES = Path(__file__).resolve().parents[2] / "schemas" / "templates"


class _Table:
    """Rows of one table; applies the filters an update or select carries."""

    def __init__(self, rows):
        self.rows, self.tests, self.values = rows, [], None

    def select(self, *_):
        return self

    def order(self, *_, **__):
        return self

    def range(self, *_):
        return self

    def limit(self, *_):
        return self

    def eq(self, column, value):
        self.tests.append(lambda row: row.get(column) == value)
        return self

    def in_(self, column, values):
        self.tests.append(lambda row: row.get(column) in values)
        return self

    def is_(self, column, value):
        assert value == "null"
        self.tests.append(lambda row: row.get(column) is None)
        return self

    def update(self, values):
        self.values = values
        return self

    def execute(self):
        rows = [row for row in self.rows if all(test(row) for test in self.tests)]
        for row in rows:
            if self.values is not None:
                row.update(self.values)
        return SimpleNamespace(data=rows)


class _Database:
    """Documents with one zero-field canonical artifact each."""

    def __init__(self, flags: dict[str, str | None], files: dict[str, bytes]):
        self.documents = [
            {"id": i, "school_id": i, "school_name": i, "cds_year": "2025-26", "extraction_status": "extracted",
             "detected_year": None, "data_quality_flag": flag}
            for i, flag in flags.items()
        ]
        self.artifacts = []
        for i in flags:
            self.artifacts.append({"id": f"c-{i}", "document_id": i, "kind": "canonical", "producer": "tier2_acroform",
                                   "notes": {"stats": {"schema_fields_populated": 0}, "values": {}}})
            self.artifacts.append({"id": f"s-{i}", "document_id": i, "kind": "source", "storage_path": i,
                                   "sha256": SHA, "created_at": "2026-01-01T00:00:00+00:00"})
        self.files = files
        self.storage = SimpleNamespace(from_=lambda _bucket: SimpleNamespace(download=lambda path: self.files[path]))

    def table(self, name):
        return _Table(self.documents if name == "cds_documents" else self.artifacts)

    def flags(self):
        return {d["id"]: d["data_quality_flag"] for d in self.documents}


class Write(unittest.TestCase):
    BLANK = (TEMPLATES / "cds_2025-26_template.pdf").read_bytes()

    def run_write(self, database):
        env = {"SUPABASE_URL": "http://x", "SUPABASE_SERVICE_ROLE_KEY": "k"}
        with mock.patch.dict(os.environ, env), \
                mock.patch.object(audit_manifest, "create_client", return_value=database), \
                mock.patch.object(audit_manifest, "time", SimpleNamespace(sleep=lambda _s: None)), \
                mock.patch("sys.argv", ["audit_manifest.py", "--write", "--env", os.devnull]):
            audit_manifest.main()
        return database.flags()

    def test_a_flag_already_set_is_never_changed(self):
        flags = {"a": "blank_template", "b": "wrong_file", "c": "low_coverage", "d": "operator_hold"}
        files = {"a": self.BLANK, "b": self.BLANK, "c": self.BLANK, "d": b"%PDF broken"}
        database = _Database(dict(flags), files)
        database.files = mock.MagicMock()
        self.assertEqual(self.run_write(database), flags)
        database.files.__getitem__.assert_not_called()

    def test_an_unflagged_document_is_judged_from_its_file(self):
        database = _Database({"blank": None, "other": None, "gone": None},
                             {"blank": self.BLANK, "other": b"<html></html>"})
        self.assertEqual(self.run_write(database),
                         {"blank": "blank_template", "other": "low_coverage", "gone": None})


if __name__ == "__main__":
    unittest.main()
