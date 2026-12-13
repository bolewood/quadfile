"""Tests for the add-only data-quality flag backfill."""

from __future__ import annotations

import os
import sys
import unittest
from unittest import mock
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from backfill_quality_flags import plan_backfill  # noqa: E402


def _canonical(keys: list[str], producer: str = "tier1_xlsx") -> dict:
    return {
        "producer": producer,
        "stats": {"schema_fields_populated": len(keys)},
        "values": {k: {"value": "1"} for k in keys},
    }


class PlanBackfillTests(unittest.TestCase):
    def test_flags_low_field_and_single_section_documents(self):
        docs = [
            {"id": "few", "school_id": "a", "cds_year": "2024-25", "data_quality_flag": None},
            {"id": "section-a", "school_id": "regent", "cds_year": "2020-21", "data_quality_flag": None},
            {"id": "full", "school_id": "b", "cds_year": "2024-25", "data_quality_flag": None},
        ]
        canonical = {
            "few": _canonical([f"C.{100 + i}" for i in range(10)]),
            "section-a": _canonical([f"A.{100 + i}" for i in range(32)], "tier4_docling"),
            "full": _canonical(
                [f"{s}.{100 + i}" for s in "ABCDEFGHIJ" for i in range(30)], "tier4_docling"
            ),
        }
        planned = {row["document_id"]: row["flag"] for row in plan_backfill(docs, canonical)}
        self.assertEqual(planned, {"few": "low_coverage", "section-a": "low_coverage"})

    def test_never_touches_existing_flags_or_missing_canonicals(self):
        docs = [
            {"id": "wrong", "data_quality_flag": "wrong_file"},
            {"id": "already", "data_quality_flag": "low_coverage"},
            {"id": "no-canonical", "data_quality_flag": None},
        ]
        canonical = {
            "wrong": _canonical([]),
            "already": _canonical([]),
        }
        self.assertEqual(plan_backfill(docs, canonical), [])

    def test_does_not_retroactively_apply_swallow_or_sparse_rules(self):
        docs = [
            {"id": "swallow", "data_quality_flag": None},
            {"id": "sparse-long", "data_quality_flag": None},
        ]
        full_keys = [f"{s}.{100 + i}" for s in "ABCDEFGHIJ" for i in range(40)]
        swallow = _canonical(full_keys, "tier4_docling")
        swallow["values"]["H.1501"] = {"value": "x" * 5001 + " INSTRUCTIONALFACULTYANDCLASSSIZE"}
        sparse = _canonical([f"{s}.{100 + i}" for s in "BCD" for i in range(25)], "tier4_docling")
        sparse["stats"]["page_count"] = 40
        self.assertEqual(plan_backfill(docs, {"swallow": swallow, "sparse-long": sparse}), [])

    def test_zero_fields_with_no_file_to_look_at_is_low_coverage(self):
        docs = [{"id": "empty", "data_quality_flag": None}]
        planned = plan_backfill(docs, {"empty": _canonical([])})
        self.assertEqual(planned[0]["flag"], "low_coverage")


    def test_judges_the_served_set_when_companions_are_given(self):
        """#437: a Tier 4 base under 25 fields whose overlay of the same file serves hundreds is not flagged."""
        docs = [{"id": "overlay-served", "data_quality_flag": None}, {"id": "thin", "data_quality_flag": None}]
        base = {**_canonical([f"A.{100 + i}" for i in range(10)], "tier4_docling"),
                "id": "base1", "schema_version": "2025-26", "source_sha256": "s" * 64}
        overlay = {"id": "ov", "kind": "cleaned", "producer": "tier2_template_overlay", "producer_version": "0.7.0",
                   "schema_version": "2025-26", "created_at": "2026-11-20T00:00:00+00:00",
                   "notes": {"source_sha256": "s" * 64, "held": False, "values": {
                       f"{s}.{200 + i}": {"value": "3", "emission_class": "numeric"} for s in "ABCDEFGH" for i in range(30)}}}
        canonical = {"overlay-served": base, "thin": dict(base)}
        with mock.patch.dict(os.environ, {"OVERLAY_SERVE_CLASSES": ""}):
            self.assertEqual(len(plan_backfill(docs, canonical)), 2)
            planned = plan_backfill(docs, canonical, {"overlay-served": [overlay]})
        self.assertEqual([row["document_id"] for row in planned], ["thin"])

    def test_a_fallback_matched_by_markdown_needs_the_markdown(self):
        docs = [{"id": "d", "data_quality_flag": None}]
        base = {**_canonical([f"A.{100 + i}" for i in range(10)], "tier4_docling"),
                "id": "base1", "schema_version": "2025-26", "producer_version": "0.3.43"}
        fallback = {"id": "fb", "kind": "cleaned", "producer": "tier4_llm_fallback", "producer_version": "0.1.0",
                    "schema_version": "2025-26", "created_at": "2026-11-20T00:00:00+00:00",
                    "notes": {"schema_version": "2025-26", "cleaner_version": "0.3.43",
                              "markdown_sha256": __import__("hashlib").sha256(b"# md").hexdigest(),
                              "values": {f"{s}.{300 + i}": {"value": "4"} for s in "BCDEFGH" for i in range(30)}}}
        self.assertEqual(len(plan_backfill(docs, {"d": base}, {"d": [fallback]})), 1)   # no markdown: cannot match
        self.assertEqual(plan_backfill(docs, {"d": {**base, "markdown": "# md"}}, {"d": [fallback]}), [])

if __name__ == "__main__":
    unittest.main()
