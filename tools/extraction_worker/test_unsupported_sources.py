"""Docling is retired: no route converts a file, and a file with no reader is
left pending, named in the run summary, and never written to or logged as an
extraction. Real bytes go through extract_one; nothing leaves the process."""

from __future__ import annotations

import ast
import hashlib
import io
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from pypdf import PdfWriter
from openpyxl import Workbook

import test_extraction_run_ledger as ledger_tests
import worker
from test_blank_template_flag import pdf_of_words
from test_tier4_reclean import _Client

WORKER_DIR = Path(__file__).resolve().parent
REGISTRY = worker.load_schema_registry()


def _blank_page() -> bytes:
    writer, out = PdfWriter(), io.BytesIO()
    writer.add_blank_page(612, 792)
    writer.write(out)
    return out.getvalue()


def _docx() -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        archive.writestr("word/document.xml", "<w:document/>")
    return out.getvalue()


def _workbook() -> bytes:
    book, out = Workbook(), io.BytesIO()
    book.active["A1"] = "Common Data Set 2023-2024"
    book.save(out)
    return out.getvalue()


FLAT = pdf_of_words([["applicants"] * 40])
FILES = {
    "unsupported_pdf_flat": FLAT,
    "unsupported_pdf_scanned": _blank_page(),
    "unsupported_docx": _docx(),
    "unsupported_xls": b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + "Workbook".encode("utf-16-le"),
    "unsupported_visual_workbook": _workbook(),
}


class _FilterClient(_Client):
    """Also records the filters of each update."""

    def __init__(self, rows, *, fail_writes=False):
        super().__init__(rows)
        self.update_filters, self.fail_writes = [], fail_writes

    def table(self, name):
        query = super().table(name)
        plain = query.execute

        def execute():
            if query.write:
                if self.fail_writes:
                    raise RuntimeError("database detail")
                self.update_filters.append(dict(query.filters))
            return plain()

        query.execute = execute
        return query


def extract(data, *, label=None, status="extraction_pending", client=None, dry_run=False, force=False, sha=None):
    client = client or _FilterClient([])
    doc = {"id": "doc", "school_id": "example", "cds_year": "2023-24", "detected_year": "2023-24",
           "source_format": label, "extraction_status": status,
           "source_sha256": sha or hashlib.sha256(data).hexdigest()}
    source = {"storage_path": "s/file", "sha256": doc["source_sha256"]}
    with (
        mock.patch.object(worker, "fetch_latest_source_artifact", return_value=source),
        mock.patch.object(worker, "download_source", return_value=data),
        mock.patch.object(worker, "write_source_metadata"),
        mock.patch.object(worker, "_run_tier4", side_effect=AssertionError("Tier 4 reached")),
        mock.patch.object(worker, "field_collapse_action", side_effect=AssertionError("guard reached")),
        mock.patch("subprocess.run", side_effect=AssertionError("external program started")),
    ):
        return worker.extract_one(client, doc, REGISTRY, dry_run, {}, force_reextract=force), client, doc


class NoConverterLeft(unittest.TestCase):
    def test_no_worker_module_imports_a_converter(self):
        banned = {"docling", "docling_core", "docling_parse", "docling_ibm_models", "easyocr", "torch"}
        for directory in (WORKER_DIR, WORKER_DIR / "host", WORKER_DIR.parent / "extraction-validator"):
            for path in directory.glob("*.py"):
                for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
                    names = [a.name for a in node.names] if isinstance(node, ast.Import) else (
                        [node.module or ""] if isinstance(node, ast.ImportFrom) else [])
                    self.assertFalse(banned & {n.split(".")[0] for n in names}, path)

    def test_the_extractor_can_only_reclean(self):
        import tier4_extractor
        self.assertFalse(hasattr(tier4_extractor, "extract"))
        self.assertFalse(hasattr(tier4_extractor, "extract_from_bytes"))
        self.assertTrue(callable(tier4_extractor.reclean_from_bytes))


