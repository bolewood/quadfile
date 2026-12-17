"""Record-building rules in build_discovery_dataset.py, on synthetic rows."""

import json
import re
import sqlite3
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build_discovery_dataset as b  # noqa: E402
import stats as st  # noqa: E402


def cache(browser=None, merit=None, cds=None):
    return {"browser": {"1": browser} if browser else {}, "merit": {"1": merit} if merit else {}, "cds": {"1": cds} if cds else {}}


def test_published_zero_merit_stays_zero_and_missing_stays_null():
    zero = b.cds_blocks(1, cache(merit={"canonical_year": "2025-26", "merit_share": 0.0, "merit_avg": 0.0, "merit_basis": "first_year_ft"}))
    assert zero["merit"]["pct"] == 0.0 and zero["merit"]["avg"] == 0
    assert b.cds_blocks(1, cache())["merit"] is None


@pytest.mark.parametrize("raw,expected", [(999, None), (0, None), (1000, 1000), (84882, 84882), (None, None)])
def test_international_aid_under_1000_is_dropped(raw, expected):
    out = b.cds_blocks(1, cache(merit={"merit_share": 0.1, "merit_avg": 5000, "avg_international_aid": raw}))
    assert out["merit"]["intl_aid_avg"] == expected


def test_admit_rate_is_a_percent_at_one_decimal_and_cds_first():
    cds = b.cds_blocks(1, cache(browser={"canonical_year": "2025-26", "acceptance_rate": 0.147896}))
    admit = b.admit_block(1, cds, {"APPLCN": "1000", "ADMSSN": "200"}, {})
    assert admit == {"rate_pct": 14.8, "source": "CDS 2025-26", "open_admission": False}
    # 14.96% must not hide under a "15.0%" label while counting as under 15
    edge = b.admit_block(1, {"admissions": None}, {"APPLCN": "10000", "ADMSSN": "1496"}, {})
    assert edge["rate_pct"] == 15.0
    open_adm = b.admit_block(1, {"admissions": None}, {}, {"OPENADMP": "1"})
    assert open_adm == {"rate_pct": None, "source": None, "open_admission": True}


def test_small_cohort_values_are_nulled_before_serialization():
    small = st.PooledCohort(n=21, completers=12, rest_n=900, rest_completers=700, years=3)
    block = b.group_block("black", small, hbcu_or_pbi=False)
    assert block == {"n": 21, "rate": None, "rest_n": 900, "gap": None, "gap_status": "too_few", "years": 3}
    assert "completers" not in json.dumps(block) and "shrunk" not in block
    over = b.overall_block(st.PooledCohort(29, 20, 0, 0, 2))
    assert over == {"n": 29, "rate": None, "years": 2}


def test_gap_ships_only_when_reportable():
    pool = st.PooledCohort(n=200, completers=150, rest_n=1800, rest_completers=1500, years=3)
    assert b.group_block("black", pool, hbcu_or_pbi=False)["gap"] == pytest.approx(75.0 - 83.3, abs=0.05)
    hbcu = b.group_block("black", pool, hbcu_or_pbi=True)
    assert hbcu["gap"] is None and hbcu["gap_status"] == "hbcu_pbi_mission"
    assert hbcu["rate"] == 75.0


def test_medical_share_labels():
    hd_med, hd_plain = {"MEDICAL": "1"}, {"MEDICAL": "2"}
    s_is = {"HRTOTLT": "1000", "HRBKAAT": "50", "HRHISPT": "60", "HRASIAT": "100", "HRNRALT": "20"}
    bundled = b.faculty_block(hd_med, s_is, {"EAPFT": "4000", "EAPFTMED": "1704"}, {})
    assert bundled["medical"] == "bundled" and bundled["medical_share_pct"] == 42.6
    separate = b.faculty_block(hd_med, s_is, {"EAPFT": "4000", "EAPFTMED": ""}, {})
    assert separate["medical"] == "separate_campus" and separate["medical_share_pct"] is None
    assert b.faculty_block(hd_plain, s_is, None, {})["medical"] == "none"
    assert b.faculty_block(hd_plain, s_is, None, {"STAT_S": "4"}) is None


def test_concept_counts_first_plus_second_majors_over_prefixes():
    by_cip = {"31.0501": [295, 87], "31.0505": [0, 0], "52.0201": [10, 1]}
    concept = {"cips": [], "prefixes": ["31.05"]}
    assert b.match_concept(by_cip, concept) == (295, 87)


def test_guard_payload_runs_on_serialized_bytes():
    leaked = {"schools": [{"unitid": 1, "grad": {"black": {"n": 10, "rate": 50.0}}, "pct": {}}]}
    with pytest.raises(st.BuildGuardError):
        b.guard_payload(b.dumps(leaked))
    with pytest.raises(st.BuildGuardError):
        b.guard_payload(b.dumps({"schools": [{"unitid": 1, "grad": {}, "pct": {}, "usn_rank": 3}]}))


