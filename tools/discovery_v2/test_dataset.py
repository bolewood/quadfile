"""Checks on the committed dataset and the Python side of the parity fixture.

These run in CI without IPEDS downloads: they read only files in the repo.
"""

import json
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import ranker  # noqa: E402
import stats as st  # noqa: E402

ROOT = HERE.parents[1]
DATA = ROOT / "web" / "public" / "data" / "discovery" / "v1"
MANIFEST = json.loads((DATA / "manifest.json").read_text())
CORE = json.loads((DATA / MANIFEST["files"]["core"]["file"]).read_text())["schools"]
EXTENDED = json.loads((DATA / MANIFEST["files"]["extended"]["file"]).read_text())["schools"]
FIXTURE = json.loads((ROOT / "web" / "src" / "lib" / "__fixtures__" / "discovery-parity.json").read_text())


def test_manifest_matches_files():
    import hashlib

    for key, rows in (("core", CORE), ("extended", EXTENDED)):
        f = MANIFEST["files"][key]
        raw = (DATA / f["file"]).read_bytes()
        assert hashlib.sha256(raw).hexdigest() == f["sha256"]
        assert f["file"] == f"schools-{key}.{f['sha256'][:12]}.json"
        assert MANIFEST["counts"][key] == len(rows)
    assert sorted(p.name for p in DATA.glob("schools-*.json")) == sorted(
        MANIFEST["files"][k]["file"] for k in ("core", "extended")
    )


def test_universe_sizes():
    assert len(CORE) == 1608
    assert len(EXTENDED) == 514
    assert all(s["universe"] == "core" and not s["extended_reasons"] for s in CORE)
    assert all(s["universe"] == "extended" and s["extended_reasons"] for s in EXTENDED)
    assert all(s["control"] in (1, 2) for s in CORE + EXTENDED)  # no for-profits


def test_committed_files_pass_every_build_guard():
    for rows in (CORE, EXTENDED):
        st.assert_no_ranking_fields({"schools": rows})
        st.assert_small_cohorts_suppressed(rows)
        st.assert_gaps_gated(rows)
    st.assert_no_ranking_fields(MANIFEST)


def test_engineering_institutes_stay_in_core():
    by_id = {s["unitid"]: s for s in CORE}
    for unitid in (166683, 110404, 115409, 152318):  # MIT, Caltech, Harvey Mudd, Rose-Hulman
        assert unitid in by_id


def test_percentiles_are_integer_tenths():
    for s in CORE + EXTENDED:
        for v in s["pct"].values():
            assert v is None or (isinstance(v, int) and 0 <= v <= 1000)
        for degrees, second, depth in s["majors"].values():
            assert degrees > 0 and 0 <= second <= degrees and 0 <= depth <= 1000


def test_admit_rates_have_one_decimal():
    for s in CORE + EXTENDED:
        r = s["admit"]["rate_pct"]
        assert r is None or round(r, 1) == r


CASES = {c["id"]: c for c in FIXTURE["cases"]}
BY_ID = {s["unitid"]: s for s in CORE + EXTENDED}


def run(case, mode):
    pool = CORE + EXTENDED if case["universe"] == "all" else CORE
    return ranker.rank_schools(pool, case["filters"], case["weights"], mode)


def test_fixture_points_at_the_committed_files():
    for key in ("core", "extended"):
        assert FIXTURE[f"{key}_file"] == MANIFEST["files"][key]["file"]
        assert FIXTURE[f"{key}_sha256"] == MANIFEST["files"][key]["sha256"]
    assert len(FIXTURE["cases"]) == 12  # 6 personas + 6 edge cases


@pytest.mark.parametrize("case", FIXTURE["cases"], ids=lambda c: c["id"])
def test_python_ranker_reproduces_the_fixture_with_breakdowns(case):
    for mode, expected in FIXTURE["expected"][case["id"]].items():
        rows = run(case, mode)
        assert len(rows) == expected["match_count"]
        got = [
            {
                "unitid": r["unitid"],
                "missing_key_data": r["missing_key_data"],
                "breakdown": {k: r["breakdown"][k] for k in ("axes", "active_weight", "present_weight", "numerator")},
            }
            for r in rows[: ranker.TOP_N]
        ]
        assert got == expected["top"]


def test_balanced_cap_never_lifts_missing_rows_over_complete_ones():
    rows = run(CASES["cap_vs_missing"], "balanced")
    flags = [r["missing_key_data"] for r in rows]
    assert any(flags) and flags == sorted(flags)  # every complete row before every incomplete row
    first_missing = flags.index(True)
    assert first_missing < ranker.TOP_N  # the case really has missing rows inside the top 20
    pushed = [r for r in rows[:first_missing] if ranker.is_selective(BY_ID[r["unitid"]])]
    assert len(pushed) > ranker.BALANCED_MAX_SELECTIVE  # and capped selective rows ahead of them


