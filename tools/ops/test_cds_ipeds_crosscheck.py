"""Tests for tools/ops/cds_ipeds_crosscheck.py. No network."""

from __future__ import annotations

import json
import unittest

from tools.ops import cds_ipeds_crosscheck as cc


def fact(ipeds_id, key, data_year, value, release="final", quality="reported", created="2026-01-01"):
    return {"ipeds_id": ipeds_id, "field_key": key, "data_year": data_year, "value_numeric": value,
            "release_type": release, "quality_flag": quality, "created_at": created}


def value(**more):
    base = {"school_id": "s", "school_name": "S", "ipeds_id": "000001", "document_id": "d", "fall": 2023,
            "field": "applicants", "value": 1000.0, "source_sha256": "sha", "extraction": "tier4_docling-1",
            "consumer": "year_page"}
    return {**base, **more}


class Pairing(unittest.TestCase):
    def test_pairs_the_same_fall_and_not_a_neighbour(self):
        facts = cc.latest_facts([fact("000001", "applicants_total", y, v)
                                 for y, v in ((2022, 1), (2023, 2), (2024, 3))])
        self.assertEqual(cc.pair_fact(facts, "000001", "applicants", 2023)["value_numeric"], 2)
        self.assertIsNone(cc.pair_fact(facts, "000001", "applicants", 2025))
        self.assertIsNone(cc.pair_fact(facts, "000002", "applicants", 2023))
        self.assertIsNone(cc.pair_fact(facts, None, "applicants", 2023))

    def test_final_beats_a_newer_provisional_release(self):
        facts = cc.latest_facts([
            fact("000001", "applicants_total", 2023, 10, "final", created="2025-01-01"),
            fact("000001", "applicants_total", 2023, 20, "provisional", created="2026-01-01"),
        ])
        self.assertEqual(cc.pair_fact(facts, "000001", "applicants", 2023)["value_numeric"], 10)

    def test_newest_load_wins_within_a_release_type(self):
        rows = [fact("000001", "applicants_total", 2023, 10, created="2025-01-01"),
                fact("000001", "applicants_total", 2023, 11, created="2026-01-01")]
        for ordered in (rows, rows[::-1]):
            self.assertEqual(cc.pair_fact(cc.latest_facts(ordered), "000001", "applicants", 2023)["value_numeric"], 11)


class Alignment(unittest.TestCase):
    def run_table(self, shift):
        facts = cc.latest_facts([fact(f"{i:06d}", "retention_rate_full_time", y, 50 + i % 7 + (y - 2023) * 10)
                                 for i in range(60) for y in (2022, 2023, 2024)])
        values = [value(school_id=f"s{i}", ipeds_id=f"{i:06d}", field="retention",
                        value=50 + i % 7 + shift * 10) for i in range(60)]
        return cc.alignment_table(values, facts)

    def test_right_year_matches_and_passes(self):
        table = self.run_table(0)
        self.assertEqual(table["retention"][0], (60, 60))
        self.assertEqual(cc.misaligned(table), [])

    def test_a_year_off_by_one_is_caught(self):
        self.assertEqual(cc.misaligned(self.run_table(1)), ["retention"])
        self.assertEqual(cc.misaligned(self.run_table(-1)), ["retention"])

    def test_values_without_all_three_years_are_left_out(self):
        facts = cc.latest_facts([fact("000001", "applicants_total", 2023, 1000)])
        self.assertEqual(cc.alignment_table([value()], facts), {})