def test_reconciliation_failure_stops_the_build():
    clean = {"2024:black": {"mismatches": []}}
    b.check_reconciliation(clean)
    with pytest.raises(st.BuildGuardError, match="reconciliation"):
        b.check_reconciliation({"2024:black": {"mismatches": [{"unitid": 1, "drv": 50, "raw": [4, 10]}]}})


def test_no_absolute_user_paths_in_the_builder():
    assert "/Users/" not in Path(b.__file__).read_text()
    assert b.DEFAULT_IPEDS_DIR == b.REPO_ROOT / "scratch" / "ipeds"
    assert b.DEFAULT_CDS_CACHE == b.REPO_ROOT / "scratch" / "discovery_v2" / "cds-cache.json"


# ---------------------------------------------------------------- Builder.record


def stub_builder(sfa: dict, efd: dict | None = None) -> b.Builder:
    """A Builder with one synthetic school loaded in memory (no files read)."""
    uid = 1
    builder = b.Builder.__new__(b.Builder)
    builder.hd = {uid: {"INSTNM": "Test University", "CITY": "Town", "STABBR": "MI", "CONTROL": "1",
                        "OBEREG": "3", "LOCALE": "13", "C21BASIC": "15", "MEDICAL": "2"}}
    builder.ic, builder.adm, builder.cost, builder.drvef = {}, {}, {}, {}
    builder.ef = {uid: {"EFTOTLT": "30000"}}
    builder.efd = {uid: efd or {"STUFACR": "15", "XSTUFACR": "R"}}
    builder.sfa = {uid: sfa}
    builder.scorecard, builder.s_is, builder.eap, builder.flags24 = {}, {}, {}, {}
    builder.cips, builder.bach_totals, builder.concepts, builder.nicknames = {}, {}, [], {}
    builder.acronyms = {}
    builder.cache = {"directory": {}, "browser": {}, "merit": {}, "cds": {}}
    return builder


def test_merge_aliases_keeps_nicknames_and_drops_repeated_acronyms():
    assert b.merge_aliases(["wm", "w&m"], ["wm", "william mary", "W-M"]) == ["wm", "w&m", "william mary"]
    assert b.merge_aliases([], ["nd", "notre dame"]) == ["nd", "notre dame"]


def test_record_merges_acronyms_by_unitid():
    builder = stub_builder({})
    builder.cache["directory"] = {"1": {"school_id": "test-university", "in_scope": True}}
    builder.nicknames = {"test-university": ["tu"]}
    builder.acronyms = {1: ["tu", "testu"]}
    assert builder.record(1, [])["aliases"] == ["tu", "testu"]


def test_load_acronyms_refuses_a_missing_file(tmp_path):
    with pytest.raises(FileNotFoundError):
        b.load_acronyms(tmp_path / "nope.json")


def test_refresh_aliases_rewrites_only_aliases(tmp_path):
    import shutil

    out = tmp_path / "v1"
    shutil.copytree(b.OUT_DIR, out)
    fixture = tmp_path / "parity.json"
    before = json.loads((out / "manifest.json").read_text())
    core_before = json.loads((out / before["files"]["core"]["file"]).read_text())["schools"]
    target = next(s for s in core_before if s["slug"] == "university-of-notre-dame")
    acronyms = tmp_path / "acronyms.json"
    acronyms.write_text(json.dumps({"schools": {str(target["unitid"]): {
        "school_id": target["slug"], "aliases": [{"token": "zzq", "source": "curated"}]}}}))

    assert b.refresh_aliases(out, fixture, acronyms) == 0

    after = json.loads((out / "manifest.json").read_text())
    assert {k: v for k, v in after.items() if k != "files"} == {k: v for k, v in before.items() if k != "files"}
    assert sorted(p.name for p in out.glob("schools-*.json")) == sorted(f["file"] for f in after["files"].values())
    core_after = json.loads((out / after["files"]["core"]["file"]).read_text())["schools"]
    for old, new in zip(core_before, core_after):
        assert {k: v for k, v in old.items() if k != "aliases"} == {k: v for k, v in new.items() if k != "aliases"}
    assert next(s for s in core_after if s["unitid"] == target["unitid"])["aliases"] == ["zzq"]
    parity = json.loads(fixture.read_text())
    assert parity["core_file"] == after["files"]["core"]["file"]
    assert parity["core_sha256"] == after["files"]["core"]["sha256"]


