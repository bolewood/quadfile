"""The quality flag judges the served set: base plus LLM fallback plus template overlay (#437)."""

from __future__ import annotations

import hashlib
import json
import os
import unittest
from pathlib import Path
from unittest import mock

from worker import (
    extraction_quality_flag,
    fetch_served_companions,
    served_canonical,
    served_quality_flag,
)

SHA = "a" * 64
OTHER_SHA = "b" * 64
FIXTURE = Path(__file__).resolve().parent / "testdata" / "served_set_uccs_2024_25.json"


def _base(field_ids, *, pages=40, producer="tier4_docling", schema="2025-26", sha=SHA, markdown="# CDS"):
    return {
        "producer": producer,
        "producer_version": "0.3.43",
        "schema_version": schema,
        "source_sha256": sha,
        "markdown": markdown,
        "stats": {"schema_fields_populated": len(field_ids), "page_count": pages},
        "values": {fid: {"value": "12"} for fid in field_ids},
    }


def _overlay(fields, *, sha=SHA, schema="2025-26", held=False, id="ov1"):
    """`fields`: {field_id: emission_class} or {field_id: {emission_class, lane, page_kind}}."""
    values = {}
    for fid, spec in fields.items():
        spec = {"emission_class": spec} if isinstance(spec, str) else dict(spec)
        values[fid] = {"value": "34", **spec}
    return {
        "id": id, "kind": "cleaned", "producer": "tier2_template_overlay", "producer_version": "0.7.0",
        "schema_version": schema, "created_at": "2026-11-20T00:00:00+00:00",
        "notes": {"source_sha256": sha, "held": held, "values": values},
    }


def _fallback(base, field_ids):
    return {
        "id": "fb1", "kind": "cleaned", "producer": "tier4_llm_fallback", "producer_version": "0.1.0",
        "schema_version": base["schema_version"], "created_at": "2026-11-20T00:00:00+00:00",
        "notes": {
            "schema_version": base["schema_version"],
            "markdown_sha256": hashlib.sha256(base["markdown"].encode("utf-8")).hexdigest(),
            "cleaner_version": base["producer_version"],
            "values": {fid: {"value": "56"} for fid in field_ids},
        },
    }


class _Query:
    def __init__(self, rows, log):
        self.rows, self.log = rows, log

    def __getattr__(self, name):
        def call(*args, **kwargs):
            self.log.append((name, args))
            return self
        return call

    def execute(self):
        return mock.Mock(data=self.rows)


class _Client:
    def __init__(self, rows):
        self.rows, self.reads, self.calls = rows, [], []

    def table(self, name):
        self.reads.append(name)
        return _Query(self.rows, self.calls)


THIN = [f"{s}.{100 + i}" for s in "ABCDEF" for i in range(10)]          # 60 fields, all sections
OVERLAY_400 = {f"{s}.{200 + i}": "numeric" for s in "ABCDEFGHIJ" for i in range(40)}


