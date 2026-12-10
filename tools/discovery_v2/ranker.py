"""Reference ordering engine for the PRD 049 discovery dataset.

Mirror of web/src/lib/discovery-ranker.ts. It reads the serialized school
records (the same JSON the browser loads), so the two implementations agree
by construction on inputs; test_dataset.py and discovery-ranker.test.ts pin
that they agree on outputs.

Rules (kept identical in both languages):
- Hard filters only include or exclude. They never recompute a percentile.
- Score = sum(weight * percentile_tenths) / sum(weight) over the active axes
  a school has data for. Levels: off 0, nice 1, high 2. Integers only, and
  scores are compared by cross-multiplication, so there is no float drift.
- Community groups share one slot: with k groups selected, each group's
  outcome and presence axes keep their level weight and every other axis is
  multiplied by k. That is the same as giving each group 1/k of the weight,
  so choosing two groups never outweighs cost, major or campus 2:1.
- A school is flagged missing_key_data, and sorted after every complete
  school, when it lacks any axis set to "high" (with several groups, any
  selected group's High axis) or has data for less than half of the active
  weight. Missing "nice" axes otherwise drop out of its denominator.
- Ties: overall graduation rate (desc, missing last), then unitid (asc).
- With no active priority the order is by name, then unitid.
- Selectivity: "balanced" keeps at most 5 schools with an admit rate under
  15.0% in the top 20 among complete schools (the rest move below position
  20, in order, still ahead of every missing_key_data school). With no
  active priority the list stays A-Z and no cap applies;
  "exclude_under_15" drops schools with a published admit rate under 15.0%
  (a school with no admit rate is kept); "unconstrained" does neither.
"""

from __future__ import annotations

from functools import cmp_to_key
from typing import Any, Mapping, Optional, Sequence

GROUPS = ("black", "hispanic", "pell", "intl", "asian")
LEVEL_WEIGHT = {"off": 0, "nice": 1, "high": 2}
NET_PRICE_BRACKETS = ("avg", "0_48k", "48_75k", "75_110k", "110k_plus")
TOP_N = 20
BALANCED_MAX_SELECTIVE = 5
SELECTIVE_CUTOFF_PCT = 15.0
LOCALE_BUCKETS = {
    "city": {11, 12},
    "suburb": {21, 22, 23},
    "town": {13, 31, 32, 33},
    "rural": {41, 42, 43},
}
SMALL_CLASSES_MIN_PCT = 50.0


def size_bucket(ug: Optional[int]) -> Optional[str]:
    if ug is None:
        return None
    if ug < 3000:
        return "small"
    return "mid" if ug < 15000 else "large"


def locale_bucket(code: Optional[int]) -> Optional[str]:
    for name, codes in LOCALE_BUCKETS.items():
        if code in codes:
            return name
    return None


def effective_admit_rate(school: Mapping[str, Any]) -> Optional[float]:
    """Published admit rate; open-admission schools count as 100%."""
    admit = school.get("admit") or {}
    if admit.get("rate_pct") is not None:
        return admit["rate_pct"]
    return 100.0 if admit.get("open_admission") else None


def is_selective(school: Mapping[str, Any]) -> bool:
    rate = effective_admit_rate(school)
    return rate is not None and rate < SELECTIVE_CUTOFF_PCT


def passes_filters(school: Mapping[str, Any], f: Mapping[str, Any]) -> bool:
    majors = f.get("majors") or []
    if majors and not any(m in (school.get("majors") or {}) for m in majors):
        return False
    missions = f.get("missions") or []
    if missions and not set(missions) & set(school.get("badges") or []):
        return False
    locales = f.get("locales") or []
    if locales and locale_bucket(school.get("locale")) not in locales:
        return False
    sizes = f.get("sizes") or []
    if sizes and size_bucket(school.get("ug")) not in sizes:
        return False
    controls = f.get("controls") or []
    if controls and ("public" if school.get("control") == 1 else "private") not in controls:
        return False
    regions = f.get("regions") or []
    if regions and school.get("region") not in regions:
        return False
    band = f.get("admitBand")
    # A cleared band ({"min": None, "max": None}) is no filter at all.
    if band and (band.get("min") is not None or band.get("max") is not None):
        rate = effective_admit_rate(school)
        if rate is None:
            return False
        if band.get("min") is not None and rate < band["min"]:
            return False
        if band.get("max") is not None and rate > band["max"]:
            return False
    cds = school.get("cds") or {}
    merit = cds.get("merit") or {}
    if f.get("requireCdsMerit") and not ((merit.get("pct") or 0) > 0 and (merit.get("avg") or 0) > 0):
        return False
    if f.get("requireCdsIntlAid") and merit.get("intl_aid_avg") is None:
        return False
    if f.get("requireSmallClasses"):
        small = (cds.get("campus") or {}).get("small_classes_pct")
        if small is None or small < SMALL_CLASSES_MIN_PCT:
            return False
    return True