# University of Michigan-Ann Arbor, SFA2324: 4,340 of 7,426 full-time
# first-time students (58%) got institutional grants averaging $21,722.
UMICH_SFA = {"SCUGFFN": "7426", "SCFA2": "33730", "IGRNT_N": "4340", "IGRNT_P": "58", "IGRNT_T": "94274330", "IGRNT_A": "21722"}


def test_grant_per_student_uses_the_full_time_first_time_cohort():
    cost = stub_builder(UMICH_SFA).record(1, [])["cost"]
    assert cost["inst_grant_per_student"] == 12695  # 94,274,330 / 7,426
    st.assert_inst_grant_consistent([{"unitid": 1, "cost": cost}])


def test_grant_guard_catches_the_all_undergraduate_denominator():
    # Substituting SCFA2 (all undergraduates) for the cohort gives $2,795.
    wrong = {**UMICH_SFA, "SCUGFFN": UMICH_SFA["SCFA2"]}
    cost = stub_builder(wrong).record(1, [])["cost"]
    assert cost["inst_grant_per_student"] == 2795
    with pytest.raises(st.BuildGuardError, match="pct x avg"):
        st.assert_inst_grant_consistent([{"unitid": 1, "cost": cost}])


@pytest.mark.parametrize("raw,flag,expected", [("15", "R", 15), ("0", "R", None), ("-1", "R", None), ("15", "I", None)])
def test_student_faculty_ratio_must_be_reported_and_positive(raw, flag, expected):
    rec = stub_builder(UMICH_SFA, {"STUFACR": raw, "XSTUFACR": flag}).record(1, [])
    assert rec["campus"]["student_faculty_ratio"] == expected


@pytest.mark.parametrize("raw,expected", [(64.37, 64.4), ("100", 100.0), (0, 0.0), (100.5, None), (-2, None), ("n/a", None)])
def test_cds_campus_percents_are_bounded_and_rounded(raw, expected):
    out = b.cds_blocks(1, {"browser": {}, "merit": {}, "cds": {"1": {"f112_all_housing_pct": raw, "small_class_lt20_pct": 55}}})
    assert out["campus"]["housing_pct"] == expected


def test_top_level_inputs_name_their_release():
    assert set(b.TOP_LEVEL_RELEASES) == {"C2024_A", "scorecard-institution"}
    assert all("top-level" not in v for v in b.TOP_LEVEL_RELEASES.values())


def test_no_sat_range_when_the_filing_reports_a_zero_share():
    row = {"canonical_year": "2025-26", "sat_composite_p25": 1050, "sat_composite_p75": 1280}

    def sat(share):
        out = b.cds_blocks(1, cache(browser={**row, "sat_submit_rate": share}))["admissions"]
        return out["sat25"], out["sat75"]

    assert sat("0.0000") == (None, None)
    assert sat(0) == (None, None)
    assert sat(0.004) == (1050, 1280)
    assert sat(None) == (1050, 1280)


def test_a_cache_without_submit_shares_stops_the_build():
    b.require_submit_rates({"browser": {"1": {"sat_submit_rate": None}}})
    with pytest.raises(b.st.BuildGuardError):
        b.require_submit_rates({"browser": {"1": {"acceptance_rate": 0.5}}})


def test_export_class_size_share_is_unknown_when_either_band_is_missing():
    """Runs the export's own CASE expression, so an edit to it is what gets tested."""
    sql = (Path(b.__file__).parent / "export_cds_cache.sql").read_text()
    case = re.search(r"'small_class_lt20_pct', (case .*? end)\)\)", sql, re.S).group(1)

    def share(size_2_9, size_10_19):
        return sqlite3.connect(":memory:").execute(
            f"select {case} from (select ? as size_2_9, ? as size_10_19, 200 as sections)", (size_2_9, size_10_19)
        ).fetchone()[0]

    assert share(30, 70) == 50.0
    assert share(0, 70) == 35.0
    assert share(None, 70) is None
    assert share(30, None) is None
    assert share(None, None) is None


def test_approved_share_requires_matching_source_and_document():
    from tools.browser_backend.approved import library
    doc, item = next((i, f) for i, f in library()["bates"].items() if f["year"] == "2025-26")
    browser = dict(document_id=doc, school_id="bates", canonical_year=item["year"],
                   source_sha256=item["pdf"], latest_canonical_artifact_id=item["artifact"],
                   participation_status="published", acceptance_rate=.5)
    cache = {"browser": {"1": browser}, "cds": {}, "merit": {}}
    assert b.cds_blocks(1, cache)["campus"]["small_classes_pct"] == 65.2
    assert b.cds_blocks(1, cache)["admissions"]["admit_rate_pct"] == 14.8
    browser["source_sha256"] = "replacement"
    assert b.cds_blocks(1, cache)["campus"] is None