class Classification(unittest.TestCase):
    def test_counts_use_ten_percent_of_ipeds(self):
        self.assertEqual(cc.classify("applicants", 1000, 1000), "exact")
        self.assertEqual(cc.classify("applicants", 1100, 1000), "within")
        self.assertEqual(cc.classify("applicants", 1101, 1000), "material")
        self.assertEqual(cc.classify("applicants", 899, 1000), "material")

    def test_rates_scores_and_ratio(self):
        self.assertEqual(cc.classify("retention", 82.4, 82), "exact")
        self.assertEqual(cc.classify("retention", 87, 82), "within")
        self.assertEqual(cc.classify("retention", 87.1, 82), "material")
        self.assertEqual(cc.classify("sat_math_p25", 630, 600), "within")
        self.assertEqual(cc.classify("sat_math_p25", 640, 600), "material")
        self.assertEqual(cc.classify("act_p25", 24, 22), "within")
        self.assertEqual(cc.classify("act_p25", 25, 22), "material")
        self.assertEqual(cc.classify("student_faculty", 17.1, 15), "material")

    def test_units(self):
        # Browse stores shares as fractions; IPEDS stores percents.
        self.assertEqual(cc.browser_values({"sat_submit_rate": 0.3476})["sat_submit"], 34.76)
        self.assertEqual(cc.trend_value("retention", 0.881), 88.1)
        self.assertEqual(cc.percent("0.68", "tier4_docling"), 68)
        self.assertEqual(cc.percent("1", "tier4_docling"), 1)
        self.assertEqual(cc.percent("1", "tier1_xlsx"), 100)
        self.assertEqual(cc.ratio("14 to 1"), 14)
        self.assertEqual(cc.ratio("14:1"), 14)
        self.assertIsNone(cc.ratio("fourteen"))

    def test_cell_ids_move_with_the_form(self):
        cells = {"B.193": "5", "B.176": "7", "B.2201": "400", "B.2203": "81%"}
        self.assertEqual(cc.cell_values(cells, "2025-26", "tier4_docling", 2025)["retention"], 81)
        self.assertEqual(cc.cell_values(cells, "2025-26", "tier4_docling", 2025)["undergraduates"], 7)
        old = cc.cell_values({**cells, "B.2201": "79"}, "2024-25", "tier4_docling", 2024)
        self.assertEqual((old["retention"], old["undergraduates"]), (79, 5))

    def test_c9_before_the_verified_template_is_not_read(self):
        cells = {"C.914": "24"}
        self.assertEqual(cc.cell_values(cells, "2024-25", None, 2021), {})
        self.assertEqual(cc.cell_values(cells, "2024-25", None, 2022), {"act_p25": 24})


class Citations(unittest.TestCase):
    SHEET = [
        {"id": "sat_submit", "metric": "sat_submit_rate", "source": "cds",
         "series": [{"yearStart": 2022, "value": 0.4, "display": "40%"},
                    {"yearStart": 2023, "value": 0.5, "display": "50%"}],
         "change": {"from": {"yearStart": 2022}, "to": {"yearStart": 2023}, "display": "10"}},
        {"id": "admit_rate", "metric": "admit_rate", "source": "cds",
         "series": [{"yearStart": 2023, "value": 0.6, "display": "60%"}], "change": None},
        {"id": "retention", "metric": "retention_rate", "source": "ipeds",
         "series": [{"yearStart": 2023, "value": 0.9, "display": "90%"}]},
    ]

    def test_a_tag_is_the_fact_id_and_the_field_follows_its_metric(self):
        cites = cc.summary_citations("Share rose to 50%{sat_submit} in fall 2023.", self.SHEET)
        self.assertEqual(cites, [{"tag": "sat_submit", "field": "sat_submit", "fall": 2023, "value": 50.0}])

    def test_a_change_figure_cites_both_ends(self):
        cites = cc.summary_citations("Up 10{sat_submit} points.", self.SHEET)
        self.assertEqual([c["fall"] for c in cites], [2022, 2023])

    def test_admit_rate_rests_on_two_counts_and_ipeds_facts_are_not_cds(self):
        cites = cc.summary_citations("60%{admit_rate}, kept 90%{retention}", self.SHEET)
        self.assertEqual([(c["field"], c["value"]) for c in cites], [("admitted", None), ("applicants", None)])


class Records(unittest.TestCase):
    VERIFIED = json.dumps({"document_id": "d", "metric": "applicants", "source_sha256": "sha",
                           "extraction_version": "tier4_docling-1", "stored_value": 1000,
                           "verdict": "file_matches_stored"})
    AUDIT = json.dumps({"document_id": "d", "sha256_computed": "sha", "applied_stored": 1000,
                        "applied_file": 1200, "admitted_stored": 5, "admitted_file": 5})

    def test_a_record_counts_only_while_source_version_and_value_match(self):
        records = cc.parse_records([self.VERIFIED])
        self.assertIsNotNone(cc.matching_record(records, value()))
        for change in ({"source_sha256": "other"}, {"extraction": "tier4_docling-2"}, {"value": 1001.0},
                       {"document_id": "e"}, {"field": "admitted"}):
            self.assertIsNone(cc.matching_record(records, value(**change)), change)

    def test_audit_records_have_no_version_and_say_when_the_figure_was_wrong(self):
        records = cc.parse_records([self.AUDIT])
        self.assertEqual({r["field"]: r["verdict"] for r in records},
                         {"applicants": "stored_wrong", "admitted": "file_matches_stored"})
        self.assertIsNotNone(cc.matching_record(records, value(extraction="anything-9")))

    def test_what_counts_as_handled(self):
        ok = {"verdict": "file_differs_from_ipeds"}
        wrong = {"verdict": "stored_wrong"}
        self.assertEqual(cc.handled_status(ok, False), "verified")
        self.assertEqual(cc.handled_status(wrong, True), "held")
        self.assertIsNone(cc.handled_status(wrong, False))
        self.assertIsNone(cc.handled_status(None, True))  # a hold with no current record is stale


