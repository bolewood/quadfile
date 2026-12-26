#!/usr/bin/env python3
"""Peer quartiles for the two endowment ratios in one F2 release (PRD 056 M3).

Item, period, reporter and ratio rules come from finance_f2. This module adds
the peer universe, opening-value bands, period matching, the minimum count and
inclusive quartiles.

    for_year = build_peers(release, withdrawn)
    peers = for_year(year, previous_band)

Each comparison's counts reconcile: count plus every `excluded` entry equals the
number of F2 filers in the release.
"""

from __future__ import annotations

import statistics
from bisect import bisect_right
from collections import Counter, defaultdict
from typing import Any, Callable, Mapping, NamedTuple

from tools.ipeds import finance_f2 as f2

METRICS = ("investmentReturn", "distribution")
CUTS = (50_000_000, 250_000_000, 1_000_000_000)
BANDS = ("Under $50M", "$50M to under $250M", "$250M to under $1B", "$1B and over")
MIN_PEERS = 20
STATES_DC = frozenset(
    "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY "
    "NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split()
)
HELD = {
    "investmentReturn": "Investment return ratio is held or not reported",
    "distribution": "Distribution ratio is held or not reported",
}
# Common in the FY2020 and FY2021 files. Counted apart because it thins those pools.
POSITIVE = "Distribution is positive and its direction is undocumented"
DISAGREEMENT = "Endowment components disagree in the source filing"


class Filer(NamedTuple):
    failure: str | None  # first membership rule failed
    end: str
    band: str | None
    ratios: dict[str, float | None]
    disagrees: bool
    positive_distribution: bool = False


def opening_band(opening: int | None) -> str | None:
    """Nominal opening band. An exact cut point enters the higher band."""
    if opening is None or opening <= 0:
        return None
    return BANDS[bisect_right(CUTS, opening)]


def shared_totals(release: f2.Release) -> set[str]:
    """Filers whose positive opening and closing values both match another filer.

    Reads the source values, so withdrawing one copy cannot readmit the other.
    """
    groups: dict[tuple[int, int], list[str]] = defaultdict(list)
    for unitid, record in release.finance.records.items():
        opening, close = (f2.read_item(record.values, code)["value"] for code in ("F2H01", "F2H02"))
        if opening is not None and close is not None and opening > 0:
            groups[opening, close].append(unitid)
    return {unitid for group in groups.values() if len(group) > 1 for unitid in group}


def source_disagrees(values: Mapping[str, str], fy: int) -> bool:
    """True when the filing's own Part H does not add up.

    finance_f2 can only test this while every operand survives. A withdrawal, or
    a rejected generated residual, must not hide a disagreement already seen.
    """
    items = f2.read_items(values, fy, f2.EXHIBITS["endowment"])
    residual, expected = items["F2H03D"]["value"], f2.apply_formula(items, "F2H03D")
    return None not in (residual, expected) and residual != expected


def membership_failure(directory: Mapping[str, str], year: Mapping[str, Any], shared: bool) -> str | None:
    """Return the first peer membership rule this school-year fails."""
    reporter = year["reporter"]
    place = {name: directory[name].strip() for name in ("STABBR", "ICLEVEL", "DEGGRANT", "UGOFFER")}
    period_problem = not year["begin"] or f2.read_period(reporter, year["fy"])[3]
    checks = (
        (place["STABBR"] in STATES_DC, "Outside the 50 states and DC"),
        (place["ICLEVEL"] == "1", "Not a four-year institution"),
        (place["DEGGRANT"] == "1", "Not degree-granting"),
        (place["UGOFFER"] == "1", "No undergraduate offering"),
        (reporter["CONTROL"] == "2", "Not private nonprofit"),
        (reporter["FORM_F"] == "2", "Different accounting form"),
        (reporter["STAT_F"] == "1", "Not a full finance respondent"),
        (reporter["status"] == "standalone", "Not a standalone finance reporter"),
        (reporter["F1SYSTYP"] == "2", "Campus scope unresolved in a multi-campus system"),
        (not period_problem, "Fiscal period unverified"),
        (reporter["months"] == 12, "Period is not twelve months"),
        (not shared, "Endowment total shared with another filer"),
    )
    return next((reason for passed, reason in checks if not passed), None)