@mock.patch.dict(os.environ, {"OVERLAY_SERVE_CLASSES": ""})              # unset or empty: the default served classes
class ServedQualityFlagTests(unittest.TestCase):
    def test_thin_base_with_served_overlay_is_not_flagged(self):
        base = _base(THIN)
        self.assertEqual(extraction_quality_flag(base), "low_coverage")  # 40 pages, 60 fields: the base alone is flagged
        client = _Client([_overlay(OVERLAY_400)])
        self.assertIsNone(served_quality_flag(client, "d1", base))

    def test_served_count_adds_only_new_fields(self):
        base = _base(THIN)
        overlay = {**{fid: "numeric" for fid in THIN}, **{f"J.{300 + i}": "numeric" for i in range(30)}}
        served = served_canonical("d1", base, [_overlay(overlay)])
        self.assertEqual(served["stats"]["schema_fields_populated"], 90)
        self.assertEqual(served["values"]["A.100"]["value"], "34")      # the overlay wins where both have a value
        self.assertEqual(extraction_quality_flag(served), "low_coverage")  # 90 fields on 40 pages is still thin

    def test_held_overlay_is_not_served_so_the_flag_stays(self):
        client = _Client([_overlay(OVERLAY_400, held=True)])
        self.assertEqual(served_quality_flag(client, "d1", _base(THIN)), "low_coverage")

    def test_overlay_of_another_file_is_not_served(self):
        client = _Client([_overlay(OVERLAY_400, sha=OTHER_SHA)])
        self.assertEqual(served_quality_flag(client, "d1", _base(THIN)), "low_coverage")

    def test_overlay_of_another_schema_year_is_not_served(self):
        client = _Client([_overlay(OVERLAY_400, schema="2024-25")])
        self.assertEqual(served_quality_flag(client, "d1", _base(THIN)), "low_coverage")

    def test_overlay_classes_outside_the_served_set_do_not_count(self):
        client = _Client([_overlay({fid: "free_text" for fid in OVERLAY_400})])
        self.assertEqual(served_quality_flag(client, "d1", _base(THIN)), "low_coverage")

    def test_overlay_switched_off_judges_the_base(self):
        with mock.patch.dict(os.environ, {"OVERLAY_SERVE_CLASSES": "none"}):
            client = _Client([_overlay(OVERLAY_400)])
            self.assertEqual(served_quality_flag(client, "d1", _base(THIN)), "low_coverage")

    def test_matching_llm_fallback_counts(self):
        base = _base([f"C.{100 + i}" for i in range(20)], pages=4)           # 20 fields: under 25
        self.assertEqual(extraction_quality_flag(base), "low_coverage")
        fallback = _fallback(base, [f"{s}.{400 + i}" for s in "ABDEFGH" for i in range(30)])
        self.assertIsNone(served_quality_flag(_Client([fallback]), "d1", base))

    def test_fallback_built_on_other_markdown_does_not_count(self):
        base = _base([f"C.{100 + i}" for i in range(20)], pages=4)
        fallback = _fallback({**base, "markdown": "# another conversion"}, [f"D.{400 + i}" for i in range(200)])
        self.assertEqual(served_quality_flag(_Client([fallback]), "d1", base), "low_coverage")

    def test_the_companion_read_is_this_documents_cleaned_rows(self):
        client = _Client([_overlay(OVERLAY_400)])
        served_quality_flag(client, "d1", _base(THIN))
        self.assertEqual(client.reads, ["cds_artifacts"])
        self.assertIn(("eq", ("document_id", "d1")), client.calls)
        self.assertIn(("eq", ("kind", "cleaned")), client.calls)
        self.assertIn(("in_", ("producer", ["tier4_llm_fallback", "tier2_template_overlay"])), client.calls)

    def test_with_the_overlay_off_overlay_rows_are_not_read(self):
        with mock.patch.dict(os.environ, {"OVERLAY_SERVE_CLASSES": "none"}):
            client = _Client([])
            served_quality_flag(client, "d1", _base(THIN))
        self.assertIn(("in_", ("producer", ["tier4_llm_fallback"])), client.calls)

    def test_fallback_recorded_against_the_stored_base_id_counts(self):
        base = _base([f"C.{100 + i}" for i in range(20)], pages=4)
        fallback = _fallback(base, [f"{s}.{400 + i}" for s in "ABDEFGH" for i in range(30)])
        fallback["notes"]["base_artifact_id"] = "stored-1"
        self.assertIsNone(extraction_quality_flag(served_canonical("d1", base, [fallback], artifact_id="stored-1")))
        # A new result has no id yet, so a fallback built on another base does not merge.
        self.assertEqual(extraction_quality_flag(served_canonical("d1", base, [fallback])), "low_coverage")

    def test_blank_fallback_values_add_nothing(self):
        base = _base([f"C.{100 + i}" for i in range(20)], pages=4)
        fallback = _fallback(base, [f"D.{400 + i}" for i in range(200)])
        for record in fallback["notes"]["values"].values():
            record["value"] = ""
        served = served_canonical("d1", base, [fallback])
        self.assertEqual(served["stats"]["schema_fields_populated"], 20)
        self.assertEqual(extraction_quality_flag(served), "low_coverage")

    def test_missing_base_count_falls_back_to_populated_values(self):
        base = _base(THIN)
        del base["stats"]["schema_fields_populated"]
        served = served_canonical("d1", base, [_overlay({"J.900": "numeric"})])
        self.assertEqual(served["stats"]["schema_fields_populated"], 61)

    def test_a_base_that_passes_reads_nothing(self):
        client = _Client([_overlay(OVERLAY_400)])
        full = _base([f"{s}.{100 + i}" for s in "ABCDEFGHIJ" for i in range(40)])
        self.assertIsNone(served_quality_flag(client, "d1", full))
        self.assertEqual(client.reads, [])

    def test_other_tiers_read_nothing_and_keep_their_flag(self):
        client = _Client([_overlay(OVERLAY_400)])
        tier2 = _base(THIN, producer="tier2_acroform")
        self.assertEqual(served_quality_flag(client, "d1", tier2), "low_coverage")
        self.assertEqual(client.reads, [])
        self.assertEqual(fetch_served_companions(client, "d1", tier2), [])

    def test_blank_base_with_overlay_is_judged_on_the_overlay(self):
        base = _base([], pages=30)
        self.assertEqual(extraction_quality_flag(base), "blank_template")
        self.assertIsNone(served_quality_flag(_Client([_overlay(OVERLAY_400)]), "d1", base))

    def test_real_document_shape_uccs_2024_25(self):
        """Colorado Colorado Springs 2024-25: a 47-page fillable CDS whose Tier 4 base has 42 fields and whose
        overlay serves about 500 more. The base-only rule flags it; the site serves it."""
        shape = json.loads(FIXTURE.read_text())
        markdown = " ".join(
            ["# CDS"]
            + (["C1. First-time, first-year"] if shape["markdown_has_c1_anchor"] else [])
            + (["Submitting SAT scores"] if shape["markdown_has_c9_anchor"] else [])
        )
        base = _base(shape["base_field_ids"], pages=shape["page_count"], schema=shape["schema_version"], markdown=markdown)
        overlay = _overlay(shape["overlay_fields"], schema=shape["schema_version"])
        self.assertEqual(extraction_quality_flag(base), "low_coverage")
        served = served_canonical("df91b21e", base, [overlay])
        self.assertGreater(served["stats"]["schema_fields_populated"], 500)
        self.assertIsNone(served_quality_flag(_Client([overlay]), "df91b21e", base))


if __name__ == "__main__":
    unittest.main()