class Exposure(unittest.TestCase):
    def test_rank(self):
        self.assertEqual(cc.exposure_rank({"summary", "trends"}), 1)
        self.assertEqual(cc.exposure_rank({"browse", "trends"}), 2)
        self.assertEqual(cc.exposure_rank({"school_page"}), 2)
        self.assertEqual(cc.exposure_rank({"year_page", "trends"}), 3)
        self.assertEqual(cc.exposure_rank({"trends"}), 4)

    def test_consumers_with_different_values_stay_apart(self):
        merged = cc.merge_values([value(), value(consumer="trends"), value(consumer="summary", value=900.0, tag="x")])
        self.assertEqual(sorted((m["value"], sorted(m["consumers"])) for m in merged),
                         [(900.0, ["summary"]), (1000.0, ["trends", "year_page"])])


class Analyze(unittest.TestCase):
    FACTS = cc.latest_facts([fact("000001", "applicants_total", 2023, 2000)])

    def status(self, records=(), holds=frozenset(), shared=frozenset(), facts=None, **more):
        result = cc.analyze([value(**more)], facts or self.FACTS, list(records), set(holds), set(shared), set())
        return [r["status"] for r in result["worklist"]]

    def test_statuses(self):
        records = cc.parse_records([Records.VERIFIED])
        self.assertEqual(self.status(), ["open"])
        self.assertEqual(self.status(records), ["verified"])
        self.assertEqual(self.status(records, holds={("d", "applicants")}), ["held"])
        self.assertEqual(self.status(records, source_sha256="new"), ["open"])
        self.assertEqual(self.status(shared={"000001"}), ["campus_scope"])
        imputed = cc.latest_facts([fact("000001", "applicants_total", 2023, 2000, quality="imputed")])
        self.assertEqual(self.status(facts=imputed), ["ipeds_imputed"])

    def test_no_fact_is_counted_not_dropped_silently(self):
        result = cc.analyze([value(fall=2025)], self.FACTS, [], set(), set(), set())
        self.assertEqual((result["unpaired"]["applicants"], result["worklist"]), (1, []))

    def test_a_field_that_mostly_disagrees_in_an_old_form_is_set_aside(self):
        facts = cc.latest_facts([fact(f"{i:06d}", "applicants_total", 2023, 5000) for i in range(25)])
        values = [value(school_id=f"s{i}", ipeds_id=f"{i:06d}", document_id=f"d{i}", schema_version="2024-25")
                  for i in range(25)]
        result = cc.analyze(values, facts, [], set(), set(), set())
        self.assertEqual({r["status"] for r in result["worklist"]}, {"cell_mapping_suspect"})


class Gathering(unittest.TestCase):
    def inputs(self):
        def doc(i, year, **more):
            return {"document_id": i, "school_id": "s", "school_name": "S", "ipeds_id": "000001",
                    "canonical_year": year, "extraction_status": "extracted", "removed_at": None,
                    "sub_institutional": None, "data_quality_flag": None, "participation_status": "published",
                    **more}
        return {
            "manifest": [doc("new", "2024-25"), doc("old", "2023-24"), doc("branch", "2024-25",
                         sub_institutional="nursing"), doc("wrong", "2024-25", data_quality_flag="wrong_file")],
            "shas": [{"id": "new", "source_sha256": "sha"}],
            "browser": [{"document_id": d, "producer": "p", "producer_version": "1", "schema_version": "2024-25",
                         "applied": 10} for d in ("new", "branch", "wrong")],
            "fields": [], "insights": [], "sheets": [],
            "trends": [{"school_id": "s", "metric_key": "applicants", "year_start": 2024, "value_numeric": 10,
                        "gate_status": "passed", "gate_reason": "unchanged", "source_document_id": "new"}],
        }

    def test_branch_and_wrong_file_documents_are_left_out_and_consumers_tagged(self):
        merged = cc.merge_values(cc.stored_values(self.inputs(), {}, {}))
        self.assertEqual([(m["document_id"], sorted(m["consumers"]), m["extraction"]) for m in merged],
                         [("new", ["browse", "trends"], "p-1")])

    def test_combined_campuses_are_read_from_the_site_file(self):
        source = (cc.REPO_ROOT / "web" / "src" / "lib" / "campus-filings.ts").read_text()
        self.assertIn("fairleigh-dickinson-university-florham-campus", cc.combined_campuses(source))
        self.assertNotIn("kent-state-university-at-stark", cc.combined_campuses(source))


class Output(unittest.TestCase):
    def test_tsv_keeps_one_column_per_key(self):
        text = cc.worklist_tsv([{"a": ["p", "q"], "b": None, "c": "x\ty"}])
        self.assertEqual(text, "a\tb\tc\np;q\t\tx y\n")


if __name__ == "__main__":
    unittest.main()
