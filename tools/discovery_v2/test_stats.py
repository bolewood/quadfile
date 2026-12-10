"""Unit tests for the PRD 049 statistics and build guards (synthetic inputs only)."""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))

import stats as st  # noqa: E402


def gr_row(**cols):
    return {k: str(v) for k, v in cols.items()}


# ---------------------------------------------------------------- cohorts


def test_missing_completer_row_means_zero_completers_not_a_missing_year():
    g8 = gr_row(GRTOTLT=40, GRBKAAT=10)
    year = st.gr_cohort_year(g8, None, "GRBKAAT")
    assert year == st.CohortYear(sub_den=10, sub_num=0, rest_den=30, rest_num=0)


def test_no_cohort_row_is_a_missing_year():
    assert st.gr_cohort_year(None, gr_row(GRTOTLT=5, GRBKAAT=1), "GRBKAAT") is None


def test_inconsistent_counts_are_rejected():
    assert st.gr_cohort_year(gr_row(GRTOTLT=10, GRBKAAT=5), gr_row(GRTOTLT=4, GRBKAAT=6), "GRBKAAT") is None


def test_pell_comparison_group_is_ss_plus_nr_not_nr_alone():
    row = gr_row(PGADJCT=100, PGCMBAC=60, SSADJCT=50, SSCMBAC=30, NRADJCT=150, NRCMBAC=135)
    year = st.pell_cohort_year(row)
    assert (year.rest_den, year.rest_num) == (200, 165)
    pooled = st.pool_years([year])
    # 60% vs (30+135)/(50+150) = 82.5%, not 135/150 = 90%
    assert st.gap_points(pooled) == pytest.approx(60.0 - 82.5)


def test_pooling_sums_raw_counts_and_counts_years():
    a = st.CohortYear(10, 9, 90, 80)
    b = st.CohortYear(20, 10, 80, 60)
    pooled = st.pool_years([a, None, b])
    assert (pooled.n, pooled.completers, pooled.rest_n, pooled.rest_completers, pooled.years) == (30, 19, 170, 140, 2)
    assert pooled.rate == pytest.approx(100 * 19 / 30)


def test_imputed_gr_years_are_dropped():
    assert st.year_is_imputed({"STAT_GR": "2"}) and st.year_is_imputed({"STAT_GR": "4"})
    assert not st.year_is_imputed({"STAT_GR": "1"}) and not st.year_is_imputed(None)


# ---------------------------------------------------------------- shrinkage


def test_shrinkage_is_continuous_with_k15_and_the_group_prior():
    assert st.SHRINK_K == 15
    # 90% of 30 toward a 60% prior: (30*90 + 15*60) / 45 = 80
    assert st.shrink(27, 30, 60.0) == pytest.approx(80.0)
    # no cliff between 89 and 90 students
    assert abs(st.shrink(80, 89, 60.0) - st.shrink(81, 90, 60.0)) < 0.5


# ---------------------------------------------------------------- gap gates


