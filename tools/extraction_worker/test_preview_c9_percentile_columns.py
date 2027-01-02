"""Invented filings only."""
from __future__ import annotations

import copy
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from preview_c9_percentile_columns import markdown_rows, original_rows, preview

BYTES = b"an invented filing"
DIGEST = hashlib.sha256(BYTES).hexdigest()
MARKDOWN = """| | 25th Percentile | 75th Percentile |
|---|---|---|
| SAT Composite | 1110 | 1330 |
| ACT Math | 21 | 28 |
"""
PAGE = """
C9     Percent submitting SAT scores     40%   Number submitting SAT scores   90
C9                            25th Percentile    75th Percentile
C9     SAT Composite               1110               1330
C9     SAT Evidence-Based Reading
       and Writing                  540                650
C9     ACT Math                      21                 28
C9     ACT Writing
C9     Percent of first-time students with scores in each range:
"""


def record(markdown: str = MARKDOWN, **cells: str) -> dict:
    values = {"C.905": "1110", "C.906": "1330", "C.917": "21", "C.918": "28"}
    values.update({key.replace("_", "."): value for key, value in cells.items()})
    return {
        "document": {
            "document_id": "doc",
            "school_id": "example-college",
            "canonical_year": "2019-20",
            "participation_status": "published",
            "removed_at": None,
            "data_quality_flag": None,
            "extraction_status": "extracted",
            "latest_canonical_artifact_id": "artifact",
            "source_storage_path": f"example-college/2019-20/{DIGEST}.pdf",
        },
        "canonical": {
            "id": "artifact",
            "document_id": "doc",
            "kind": "canonical",
            "producer": "tier4_docling",
            "producer_version": "0.3.0",
            "notes": {"markdown": markdown, "values": {key: {"value": value} for key, value in values.items()}},
        },
        "fallback_values": {},
        "original": "original.pdf",
    }


def run(rec: dict, page: str = PAGE, held: set[str] = frozenset(), data: bytes = BYTES) -> dict[str, dict]:
    rows = preview(rec, set(held), lambda _path: data, lambda _data: ["cover", page])
    return {row["assessment"]: row for row in rows}


class MarkdownRows(unittest.TestCase):
    def test_reads_a_two_column_table(self):
        self.assertEqual(markdown_rows(MARKDOWN), {"SAT Composite": ("1110", "1330"), "ACT Math": ("21", "28")})

    def test_refuses_unclear_tables(self):
        head = "| | 25th Percentile | 75th Percentile |\n"
        sat = "| SAT Composite | 1110 | 1330 |\n"
        cases = {
            "another table's columns": head + "| ACT Math | 21 | 31 |\n\n| Transfer | Low | Average |\n" + sat,
            "a headless continuation": head + "| ACT Math | 21 | 31 |\n\n" + sat,
            "two 75th columns": "| | 25th Percentile | 75th Percentile | |\n| | | | 75th Percentile |\n| SAT Composite | 1110 | 1500 | 1330 |\n",
            "an extra cell": head + "| SAT Composite | 1110 | 1330 | 1490 |\n",
            "an extra cell in a neighbor": head + sat + "| ACT Math | 21 | 28 | 24 |\n",
            "a short row": head + "| SAT Composite | 1110 |\n",
            "a mean": "| | 25th Percentile | 75th Percentile | Mean |\n| SAT Composite | 1110 | 1330 | 1230 |\n",
            "a median": "| | 25th Percentile | 50th Percentile |\n" + sat,
            "three columns, blank 75th": "| | 25th Percentile | 50th Percentile | 75th Percentile |\n| SAT Composite | 1110 | 1330 | |\n",
            "columns in the other order": "| | 75th Percentile | 25th Percentile |\n" + sat,
            "a second heading row": head + "| | Low | Median |\n" + sat,
            "a duplicate row": head + sat + sat,
            "a duplicate in another table": head + sat + "\nText\n\n" + sat,
            "a range": head + "| SAT Composite | 1110 | 1330-1450 |\n",
            "a footnoted number": head + "| SAT Composite | 1110 | 1330* |\n",
            "a longer label": head + "| SAT Composite (admitted) | 1110 | 1330 |\n",
            "no heading": sat,
        }
        for name, markdown in cases.items():
            with self.subTest(name):
                self.assertNotIn("SAT Composite", markdown_rows(markdown))


class OriginalRows(unittest.TestCase):
    def test_reads_rows_and_a_wrapped_label(self):
        rows, reason = original_rows(["cover", PAGE])
        self.assertIsNone(reason)
        self.assertEqual(rows["SAT Composite"], (2, "1110", "1330"))
        self.assertEqual(rows["SAT Evidence-Based Reading and Writing"], (2, "540", "650"))

    def test_refuses_other_columns(self):
        for extra in ("    Median", "    Mean", "    Median    Mean", "    Number"):
            page = PAGE.replace("75th Percentile", "75th Percentile" + extra)
            with self.subTest(extra):
                self.assertEqual(original_rows([page])[0], {})
        self.assertEqual(original_rows([PAGE + "\nThe median SAT score was 1220."])[0], {})
        self.assertEqual(original_rows([PAGE, PAGE])[0], {})

    def test_refuses_a_score_outside_its_column_or_with_a_neighbor(self):
        for row in (
            "C9     SAT Composite               1110               1330          1220",
            "C9     SAT Composite          1110          1330",
            "C9     SAT Composite               1110               1330-1450",
        ):
            page = PAGE.replace("C9     SAT Composite               1110               1330", row)
            with self.subTest(row):
                rows, _ = original_rows([page])
                self.assertNotIn("SAT Composite", rows)
                self.assertIn("ACT Math", rows)


