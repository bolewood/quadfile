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


@pytest.mark.parametrize("persona", FIXTURE["personas"], ids=lambda p: p["id"])
def test_python_ranker_reproduces_the_fixture(persona):
    assert FIXTURE["core_sha256"] == MANIFEST["files"]["core"]["sha256"]
    for mode, expected in FIXTURE["expected"][persona["id"]].items():
        rows = ranker.rank_schools(CORE, persona["filters"], persona["weights"], mode)
        assert len(rows) == expected["match_count"]
        got = [{"unitid": r["unitid"], "missing_key_data": r["missing_key_data"]} for r in rows[: ranker.TOP_N]]
        assert got == expected["top"]


def test_balanced_mode_caps_selective_schools_for_the_prestige_persona():
    p = next(x for x in FIXTURE["personas"] if x["id"] == "prestige_cs_earnings")
    by_id = {s["unitid"]: s for s in CORE}

    def selective(mode):
        rows = ranker.rank_schools(CORE, p["filters"], p["weights"], mode)[: ranker.TOP_N]
        return sum(ranker.is_selective(by_id[r["unitid"]]) for r in rows)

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
