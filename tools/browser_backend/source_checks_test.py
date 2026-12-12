import unittest
from unittest import mock

from tools.browser_backend import source_checks
from tools.browser_backend.project_browser_data import (
    build_projection_rows,
    load_schema_definitions,
    project_document,
)

DEFINITIONS = load_schema_definitions()


def project(school_id, extracted, *, version=None, sha=None, ipeds_id="1"):
    """Project the checked-in records' document with an extract reading `extracted` (applied, admitted, enrolled)."""
    checks = next(
        rows for rows in source_checks.load_checks().values()
        if rows[0]["school_id"] == school_id and rows[0]["year_start"] >= 2024
    )
    producer, producer_version = checks[0]["extraction_version"].rsplit("-", 1)
    year = checks[0]["year_start"]
    canonical_year = f"{year}-{(year + 1) % 100:02d}"
    document = {
        "document_id": checks[0]["document_id"],
        "school_id": school_id,
        "school_name": school_id,
        "ipeds_id": ipeds_id,
        "canonical_year": canonical_year,
        "source_format": "pdf_flat",
        "data_quality_flag": None,
        "source_sha256": sha or checks[0]["source_sha256"],
    }
    schema = canonical_year if canonical_year in DEFINITIONS else "2025-26"
    ids = ("C.117", "C.118", "C.119") if schema == "2024-25" else ("C.116", "C.117", "C.118")
    artifact = {
        "id": "a",
        "document_id": document["document_id"],
        "kind": "canonical",
        "producer": producer,
        "producer_version": version or producer_version,
        "schema_version": schema,
        "created_at": "2026-01-01T00:00:00Z",
        "notes": {"values": {field: {"value": str(n)} for field, n in zip(ids, extracted)}},
    }
    fields, row = build_projection_rows(document, [artifact], DEFINITIONS)
    by_metric = {f["canonical_metric"]: f for f in fields if f["canonical_metric"]}
    return by_metric, row, document, artifact


class SourceCheckProjectionTests(unittest.TestCase):
    def test_weber_shows_the_printed_totals(self):
        fields, row, _, _ = project("weber-state-university", (9371, 9371, 3554))
        self.assertEqual((row["applied"], row["admitted"], row["enrolled_first_year"]), (9599, 9599, 3586))
        self.assertEqual(float(row["acceptance_rate"]), 1.0)
        self.assertAlmostEqual(float(row["yield_rate"]), 3586 / 9599, places=5)
        self.assertEqual(row["source_corrected"], ["admitted", "applied", "enrolled_first_year"])
        self.assertNotIn("source_held", row)
        self.assertEqual(
            (fields["applied"]["value_num"], fields["applied"]["source_check"]),
            ("9599", "corrected_from_source"),
        )

    def test_saint_marys_corrects_applied_only(self):
        _, row, _, _ = project("saint-marys-college-of-california", (4309, 3816, 424))
        self.assertEqual((row["applied"], row["admitted"]), (4310, 3816))
        self.assertAlmostEqual(float(row["acceptance_rate"]), 3816 / 4310, places=5)
        self.assertEqual(row["source_corrected"], ["applied"])

    def test_a_changed_version_value_or_file_holds_instead_of_correcting(self):
        for change in ({"version": "9.9.9"}, {"extracted": (9400, 9400, 3560)}, {"sha": "0" * 64}):
            with self.subTest(change):
                extracted = change.pop("extracted", (9371, 9371, 3554))
                fields, row, _, _ = project("weber-state-university", extracted, **change)
                self.assertIsNone(row["applied"])
                self.assertIsNone(row["admitted"])
                self.assertIsNone(row["enrolled_first_year"])
                self.assertIsNone(row["acceptance_rate"])
                self.assertEqual(row["source_held"], ["admitted", "applied", "enrolled_first_year"])
                self.assertIsNone(fields["applied"]["value_num"])
                self.assertIsNone(fields["applied"]["value_text"])

    def test_a_sum_of_detail_rows_stays_held(self):
        _, row, _, _ = project("kentucky-state-university", (1419, 1365, 355))
        self.assertEqual((row["applied"], row["admitted"], row["enrolled_first_year"]), (None, None, 355))
        self.assertEqual(row["source_held"], ["admitted", "applied"])

    def test_fairleigh_dickinson_stays_held(self):
        for campus in ("florham", "metropolitan"):
            _, row, _, _ = project(f"fairleigh-dickinson-university-{campus}-campus", (11478, 10665, 1188))
            self.assertEqual((row["applied"], row["admitted"], row["enrolled_first_year"]), (None, None, None))

    def test_the_document_refresh_reads_the_sha_from_cds_documents(self):
        _, _, document, artifact = project("weber-state-university", (9371, 9371, 3554))
        sha = document.pop("source_sha256")
        sent = []
        with mock.patch(
            "tools.browser_backend.project_browser_data.fetch_artifacts", return_value=[artifact]
        ), mock.patch(
            "tools.browser_backend.project_browser_data.fetch_scorecard", return_value=None
        ), mock.patch(
            "tools.browser_backend.project_browser_data.fetch_source_sha256", return_value=sha
        ), mock.patch(
            "tools.browser_backend.project_browser_data.ipeds_id_has_current_facts", return_value=False
        ), mock.patch(
            "tools.browser_backend.project_browser_data.replace_projection_rows",
            side_effect=lambda _c, _d, _f, row: sent.append(row),
        ):
            project_document(object(), document, DEFINITIONS, apply=True)
        self.assertEqual(sent[0]["applied"], 9599)


if __name__ == "__main__":
    unittest.main()