class Routes(unittest.TestCase):
    def test_every_route_without_a_reader_keeps_the_status(self):
        for expected, data in FILES.items():
            for status in ("extraction_pending", "extracted", "failed"):
                for force in (False, True):
                    with self.subTest(expected=expected, status=status, force=force):
                        outcome, client, _ = extract(data, status=status, force=force)
                        self.assertEqual(outcome.action.split(" ")[0], expected)
                        self.assertFalse(outcome.refresh_projection)
                        self.assertFalse(worker.is_failure_action(outcome.action))
                        self.assertIsNone(worker.parsed_field_count(outcome.action))
                        self.assertTrue(all(set(w[2]) == {"source_format"} for w in client.writes), client.writes)

    def test_an_unmapped_form_keeps_the_status(self):
        read = {"producer": "tier2_acroform", "producer_version": "1", "values": {}, "stats": {}}
        with mock.patch.object(worker, "sniff_format_from_bytes", return_value="pdf_fillable"), \
                mock.patch.object(worker, "run_tier2", return_value=read), \
                mock.patch.object(worker, "tier2_stats_unusable", return_value=True):
            outcome, client, _ = extract(FLAT, label="pdf_fillable")
        self.assertTrue(outcome.action.startswith("unsupported_unmapped_acroform"))
        self.assertEqual(client.writes, [])

    def test_the_file_is_sniffed_once(self):
        with mock.patch.object(worker, "sniff_format_from_bytes", wraps=worker.sniff_format_from_bytes) as sniff:
            extract(FLAT, label="pdf_flat")
        sniff.assert_called_once()

    def test_a_broken_file_with_a_no_reader_label_still_fails(self):
        for label in ("pdf_flat", "pdf_scanned", "docx"):
            for status, writes in (("extraction_pending", ["failed"]), ("extracted", [])):
                with self.subTest(label=label, status=status):
                    outcome, client, _ = extract(b"%PDF-1.7 broken", label=label, status=status)
                    self.assertTrue(worker.is_failure_action(outcome.action), outcome.action)
                    self.assertFalse(worker.is_unsupported(outcome.action))
                    self.assertEqual([w[2].get("extraction_status") for w in client.writes], writes)


class FormatLabel(unittest.TestCase):
    def test_the_label_is_bound_to_the_file_that_was_read(self):
        _, client, _ = extract(FLAT)
        self.assertEqual(client.writes, [("cds_documents", "update", {"source_format": "pdf_flat"})])
        self.assertEqual(client.update_filters, [{
            "id": "doc", "source_sha256": hashlib.sha256(FLAT).hexdigest(), "extraction_status": "extraction_pending"}])

    def test_nothing_is_written_otherwise(self):
        for case in ({"label": "pdf_flat"}, {"sha": "another file"}, {"status": "extracted"}, {"dry_run": True}):
            with self.subTest(case):
                self.assertEqual(extract(FLAT, **case)[1].writes, [])

    def test_a_failed_write_is_a_failure(self):
        outcome, _, _ = extract(FLAT, client=_FilterClient([], fail_writes=True))
        self.assertEqual(outcome.action, "format_write_error: RuntimeError")
        self.assertTrue(worker.is_failure_action(outcome.action))


def _docs(n, label, start=0):
    return [{"id": f"{label}-{i}", "source_format": label} for i in range(start, start + n)]


class CapDrain(unittest.TestCase):
    def test_readable_and_unlabelled_files_go_first_in_their_order(self):
        docs = [*_docs(30, "pdf_flat"), *_docs(2, None), *_docs(1, "xlsx")]
        got = worker.cap_drain(docs, 5)
        self.assertEqual([d["id"] for d in got], ["None-0", "None-1", "xlsx-0", "pdf_flat-0", "pdf_flat-1"])
        self.assertEqual(got, worker.cap_drain(docs, 5))

    def test_a_single_scheduled_slot_rotates_too(self):
        docs = _docs(3, "xlsx")
        self.assertEqual([worker.cap_drain(docs, 1, tick)[0] for tick in range(3)], docs)

    def test_the_limit_is_never_exceeded(self):
        docs = [*_docs(7, "pdf_flat"), *_docs(7, "xlsx")]
        for limit in range(1, 20):
            for tick in (None, 0, 5, 123456):
                got = worker.cap_drain(docs, limit, tick)
                self.assertEqual(len(got), min(limit, len(docs)))
                self.assertEqual(len({d["id"] for d in got}), len(got))
        self.assertEqual(len(worker.cap_drain(docs, None, 3)), len(docs))

    def test_a_stuck_queue_head_hides_nothing_for_longer_than_the_queue(self):
        # 40 stuck workbooks ahead of a readable one and a stale pdf_flat label.
        docs = [*_docs(41, "xlsx"), *_docs(10, "pdf_flat")]
        deferred = len(docs) - 24
        seen = {d["id"] for tick in range(1000, 1000 + deferred) for d in worker.cap_drain(docs, 25, tick)}
        self.assertEqual(seen, {d["id"] for d in docs})