def build_filers(release: f2.Release, withdrawn: Mapping[str, Mapping[str, str]]) -> dict[str, Filer]:
    unknown = sorted(set(withdrawn) - set(release.finance.records))
    if unknown:
        # A mistyped ID would silently leave a withdrawn value in the pool.
        raise f2.SourceError(f"Withdrawal names UNITID not in {release.finance.member}: {', '.join(unknown)}")
    shared = shared_totals(release)
    filers = {}
    for unitid, record in release.finance.records.items():
        if unitid not in release.flags.records or unitid not in release.directory.records:
            filers[unitid] = Filer("No matching period or directory record", "", None, dict.fromkeys(METRICS), False)
            continue
        year = f2.build_year(release, unitid, withdrawn=withdrawn.get(unitid))
        disagrees = source_disagrees(record.values, release.fy)
        filers[unitid] = Filer(
            membership_failure(release.directory.records[unitid].values, year, unitid in shared),
            year["end"],
            opening_band(year["items"]["F2H01"]["value"]),
            {name: None if disagrees else year["ratios"][name]["value"] for name in METRICS},
            disagrees,
            year["ratios"]["distribution"].get("reason") == f2.POSITIVE_DISTRIBUTION,
        )
    return filers


def compare(filers: Mapping[str, Filer], unitid: str, end: str, band: str | None, metric: str) -> dict[str, Any]:
    """One metric, one group. `band=None` is the broader same-form group."""
    values: list[float] = []
    ends: Counter[str] = Counter()
    excluded: Counter[str] = Counter()
    for other, filer in filers.items():
        if other == unitid:
            excluded["This college"] += 1
        elif filer.failure:
            excluded[filer.failure] += 1
        elif filer.disagrees:
            excluded[DISAGREEMENT] += 1
        elif metric == "distribution" and filer.positive_distribution:
            excluded[POSITIVE] += 1
        elif filer.ratios[metric] is None:
            excluded[HELD[metric]] += 1
        # Returns compare the same twelve months; distributions pool the release.
        elif metric == "investmentReturn" and filer.end != end:
            excluded["Different fiscal period end"] += 1
        elif band is not None and filer.band != band:
            excluded["Different opening endowment band"] += 1
        else:
            values.append(filer.ratios[metric])
            ends[filer.end] += 1
    result: dict[str, Any] = {
        "count": len(values), "zeros": values.count(0), "ends": dict(sorted(ends.items())),
        "excluded": dict(excluded), "q1": None, "median": None, "q3": None,
    }
    if len(values) < MIN_PEERS:
        result["reason"] = f"Eligible peers: {len(values)}. A comparison needs at least {MIN_PEERS}."
    else:
        result["q1"], result["median"], result["q3"] = statistics.quantiles(values, n=4, method="inclusive")
    return result


def build_peers(
    release: f2.Release, withdrawn: Mapping[str, Mapping[str, str]] | None = None
) -> Callable[..., dict[str, Any] | None]:
    """Evaluate the release's pool once and return `for_year`.

    `withdrawn` maps UNITID to {field code: reason}, as build_year accepts it.

    for_year(year, previous_band=None, unitid=None) takes a build_year result
    from this release. `unitid` defaults to the filer at the year's source
    record. It returns None when the college has no comparison to make: it fails
    a membership rule, has no positive opening value, or its Part H disagrees. It
    also returns None for a year whose form did not collect the components.
    A single held ratio on the college does not remove the peer figures.
    """
    supported = not {code for code, _ in f2.RATIOS.values()} & set(f2.UNSUPPORTED.get(release.fy, ()))
    filers = build_filers(release, withdrawn or {})
    by_record = {record.number: unitid for unitid, record in release.finance.records.items()}

    def for_year(
        year: Mapping[str, Any], previous_band: str | None = None, unitid: str | None = None
    ) -> dict[str, Any] | None:
        source = year["source"]
        found = by_record.get(source["record"])
        if (year["fy"] != release.fy or source["sha256"] != release.finance.sha256
                or found is None or unitid not in (None, found)):
            raise f2.SourceError("Year does not come from this peer release and filer")
        focal = filers[found]
        # The caller's year may carry a withdrawal that the pool was not given.
        band = opening_band(year["items"]["F2H01"]["value"])
        if not supported or focal.failure or focal.disagrees or band is None:
            return None
        return {
            "band": band,
            "bandChanged": previous_band is not None and previous_band != band,
            **{
                group: {metric: compare(filers, found, year["end"], cut, metric) for metric in METRICS}
                for group, cut in (("byBand", band), ("broader", None))
            },
        }

    return for_year