class Preview(unittest.TestCase):
    def test_proposes_only_the_move(self):
        row = run(record())["SAT Composite"]
        self.assertTrue(row["eligible"])
        self.assertEqual(row["page"], 2)
        self.assertEqual(row["proposed"], {"C.905": "1110", "C.906": None, "C.907": "1330"})
        self.assertFalse(row["artifact_records_source"])

    def test_leaves_the_record_as_it_was(self):
        rec = record()
        before = copy.deepcopy(rec)
        run(rec)
        self.assertEqual(rec, before)

    def test_held_document_is_never_read(self):
        def fail(_):
            raise AssertionError("read a held document")

        # Not even the values: a held record may carry only its ID.
        rows = preview({"document": {"document_id": "doc"}}, {"doc"}, fail, fail)
        self.assertEqual(rows, [{"document_id": "doc", "eligible": False, "reason": "document is held"}])
        self.assertEqual(preview(record(), {"doc"}, fail, fail), rows)

    def test_a_median_the_extraction_dropped_is_not_a_two_column_row(self):
        page = PAGE.replace("75th Percentile", "75th Percentile    Median    Mean").replace(
            "               1330", "               1330          1220      1215"
        )
        row = run(record(), page)["SAT Composite"]
        self.assertFalse(row["eligible"])
        self.assertNotIn("proposed", row)

    def test_blocks_unproven_documents(self):
        def changed(part: str, **fields) -> dict:
            rec = record()
            rec[part].update(fields)
            return rec

        def noted(**fields) -> dict:
            rec = record()
            rec["canonical"]["notes"].update(fields)
            return rec

        no_original = record()
        no_original["original"] = None
        cases = {
            "withdrawn": changed("document", participation_status="withdrawn"),
            "removed": changed("document", removed_at="2027-01-01"),
            "flagged": changed("document", data_quality_flag="wrong_file"),
            "pending": changed("document", extraction_status="extraction_pending"),
            "superseded": changed("document", latest_canonical_artifact_id="newer"),
            "workbook": changed("canonical", producer="tier1_xlsx"),
            "another document's extraction": changed("canonical", document_id="other"),
            "records another file": noted(source_sha256="0" * 64),
            "records disagree": noted(source_sha256=DIGEST, source_artifact={"sha256": "0" * 64}),
            "no original": no_original,
        }
        for name, rec in cases.items():
            with self.subTest(name):
                self.assertFalse(any(row["eligible"] for row in run(rec).values()))
        self.assertFalse(any(row["eligible"] for row in run(record(), data=b"another file").values()))

    def test_blocks_scores_that_are_not_the_cleaners_whole_numbers(self):
        mixed = record()
        mixed["fallback_values"]["C.906"] = mixed["canonical"]["notes"]["values"].pop("C.906")
        cases = {
            "fallback": mixed,
            "range": record(C_906="1330-1450"),
            "suffix": record(C_906="1330 est."),
            "another score": record(C_906="1340"),
        }
        for name, rec in cases.items():
            with self.subTest(name):
                rows = run(rec)
                self.assertFalse(rows["SAT Composite"]["eligible"])
                self.assertTrue(rows["ACT Math"]["eligible"])

    def test_leaves_a_reversed_pair_to_a_person(self):
        swap = lambda text: text.replace("1110", "x").replace("1330", "1110").replace("x", "1330")
        row = run(record(swap(MARKDOWN), C_905="1330", C_906="1110"), swap(PAGE))["SAT Composite"]
        self.assertEqual(row["reason"], "the 25th is above the 75th")

    def test_ignores_rows_with_a_75th(self):
        self.assertNotIn("SAT Composite", run(record(C_907="1400")))
        filled = record()
        filled["fallback_values"]["C.907"] = {"value": "1400"}
        self.assertNotIn("SAT Composite", run(filled))

    def test_command_needs_a_held_list(self):
        script = Path(__file__).with_name("preview_c9_percentile_columns.py")
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder)
            (base / "records.jsonl").write_text(json.dumps(record()) + "\n")
            (base / "held.json").write_text('["doc"]')
            command = [sys.executable, str(script), str(base / "records.jsonl"), "--output", str(base / "out.jsonl")]
            self.assertNotEqual(subprocess.run(command, capture_output=True).returncode, 0)
            subprocess.run([*command, "--held", str(base / "held.json")], check=True, capture_output=True)
            self.assertEqual(json.loads((base / "out.jsonl").read_text())["reason"], "document is held")


if __name__ == "__main__":
    unittest.main()