class DrainRun(unittest.TestCase):
    run_main = ledger_tests.ExtractionLedgerMainIntegrationTests.run_main

    @staticmethod
    def doc(n, label="pdf_flat", status="extraction_pending"):
        return {"id": f"00000000-0000-0000-0000-{n:012d}", "school_id": f"school-{n:03d}", "cds_year": "2025-26",
                "detected_year": "2025-26", "source_format": label, "extraction_status": status,
                "discovered_at": "2026-12-01T00:00:00+00:00"}

    def drain(self, docs, actions, *args):
        opened = []

        def extract_one(_client, doc, *_args, **_kwargs):
            opened.append(doc["id"])
            action = actions.get(doc["id"], "unsupported_pdf_flat")
            return (worker.extraction_success if "extracted" in action else worker.extraction_no_project)(action)

        with mock.patch.object(worker, "extract_one", side_effect=extract_one), \
                mock.patch.object(worker, "maybe_run_overlay") as overlay:
            code, finalized = self.run_main(docs, "--skip-projection-refresh", *args)
        return code, finalized[0], opened, [c.args[1]["id"] for c in overlay.call_args_list]

    def test_unsupported_is_named_and_is_not_an_attempt_a_failure_or_an_overlay(self):
        docs = [self.doc(n) for n in range(1, 5)]
        hold = "tier1_field_regression (8 < 733 fields, under half of the extraction being served; kept)"
        actions = {docs[1]["id"]: hold, docs[2]["id"]: "tier2_extracted (400 fields)"}
        code, run, _, overlaid = self.drain(docs[:3], actions)
        summary = run["summary"]
        self.assertEqual(code, 0)
        self.assertEqual([d["document_id"] for d in summary["unsupported_docs"]], [docs[0]["id"]])
        counted = [summary[k] for k in ("processed_count", "extracted", "failed", "held_count", "unsupported_count")]
        self.assertEqual(counted, [3, 1, 1, 1, 1])
        self.assertEqual([i["document_id"] for i in run["ledger_items"]], [docs[1]["id"], docs[2]["id"]])
        self.assertEqual([i["ordinal"] for i in run["ledger_items"]], [1, 2])
        self.assertEqual(overlaid, [docs[1]["id"], docs[2]["id"]])

        actions[docs[3]["id"]] = "source_unreadable_error: labelled pdf_flat"
        code, run, _, _ = self.drain(docs, actions)
        self.assertEqual(code, 1)
        self.assertEqual((run["summary"]["failure_count"], run["summary"]["held_count"]), (2, 1))

    def test_a_run_of_only_unsupported_files_is_green_with_an_empty_ledger(self):
        code, run, _, _ = self.drain([self.doc(1)], {})
        self.assertEqual((code, run["ledger_items"], run["summary"]["extracted"]), (0, [], 0))

    def test_more_unsupported_files_than_the_limit_do_not_block_a_readable_one(self):
        docs = [self.doc(n) for n in range(1, 31)] + [self.doc(31, "xlsx")]
        for trigger in ("schedule", "operator"):
            with self.subTest(trigger=trigger):
                _, _, opened, _ = self.drain(docs, {}, "--limit", "5", "--trigger", trigger)
                self.assertEqual(len(opened), 5)
                self.assertEqual(opened[0], docs[30]["id"])

    def test_uncaught_error_in_reclean_preserves_status_but_fails_the_run(self):
        doc = self.doc(1, status="extracted")
        with (mock.patch.object(worker, "RECLEAN", False),
              mock.patch.object(worker, "extract_one", side_effect=RuntimeError("boom")),
              mock.patch.object(worker, "mark_extraction_status") as mark):
            code, runs = self.run_main([doc], "--skip-projection-refresh", "--reclean",
                                       "--requeue-document-ids", doc["id"])
        self.assertEqual(code, 1)
        self.assertEqual(runs[0]["summary"]["failed"], 1)
        self.assertEqual(runs[0]["ledger_items"][0]["failure_code"], "worker_failed")
        mark.assert_not_called()

    def test_only_a_full_scheduled_pass_rotates(self):
        docs = [self.doc(n) for n in range(1, 31)]
        ids = ",".join(d["id"] for d in docs)
        head = [d["id"] for d in docs[:3]]
        with mock.patch.object(worker.time, "time", return_value=7 * worker.SCHEDULE_TICK_SECONDS):
            for args in (["--trigger", "operator"], ["--trigger", "schedule", "--min-year-start", "2024"],
                         ["--trigger", "schedule", "--document-ids", ids], ["--requeue-document-ids", ids]):
                self.assertEqual(self.drain(docs, {}, "--limit", "3", *args)[2], head, args)
            rotated = self.drain(docs, {}, "--limit", "3", "--trigger", "schedule")[2]
        self.assertEqual(rotated, [*head[:2], docs[2 + 7]["id"]])

    def test_a_named_list_keeps_its_order_and_cap(self):
        docs = [self.doc(1, "pdf_flat"), self.doc(2, "xlsx"), self.doc(3, "xlsx")]
        ids = ",".join(d["id"] for d in docs)
        self.assertEqual(self.drain(docs, {}, "--requeue-document-ids", ids, "--limit", "2")[2],
                         [docs[0]["id"], docs[1]["id"]])


if __name__ == "__main__":
    unittest.main()