def active_axes(weights: Mapping[str, Any], filters: Mapping[str, Any]) -> list[tuple[str, str, int]]:
    """(axis id, level, integer weight) for every axis switched on, in canonical order."""
    chosen = [g for g in GROUPS if g in set(weights.get("groups") or [])]
    k = max(1, len(chosen))
    axes: list[tuple[str, str, int]] = []
    for g in chosen:
        axes.append((f"outcome_{g}", weights.get("outcomes", "off"), 1))
        axes.append((f"community_{g}", weights.get("community", "off"), 1))
    bracket = weights.get("netPriceBracket", "avg")
    if bracket not in NET_PRICE_BRACKETS:
        raise ValueError(f"unknown net price bracket {bracket!r}")
    others = [("overall_grad", weights.get("overallGrad", "off"))]
    if filters.get("majors"):
        others.append(("major_depth", weights.get("majorDepth", "off")))
    others += [
        ("residential", weights.get("residential", "off")),
        ("faculty_access", weights.get("smallClasses", "off")),
        (f"net_price_{bracket}", weights.get("netPrice", "off")),
        ("inst_grant", weights.get("instGrant", "off")),
        ("low_debt", weights.get("lowDebt", "off")),
        ("earnings", weights.get("earnings", "off")),
    ]
    axes += [(a, level, k) for a, level in others]
    return [(a, level, LEVEL_WEIGHT[level] * m) for a, level, m in axes if LEVEL_WEIGHT[level] > 0]


def axis_percentile(school: Mapping[str, Any], axis: str, filters: Mapping[str, Any]) -> Optional[int]:
    if axis == "major_depth":
        # majors[concept] = [degrees, second majors, depth percentile]; best of the chosen concepts.
        values = [
            m[2]
            for c in (filters.get("majors") or [])
            if (m := (school.get("majors") or {}).get(c)) and m[2] is not None
        ]
        return max(values) if values else None
    return (school.get("pct") or {}).get(axis)


def score_school(school: Mapping[str, Any], axes: Sequence[tuple[str, str, int]], filters: Mapping[str, Any]) -> dict:
    parts = []
    num = den = active = 0
    missing_high = False
    for axis, level, w in axes:
        p = axis_percentile(school, axis, filters)
        parts.append({"axis": axis, "level": level, "weight": w, "pct": p})
        active += w
        if p is not None:
            num += w * p
            den += w
        elif level == "high":
            missing_high = True
    return {
        "axes": parts,
        "active_weight": active,
        "present_weight": den,
        "numerator": num,
        "missing_key_data": active > 0 and (missing_high or 2 * den < active),
    }


def _grad_rate(school: Mapping[str, Any]) -> Optional[float]:
    return ((school.get("grad") or {}).get("overall") or {}).get("rate")


def _compare(a: dict, b: dict) -> int:
    sa, sb = a["breakdown"], b["breakdown"]
    if sa["missing_key_data"] != sb["missing_key_data"]:
        return 1 if sa["missing_key_data"] else -1
    if (sa["present_weight"] > 0) != (sb["present_weight"] > 0):
        return -1 if sa["present_weight"] > 0 else 1
    if sa["present_weight"] > 0:
        lhs = sa["numerator"] * sb["present_weight"]
        rhs = sb["numerator"] * sa["present_weight"]
        if lhs != rhs:
            return -1 if lhs > rhs else 1
    ga, gb = _grad_rate(a["school"]), _grad_rate(b["school"])
    if ga != gb:
        if ga is None:
            return 1
        if gb is None:
            return -1
        return -1 if ga > gb else 1
    return a["school"]["unitid"] - b["school"]["unitid"]


def _compare_by_name(a: dict, b: dict) -> int:
    na, nb = a["school"]["name"], b["school"]["name"]
    if na != nb:
        return -1 if na < nb else 1
    return a["school"]["unitid"] - b["school"]["unitid"]


def apply_balanced_cap(ordered: list[dict]) -> list[dict]:
    """Cap selective schools in the top 20 among complete rows only.

    Rows flagged missing_key_data never move ahead of a complete row, even
    one pushed below position 20 by the cap.
    """
    complete = [r for r in ordered if not r["breakdown"]["missing_key_data"]]
    incomplete = [r for r in ordered if r["breakdown"]["missing_key_data"]]
    top: list[dict] = []
    rest: list[dict] = []
    selective = 0
    for r in complete:
        if len(top) < TOP_N:
            if is_selective(r["school"]):
                if selective >= BALANCED_MAX_SELECTIVE:
                    rest.append(r)
                    continue
                selective += 1
            top.append(r)
        else:
            rest.append(r)
    return top + rest + incomplete


def rank_schools(
    schools: Sequence[Mapping[str, Any]],
    filters: Mapping[str, Any],
    weights: Mapping[str, Any],
    mode: str,
) -> list[dict]:
    if mode not in ("balanced", "exclude_under_15", "unconstrained"):
        raise ValueError(f"unknown selectivity mode {mode!r}")
    axes = active_axes(weights, filters)
    rows = [
        {"school": s, "breakdown": score_school(s, axes, filters)}
        for s in schools
        if passes_filters(s, filters) and not (mode == "exclude_under_15" and is_selective(s))
    ]
    rows.sort(key=cmp_to_key(_compare if axes else _compare_by_name))
    if mode == "balanced" and axes:
        rows = apply_balanced_cap(rows)
    return [
        {
            "unitid": r["school"]["unitid"],
            "rank": i + 1,
            "missing_key_data": r["breakdown"]["missing_key_data"],
            "breakdown": r["breakdown"],
        }
        for i, r in enumerate(rows)
    ]
