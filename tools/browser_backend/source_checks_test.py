import unittest
from unittest import mock

from tools.browser_backend import source_checks
from tools.browser_backend.project_browser_data import (
    build_projection_rows,
    load_schema_definitions,
    project_document,
    project_document_id,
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
        # The extraction read the file the document holds now (#712).
        "notes": {
            "source_sha256": document["source_sha256"],
            "values": {field: {"value": str(n)} for field, n in zip(ids, extracted)},
        },
    }
    fields, row = build_projection_rows(document, [artifact], DEFINITIONS)
    by_metric = {f["canonical_metric"]: f for f in fields if f["canonical_metric"]}
    return by_metric, row, document, artifact


class SourceCheckProjectionTests(unittest.TestCase):
    def test_weber_is_withheld_and_the_printed_total_is_never_served(self):
        for change in ({}, {"version": "9.9.9"}, {"extracted": (9400, 9400, 3560)}, {"sha": "0" * 64}):
            with self.subTest(change):
                extracted = change.pop("extracted", (9371, 9371, 3554))
                fields, row, _, _ = project("weber-state-university", extracted, **change)
                for column in ("applied", "admitted", "enrolled_first_year", "acceptance_rate", "yield_rate"):
                    self.assertIsNone(row[column])
                self.assertIsNone(fields["applied"]["value_num"])
                self.assertIsNone(fields["applied"]["value_text"])

    def test_an_extraction_of_another_file_projects_nothing_for_a_checked_document(self):
        _, _, document, artifact = project("weber-state-university", (9371, 9371, 3554))
        changed = {**document, "source_sha256": "0" * 64}
        self.assertEqual(build_projection_rows(changed, [artifact], DEFINITIONS), ([], None))

    def test_saint_marys_withholds_applied_and_the_rate_over_it(self):
        _, row, _, _ = project("saint-marys-college-of-california", (4309, 3816, 424))
        self.assertEqual((row["applied"], row["admitted"], row["acceptance_rate"]), (None, 3816, None))

    def test_a_fresh_match_covers_a_stale_wrong_record_and_a_stale_match_holds_nothing(self):
        wrong = {"metric": "enrolled", "verdict": "stored_wrong", "source_sha256": "f",
                 "extraction_version": "v1", "stored_value": 1}
        match = {**wrong, "verdict": "file_matches_stored", "extraction_version": "v2", "stored_value": 2}
        for records in ([wrong, match], [match, wrong]):
            self.assertEqual(source_checks.held_metrics(records, "f", "v2", {"enrolled": 2}), set())
        self.assertEqual(source_checks.held_metrics([match], "f", "v3", {"enrolled": 2}), set())

    def test_a_sum_of_detail_rows_stays_held(self):
        _, row, _, _ = project("kentucky-state-university", (1419, 1365, 355))
        self.assertEqual((row["applied"], row["admitted"], row["enrolled_first_year"]), (None, None, 355))

    def test_fairleigh_dickinson_stays_held(self):
        for campus in ("florham", "metropolitan"):
            _, row, _, _ = project(f"fairleigh-dickinson-university-{campus}-campus", (11478, 10665, 1188))
            self.assertEqual((row["applied"], row["admitted"], row["enrolled_first_year"]), (None, None, None))

    def test_the_document_refresh_reads_the_sha_from_cds_documents(self):
        _, _, document, artifact = project("weber-state-university", (9371, 9371, 3554))
        sha = document.pop("source_sha256")
        tables = {
            "cds_manifest": [document],
            "cds_documents": [{"id": document["document_id"], "source_sha256": sha}],
        }
        client = mock.MagicMock()

        def table(name):
            query = mock.MagicMock()
            for method in ("select", "eq", "in_", "limit"):
                getattr(query, method).return_value = query
            query.execute.return_value.data = tables[name]
            return query

        client.table.side_effect = table
        sent = []
        with mock.patch(
            "tools.browser_backend.project_browser_data.fetch_artifacts", return_value=[artifact]
        ), mock.patch(
            "tools.browser_backend.project_browser_data.fetch_scorecard", return_value=None
        ), mock.patch(
            "tools.browser_backend.project_browser_data.ipeds_id_has_current_facts", return_value=False
        ), mock.patch(
            "tools.browser_backend.project_browser_data.replace_projection_rows",
            side_effect=lambda _c, _d, _f, row: sent.append(row),
        ):
            project_document_id(client, document["document_id"], DEFINITIONS)
            # Without the hash a checked document is refused, not projected.
            with self.assertRaises(KeyError):
                project_document(client, document, DEFINITIONS, apply=True)
        self.assertEqual(len(sent), 1)
        self.assertIsNone(sent[0]["applied"])
        self.assertEqual(sent[0]["document_id"], document["document_id"])

if __name__ == "__main__":
    unittest.main()