def test_no_priorities_stays_a_to_z_in_every_mode():
    case = CASES["browse_a_to_z"]
    unconstrained = [r["unitid"] for r in run(case, "unconstrained")]
    top = unconstrained[: ranker.TOP_N]
    assert sum(ranker.is_selective(BY_ID[u]) for u in top) > ranker.BALANCED_MAX_SELECTIVE
    assert [r["unitid"] for r in run(case, "balanced")] == unconstrained
    names = [BY_ID[u]["name"] for u in unconstrained]
    assert names == sorted(names)


def test_edge_cases_cover_what_they_claim():
    def top(cid, mode="unconstrained"):
        return run(CASES[cid], mode)[: ranker.TOP_N]

    assert any(BY_ID[r["unitid"]]["universe"] == "extended" for r in top("extended_small_low_debt"))
    scores = [(r["breakdown"]["numerator"], r["breakdown"]["present_weight"]) for r in top("residential_ties")]
    assert any(a[0] * b[1] == b[0] * a[1] for a, b in zip(scores, scores[1:]))  # exact ties broken by grad rate / unitid
    axes = top("hsi_two_groups")[0]["breakdown"]["axes"]
    assert {a["axis"] for a in axes} >= {"outcome_hispanic", "outcome_pell", "community_hispanic", "community_pell"}


def test_two_groups_share_one_community_slot():
    weights = {**ranker_defaults(), "groups": ["hispanic", "pell"], "outcomes": "high", "netPrice": "high"}
    axes = ranker.active_axes(weights, {})
    assert axes == [("outcome_hispanic", "high", 2), ("outcome_pell", "high", 2), ("net_price_avg", "high", 4)]
    one = ranker.active_axes({**weights, "groups": ["pell"]}, {})
    assert one == [("outcome_pell", "high", 2), ("net_price_avg", "high", 2)]


def test_any_selected_group_missing_a_high_axis_is_flagged():
    def school(uid, hisp, pell):
        return {"unitid": uid, "name": str(uid), "majors": {}, "badges": [], "admit": {"rate_pct": 50.0},
                "grad": {"overall": {"rate": 50.0}}, "cds": {},
                "pct": {"outcome_hispanic": hisp, "outcome_pell": pell, "net_price_avg": 500}}

    weights = {**ranker_defaults(), "groups": ["hispanic", "pell"], "outcomes": "high", "netPrice": "high"}
    rows = ranker.rank_schools([school(1, None, 1000), school(2, 100, 100)], {}, weights, "unconstrained")
    assert [(r["unitid"], r["missing_key_data"]) for r in rows] == [(2, False), (1, True)]


def test_balanced_mode_caps_selective_schools_for_the_prestige_persona():
    p = CASES["prestige_cs_earnings"]

    def selective(mode):
        return sum(ranker.is_selective(BY_ID[r["unitid"]]) for r in run(p, mode)[: ranker.TOP_N])

    assert selective("unconstrained") > 5
    assert selective("balanced") == 5
    assert selective("exclude_under_15") == 0


def test_missing_high_axis_sorts_below_complete_matches():
    def school(uid, pell_pct, price_pct):
        return {"unitid": uid, "name": str(uid), "majors": {}, "badges": [], "admit": {"rate_pct": 50.0},
                "grad": {"overall": {"rate": 50.0}}, "cds": {},
                "pct": {"outcome_pell": pell_pct, "net_price_avg": price_pct, "low_debt": price_pct}}

    weights = {**ranker_defaults(), "groups": ["pell"], "outcomes": "high", "netPrice": "high", "lowDebt": "nice"}
    rows = ranker.rank_schools([school(1, None, 1000), school(2, 10, 10)], {}, weights, "unconstrained")
    assert [(r["unitid"], r["missing_key_data"]) for r in rows] == [(2, False), (1, True)]


def ranker_defaults():
    return {k: "off" for k in ("outcomes", "community", "overallGrad", "majorDepth", "residential",
                                "smallClasses", "netPrice", "instGrant", "lowDebt", "earnings")} | {
        "groups": [], "netPriceBracket": "avg"}


def test_cleared_admit_band_is_no_filter():
    no_rate = {"unitid": 1, "admit": {"rate_pct": None, "open_admission": False}, "majors": {}, "badges": [], "cds": {}}
    assert ranker.passes_filters(no_rate, {"admitBand": {"min": None, "max": None}})
    assert not ranker.passes_filters(no_rate, {"admitBand": {"min": 25, "max": None}})


def test_grant_figures_satisfy_the_pct_times_average_identity():
    st.assert_inst_grant_consistent(CORE + EXTENDED)
    umich = BY_ID[170976]["cost"]
    assert umich["inst_grant_per_student"] == 12695
