"""Pure statistics and guard functions for the PRD 049 discovery dataset.

Nothing here reads files. build_discovery_dataset.py feeds it parsed IPEDS
rows; the tests feed it synthetic ones.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from decimal import ROUND_HALF_EVEN, ROUND_HALF_UP, Decimal
from typing import Any, Iterable, Mapping, Optional, Sequence

# Pooled cohorts below this size never ship a rate, a gap or a percentile.
MIN_REPORT_N = 30
# Both sides of a gap need at least this many students.
MIN_GAP_N = 90
# Empirical-Bayes prior strength (pseudo-students at the group median).
SHRINK_K = 15
# Race/ethnicity or international gap is withheld at or above this cohort share.
EXTREME_MAJORITY_PCT = 75.0
# FLAGS{year}.STAT_GR values meaning the whole GR survey was imputed.
IMPUTED_STAT_GR = {"2", "4"}

GAP_REPORTABLE = "reportable"
GAP_TOO_FEW = "too_few"
GAP_SMALL_SUBGROUP = "small_subgroup"
GAP_SMALL_REST = "small_rest"
GAP_HBCU_PBI = "hbcu_pbi_mission"
GAP_EXTREME_MAJORITY = "extreme_majority"

_MISSING_TOKENS = {"", ".", "NULL", "null", "NA", "PrivacySuppressed", "PS"}


def parse_float(val: Any) -> Optional[float]:
    if val is None:
        return None
    s = str(val).strip()
    if s in _MISSING_TOKENS:
        return None
    try:
        f = float(s)
    except ValueError:
        return None
    return None if math.isnan(f) else f


def parse_int(val: Any) -> Optional[int]:
    f = parse_float(val)
    return None if f is None else int(round(f))


def parse_nonneg_int(val: Any) -> Optional[int]:
    """IPEDS uses negative codes (-1, -2) for 'not applicable'; treat as missing."""
    n = parse_int(val)
    return None if n is None or n < 0 else n


def round_half_up(x: float, digits: int = 1) -> float:
    q = Decimal(1).scaleb(-digits)
    return float(Decimal(repr(x)).quantize(q, rounding=ROUND_HALF_UP))


def median(values: Sequence[float]) -> float:
    s = sorted(values)
    if not s:
        raise ValueError("median of empty sequence")
    mid = len(s) // 2
    return s[mid] if len(s) % 2 else (s[mid - 1] + s[mid]) / 2.0


# --------------------------------------------------------------------------
# Graduation cohorts
# --------------------------------------------------------------------------


@dataclass(frozen=True)
class CohortYear:
    """One entering class: the subgroup and the rest of the same cohort."""

    sub_den: int
    sub_num: int
    rest_den: int
    rest_num: int


def gr_cohort_year(
    g8: Optional[Mapping[str, str]],
    g12: Optional[Mapping[str, str]],
    column: str,
) -> Optional[CohortYear]:
    """Build one year from GR rows (GRTYPE=8 adjusted cohort, GRTYPE=12 completers).

    IPEDS writes no GRTYPE=12 row when a school had no bachelor's completers,
    so a GRTYPE=8 row without a GRTYPE=12 row means 0 completers, not a
    missing year (this is what makes GR reconcile with DRVGR exactly).
    """
    if g8 is None:
        return None
    sub_den = parse_nonneg_int(g8.get(column))
    tot_den = parse_nonneg_int(g8.get("GRTOTLT"))
    if g12 is None:
        sub_num, tot_num = 0, 0
    else:
        sub_num = parse_nonneg_int(g12.get(column))
        tot_num = parse_nonneg_int(g12.get("GRTOTLT"))
    if None in (sub_den, tot_den, sub_num, tot_num) or not tot_den:
        return None
    rest_den, rest_num = tot_den - sub_den, tot_num - sub_num
    if not (0 <= sub_num <= sub_den and 0 <= rest_num <= rest_den):
        return None
    return CohortYear(sub_den, sub_num, rest_den, rest_num)


def pell_cohort_year(row: Optional[Mapping[str, str]]) -> Optional[CohortYear]:
    """GR*_PELL_SSL, PSGRTYPE=2: Pell vs. everyone else.

    The comparison group is Subsidized-Loan-without-Pell (SS) plus
    neither (NR). NR alone overstates the non-Pell rate.
    """
    if row is None:
        return None
    vals = [parse_nonneg_int(row.get(c)) for c in ("PGADJCT", "PGCMBAC", "SSADJCT", "SSCMBAC", "NRADJCT", "NRCMBAC")]
    if None in vals:
        return None
    pg_a, pg_c, ss_a, ss_c, nr_a, nr_c = vals  # type: ignore[misc]
    if pg_c > pg_a or ss_c > ss_a or nr_c > nr_a or pg_a + ss_a + nr_a == 0:
        return None
    return CohortYear(pg_a, pg_c, ss_a + nr_a, ss_c + nr_c)


@dataclass(frozen=True)
class PooledCohort:
    n: int
    completers: int
    rest_n: int
    rest_completers: int
    years: int

    @property
    def rate(self) -> Optional[float]:
        return 100.0 * self.completers / self.n if self.n else None

    @property
    def rest_rate(self) -> Optional[float]:
        return 100.0 * self.rest_completers / self.rest_n if self.rest_n else None

    @property
    def cohort_share_pct(self) -> Optional[float]:
        total = self.n + self.rest_n
        return 100.0 * self.n / total if total else None


def pool_years(years: Iterable[Optional[CohortYear]]) -> Optional[PooledCohort]:
    used = [y for y in years if y is not None]
    if not used:
        return None
    return PooledCohort(
        n=sum(y.sub_den for y in used),
        completers=sum(y.sub_num for y in used),
        rest_n=sum(y.rest_den for y in used),
        rest_completers=sum(y.rest_num for y in used),
        years=len(used),
    )


def year_is_imputed(flags_row: Optional[Mapping[str, str]]) -> bool:
    return str((flags_row or {}).get("STAT_GR", "")).strip() in IMPUTED_STAT_GR


def shrink(completers: int, n: int, mu: float, k: float = SHRINK_K) -> float:
    """(n * r + k * mu) / (n + k), with r = completers / n in percent."""
    return (100.0 * completers + k * mu) / (n + k)


def gap_status(group: str, cohort: PooledCohort, hbcu_or_pbi: bool) -> str:
    """Why a gap is or is not published. The gap is display-only, never scored."""
    if cohort.n < MIN_REPORT_N:
        return GAP_TOO_FEW
    if cohort.n < MIN_GAP_N:
        return GAP_SMALL_SUBGROUP
    if group == "black" and hbcu_or_pbi:
        return GAP_HBCU_PBI
    share = cohort.cohort_share_pct
    if group != "pell" and share is not None and share >= EXTREME_MAJORITY_PCT:
        return GAP_EXTREME_MAJORITY
    if cohort.rest_n < MIN_GAP_N:
        return GAP_SMALL_REST
    return GAP_REPORTABLE


def gap_points(cohort: PooledCohort) -> float:
    """Subgroup rate minus rest-of-cohort rate, from the raw pooled sums."""
    return 100.0 * cohort.completers / cohort.n - 100.0 * cohort.rest_completers / cohort.rest_n


# --------------------------------------------------------------------------
# Reconciliation against NCES derived rates
# --------------------------------------------------------------------------


def nces_rounding_matches(num: int, den: int, derived: int) -> bool:
    """NCES derived rates are integers; accept half-up or half-even rounding."""
    exact = Decimal(num) * 100 / Decimal(den)
    return derived in {
        int(exact.quantize(Decimal(1), rounding=ROUND_HALF_UP)),
        int(exact.quantize(Decimal(1), rounding=ROUND_HALF_EVEN)),
    }


# --------------------------------------------------------------------------
# Fixed-universe percentiles
# --------------------------------------------------------------------------


class PercentileScale:
    """Mid-rank percentile of a value against a fixed reference distribution.

    Returned as integer tenths (0..1000) so Python and TypeScript sum
    identical integers. For a member of the reference this is the
    tie-averaged rank / (n - 1); a value from outside the reference
    (an extended-universe school) lands on the same scale.
    """

    def __init__(self, reference: Iterable[float], higher_is_better: bool = True):
        self.sign = 1.0 if higher_is_better else -1.0
        self.ref = sorted(self.sign * v for v in reference)

    def __len__(self) -> int:
        return len(self.ref)

    def tenths(self, value: Optional[float]) -> Optional[int]:
        if value is None or not self.ref:
            return None
        n = len(self.ref)
        if n == 1:
            return 500
        v = self.sign * value
        less = _bisect_left(self.ref, v)
        equal = _bisect_right(self.ref, v) - less
        mid = less + 0.5 * equal - 0.5
        return int(math.floor(1000.0 * min(max(mid, 0.0), n - 1) / (n - 1) + 0.5))


def _bisect_left(a: list, x: float) -> int:
    lo, hi = 0, len(a)
    while lo < hi:
        m = (lo + hi) // 2
        if a[m] < x:
            lo = m + 1
        else:
            hi = m
    return lo


def _bisect_right(a: list, x: float) -> int:
    lo, hi = 0, len(a)
    while lo < hi:
        m = (lo + hi) // 2
        if x < a[m]:
            hi = m
        else:
            lo = m + 1
    return lo


# --------------------------------------------------------------------------
# Build guards. Each raises BuildGuardError; the build exits non-zero.
# --------------------------------------------------------------------------


class BuildGuardError(RuntimeError):
    pass


# Third-party proprietary ranking keys must never enter the schema. Keys are
# split into words on "_", "-", digits and camelCase humps, then checked for a
# "usn" / "usnwr" word or a "us" + "news" pair: usn_rank, rank_usn, usnews25,
# rankUsn, USNWR, myUsNews and US_NEWS fail; business, campus_news and
# focus_news pass.
_KEY_WORD = re.compile(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+")


def _is_ranking_key(key: str) -> bool:
    words = [w.lower() for w in _KEY_WORD.findall(key)]
    joined = {a + b for a, b in zip(words, words[1:])}
    return bool({"usn", "usnwr", "usnews"} & (set(words) | joined))


RACE_CODES_SPD15_PRE = frozenset({"AIAN", "ASIA", "BKAA", "HISP", "NHPI", "WHIT", "2MOR", "UNKN", "NRAL", "TOTL"})
_GR_RACE_COLUMN = re.compile(r"^GR([A-Z0-9]{4})T$")


def walk_keys(obj: Any, path: str = "$") -> Iterable[tuple[str, str]]:
    if isinstance(obj, dict):
        for k, v in obj.items():
            yield path, k
            yield from walk_keys(v, f"{path}.{k}")
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            yield from walk_keys(v, f"{path}[{i}]")


def assert_no_ranking_fields(payload: Any) -> None:
    bad = [f"{p}.{k}" for p, k in walk_keys(payload) if _is_ranking_key(k)]
    if bad:
        raise BuildGuardError(f"proprietary ranking field(s) in output: {bad[:5]}")


def assert_race_columns_stable(headers_by_year: Mapping[int, Iterable[str]]) -> None:
    """Fail if the GR race/ethnicity categories differ from the 1997 OMB set in any pooled year.

    OMB SPD-15 (2024) adds a Middle Eastern or North African category and a
    combined race/ethnicity question; pooling across that change would mix
    incomparable groups.
    """
    for year, header in sorted(headers_by_year.items()):
        codes = {m.group(1) for c in header if (m := _GR_RACE_COLUMN.match(c.upper()))}
        if codes != RACE_CODES_SPD15_PRE:
            extra = sorted(codes - RACE_CODES_SPD15_PRE)
            missing = sorted(RACE_CODES_SPD15_PRE - codes)
            raise BuildGuardError(
                f"GR{year} race/ethnicity columns changed (added {extra}, missing {missing}); "
                "the pooled window may cross the OMB SPD-15 transition"
            )


def assert_small_cohorts_suppressed(schools: Iterable[Mapping[str, Any]]) -> None:
    """No pooled cohort under MIN_REPORT_N may carry a rate, count, gap or percentile."""
    leaks: list[str] = []
    for s in schools:
        grad = s.get("grad") or {}
        pct = s.get("pct") or {}
        # No cohort at all: no outcome percentile either.
        for key, value in pct.items():
            group = "overall" if key == "overall_grad" else key[len("outcome_"):] if key.startswith("outcome_") else None
            if group is not None and value is not None and not isinstance(grad.get(group), dict):
                leaks.append(f"{s.get('unitid')}.pct.{key}")
        for group, g in grad.items():
            if not isinstance(g, dict):
                continue
            n = g.get("n")
            if n is not None and n >= MIN_REPORT_N:
                continue
            for key in ("rate", "shrunk", "completers", "gap", "rest_rate"):
                if g.get(key) is not None:
                    leaks.append(f"{s.get('unitid')}.{group}.{key}")
            pct_key = "overall_grad" if group == "overall" else f"outcome_{group}"
            if (s.get("pct") or {}).get(pct_key) is not None:
                leaks.append(f"{s.get('unitid')}.pct.{pct_key}")
    if leaks:
        raise BuildGuardError(f"{len(leaks)} small-cohort value(s) would ship: {leaks[:5]}")


def assert_gaps_gated(schools: Iterable[Mapping[str, Any]]) -> None:
    """Every published gap passes the gate, re-derived from the shipped raw fields.

    The status label is not trusted on its own: both sides need MIN_GAP_N,
    a Black gap never ships at an HBCU or PBI, and a race or international
    gap never ships when the group is EXTREME_MAJORITY_PCT+ of the cohort.
    """
    bad: list[str] = []
    for s in schools:
        mission = bool({"hbcu", "pbi"} & set(s.get("badges") or []))
        for group, g in (s.get("grad") or {}).items():
            if not isinstance(g, dict) or g.get("gap") is None:
                continue
            n, rest_n = g.get("n") or 0, g.get("rest_n") or 0
            share = 100.0 * n / (n + rest_n) if n + rest_n else 0.0
            if (
                g.get("gap_status") != GAP_REPORTABLE
                or n < MIN_GAP_N
                or rest_n < MIN_GAP_N
                or (group == "black" and mission)
                or (group != "pell" and share >= EXTREME_MAJORITY_PCT)
            ):
                bad.append(f"{s.get('unitid')}.{group}")
    if bad:
        raise BuildGuardError(f"{len(bad)} gap(s) published outside the gate: {bad[:5]}")


def assert_inst_grant_consistent(schools: Iterable[Mapping[str, Any]]) -> None:
    """Grant aid per first-year must equal (recipient share x average award).

    IGRNT_P is a whole percent and IGRNT_A whole dollars, so the identity
    holds to within half a percentage point of the average award plus a
    dollar. A per-student figure divided by the wrong cohort (for example all
    undergraduates, SCFA2, instead of the full-time first-time cohort) misses
    by a multiple and fails here.
    """
    bad: list[str] = []
    for s in schools:
        cost = s.get("cost") or {}
        pct, avg, per = cost.get("inst_grant_pct"), cost.get("inst_grant_avg"), cost.get("inst_grant_per_student")
        if per is None or not pct or not avg:
            continue
        if abs(per - pct / 100.0 * avg) > 0.005 * avg + 1:
            bad.append(f"{s.get('unitid')}: {per} vs {pct}% x {avg}")
    if bad:
        raise BuildGuardError(f"{len(bad)} institutional grant figure(s) fail pct x avg: {bad[:5]}")