def cohort(n, rest_n, completers=None, rest_completers=None):
    return st.PooledCohort(n, completers if completers is not None else n // 2, rest_n,
                           rest_completers if rest_completers is not None else rest_n // 2, 3)


@pytest.mark.parametrize(
    "group,n,rest_n,hbcu,expected",
    [
        ("black", 29, 500, False, st.GAP_TOO_FEW),
        ("black", 89, 500, False, st.GAP_SMALL_SUBGROUP),
        ("black", 90, 89, False, st.GAP_SMALL_REST),
        ("black", 90, 90, False, st.GAP_REPORTABLE),
        ("black", 3000, 900, True, st.GAP_HBCU_PBI),
        ("hispanic", 3000, 1200, True, st.GAP_REPORTABLE),  # HBCU/PBI rule is Black-only
        ("hispanic", 750, 250, False, st.GAP_EXTREME_MAJORITY),  # exactly 75%
        ("hispanic", 740, 260, False, st.GAP_REPORTABLE),  # 25-74% HSIs keep their gap
        ("intl", 800, 200, False, st.GAP_EXTREME_MAJORITY),
        # Pell majority schools keep the gap whenever rest_n >= 90
        ("pell", 3999, 2860, False, st.GAP_REPORTABLE),  # CUNY Hunter-like, 58% Pell
        ("pell", 1962, 640, False, st.GAP_REPORTABLE),  # CUNY Lehman-like, 75.4% Pell
        ("pell", 900, 89, False, st.GAP_SMALL_REST),
    ],
)
def test_gap_status(group, n, rest_n, hbcu, expected):
    assert st.gap_status(group, cohort(n, rest_n), hbcu) == expected


# ---------------------------------------------------------------- reconciliation


def test_nces_rounding_accepts_half_up_or_half_even_only():
    assert st.nces_rounding_matches(1, 8, 13)  # 12.5 -> 13 half-up
    assert st.nces_rounding_matches(1, 8, 12)  # 12.5 -> 12 half-even
    assert not st.nces_rounding_matches(1, 8, 14)
    assert st.nces_rounding_matches(693, 829, 84)  # 83.59


# ---------------------------------------------------------------- percentiles


def test_percentile_is_mid_rank_in_tenths_and_direction_aware():
    scale = st.PercentileScale([10, 20, 20, 30, 40])
    assert [scale.tenths(v) for v in (10, 20, 30, 40)] == [0, 375, 750, 1000]
    lower = st.PercentileScale([10, 20, 30], higher_is_better=False)
    assert [lower.tenths(v) for v in (10, 20, 30)] == [1000, 500, 0]
    assert scale.tenths(None) is None


def test_outside_values_land_on_the_reference_scale():
    scale = st.PercentileScale([10, 20, 30, 40, 50])
    assert scale.tenths(5) == 0
    assert scale.tenths(99) == 1000
    assert scale.tenths(25) == 375  # halfway between 20 (250) and 30 (500)
    assert scale.tenths(20) == 250  # same as a member with that value


def test_rank_of_log1p_equals_rank_of_count():
    import math

    counts = [1, 5, 44, 102, 318, 382]
    raw = st.PercentileScale(counts)
    logged = st.PercentileScale([math.log1p(c) for c in counts])
    assert [raw.tenths(c) for c in counts] == [logged.tenths(math.log1p(c)) for c in counts]


# ---------------------------------------------------------------- guards


def school(unitid=1, **grad):
    return {"unitid": unitid, "grad": grad, "pct": {}}


def test_small_cohort_guard_catches_any_leaked_value():
    ok = school(black={"n": 21, "rate": None, "gap": None, "gap_status": "too_few", "rest_n": 900})
    st.assert_small_cohorts_suppressed([ok])
    for key, value in (("rate", 57.1), ("gap", -3.0), ("completers", 12), ("shrunk", 60.0)):
        bad = school(black={"n": 21, "rate": None, "gap": None, "rest_n": 900, key: value})
        with pytest.raises(st.BuildGuardError):
            st.assert_small_cohorts_suppressed([bad])
    leaked_pct = {**ok, "pct": {"outcome_black": 400}}
    with pytest.raises(st.BuildGuardError):
        st.assert_small_cohorts_suppressed([leaked_pct])
    # No cohort at all (grad[group] is None) must not carry a percentile either.
    for key in ("outcome_hispanic", "overall_grad"):
        with pytest.raises(st.BuildGuardError):
            st.assert_small_cohorts_suppressed([{"unitid": 2, "grad": {"hispanic": None}, "pct": {key: 500}}])
    st.assert_small_cohorts_suppressed([{"unitid": 2, "grad": {"hispanic": None}, "pct": {"outcome_hispanic": None, "earnings": 500}}])


def test_gap_guard_rederives_mission_and_majority_rules_from_raw_fields():
    # Labelled "reportable" but contradicted by the shipped badges and counts.
    hbcu = {**school(black={"n": 3000, "rest_n": 900, "gap": 2.0, "gap_status": "reportable"}), "badges": ["hbcu"]}
    pbi = {**school(black={"n": 300, "rest_n": 900, "gap": 2.0, "gap_status": "reportable"}), "badges": ["pbi"]}
    majority = school(hispanic={"n": 750, "rest_n": 250, "gap": 2.0, "gap_status": "reportable"})
    for bad in (hbcu, pbi, majority):
        with pytest.raises(st.BuildGuardError):
            st.assert_gaps_gated([bad])
    # Pell majority (CUNY Lehman-like) and HSI Hispanic gaps are allowed.
    st.assert_gaps_gated([school(pell={"n": 1962, "rest_n": 640, "gap": 1.9, "gap_status": "reportable"})])
    st.assert_gaps_gated([{**school(hispanic={"n": 740, "rest_n": 260, "gap": 1.0, "gap_status": "reportable"}), "badges": ["hsi"]}])


def test_gap_guard_requires_both_sides_90_and_reportable():
    good = school(pell={"n": 90, "rest_n": 90, "gap": -1.0, "gap_status": "reportable"})
    st.assert_gaps_gated([good])
    for g in (
        {"n": 90, "rest_n": 89, "gap": -1.0, "gap_status": "reportable"},
        {"n": 3000, "rest_n": 900, "gap": -1.0, "gap_status": "hbcu_pbi_mission"},
    ):
        with pytest.raises(st.BuildGuardError):
            st.assert_gaps_gated([school(black=g)])


@pytest.mark.parametrize("key", ["usn", "usn_rank", "rank_usn", "us_news", "usnews25", "us_news_rank", "usnRank", "USNews", "rankUsn", "myUsNews", "US_NEWS", "usn-2025", "usnwr_rank", "USNWR", "rankUsnwr"])
def test_ranking_key_guard_rejects_proprietary_fields_anywhere(key):
    with pytest.raises(st.BuildGuardError):
        st.assert_no_ranking_fields({"schools": [{"unitid": 1, "cds": {"admissions": {key: 1}}}]})


def test_ranking_key_guard_allows_ordinary_keys():
    st.assert_no_ranking_fields({"schools": [{"unitid": 1, "rank_order": 3, "unused": 1, "business": 2, "campus_news": 4, "focusNews": 5, "usage": 6}]})


def test_spd15_guard():
    base = [f"GR{c}T" for c in st.RACE_CODES_SPD15_PRE] + ["UNITID", "GRTYPE", "GRBKAAM", "GRBKAAW"]
    st.assert_race_columns_stable({2022: base, 2023: base, 2024: base})
    with pytest.raises(st.BuildGuardError, match="SPD-15"):
        st.assert_race_columns_stable({2022: base, 2023: base, 2024: base + ["GRMENAT"]})
    with pytest.raises(st.BuildGuardError):
        st.assert_race_columns_stable({2022: base, 2023: [c for c in base if c != "GRNHPIT"], 2024: base})


def test_inst_grant_guard_tolerates_rounding_only():
    ok = {"unitid": 1, "cost": {"inst_grant_pct": 58.0, "inst_grant_avg": 21722, "inst_grant_per_student": 12695}}
    st.assert_inst_grant_consistent([ok])
    st.assert_inst_grant_consistent([{"unitid": 2, "cost": {"inst_grant_pct": 0.0, "inst_grant_avg": 0, "inst_grant_per_student": 0}}])
    bad = {"unitid": 3, "cost": {"inst_grant_pct": 58.0, "inst_grant_avg": 21722, "inst_grant_per_student": 12000}}
    with pytest.raises(st.BuildGuardError):
        st.assert_inst_grant_consistent([bad])
