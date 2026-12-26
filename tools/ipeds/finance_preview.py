"""Build the opt-in, local finance preview from the reviewed IPEDS files."""

import argparse
from copy import deepcopy
from pathlib import Path

from tools.ipeds.finance_peers import build_peers
from tools.ipeds.finance_f2 import (
    DEFAULT_DIGESTS, SourceError, build_finance, load_digests, load_release, validate_finance, write_json,
)

# Frozen school roster. Use reviewed slugs and federal IDs, never a fuzzy name match.
SCHOOLS = {
    "georgetown": "131496", "bates": "160977", "boston-university": "164988",
    "brown": "217156", "carnegie-mellon": "211440", "case-western-reserve-university": "201645",
    "colby": "161086", "duke": "198419", "earlham-college": "150455", "harvard": "166027",
    "pomona-college": "121345", "providence-college": "217402", "rice": "227757",
    "santa-clara-university": "122931", "stanford": "243744", "university-of-notre-dame": "152080",
    "upenn": "215062", "vanderbilt": "221999", "washington-university-in-st-louis": "179867",
    "wesleyan-university": "130697",
}


YEARS = range(2019, 2025)

# Reviewed withdrawals travel with the source pins, including on rebuilds.
# Finance ZIP SHA-256 -> UNITID -> field -> public-safe reason.
WITHDRAWALS: dict[str, dict[str, dict[str, str]]] = {}

# BLS CPI-U, US city average, all items, unadjusted. Index 1982–84 = 100.
# May to September only. https://fred.stlouisfed.org/series/CPIAUCNS
CPI = {
    f"{year}-{month:02}": value
    for year, values in {
        2019: (256.092, 256.143, 256.571, 256.558, 256.759),
        2020: (256.394, 257.797, 259.101, 259.918, 260.280),
        2021: (269.195, 271.696, 273.003, 273.567, 274.310),
        2022: (292.296, 296.311, 296.276, 296.171, 296.808),
        2023: (304.127, 305.109, 305.691, 307.026, 307.789),
        2024: (314.069, 314.175, 314.540, 314.796, 315.301),
    }.items()
    for month, value in enumerate(values, 5)
}


def purchasing_power(previous, year, transition):
    """Use comparable closes only. A missing month has no nearest-month fallback."""
    start, end = previous["end"], year["end"]
    if transition["growth"] is None or start not in CPI or end not in CPI:
        return None
    first, last = transition["previousClose"], year["items"]["F2H02"]["value"]
    return {
        "from": start, "to": end, "start": first, "end": last,
        "cpiStart": CPI[start], "cpiEnd": CPI[end], "nominal": transition["growth"],
        "real": last / first * CPI[start] / CPI[end] - 1,
    }


def build(source: Path, *, withdrawals=None) -> dict:
    """Build {slug: finance}. `withdrawals` is {finance ZIP digest: {UNITID: {code: reason}}}."""
    pins = load_digests(DEFAULT_DIGESTS)
    releases = [load_release(source, pins, fy) for fy in YEARS]
    # Bind a hold to the exact filing version and apply it to both sides of every comparison.
    # An offline rehearsal may add holds but cannot replace a reviewed one.
    combined = deepcopy(withdrawals or {})
    for digest, schools in WITHDRAWALS.items():
        for unitid, fields in schools.items():
            combined.setdefault(digest, {}).setdefault(unitid, {}).update(fields)
    withdrawals = combined
    if set(withdrawals) - {r.finance.sha256 for r in releases}:
        raise SourceError("Withdrawal does not match this snapshot")
    holds = {r.fy: withdrawals.get(r.finance.sha256, {}) for r in releases}
    pools = {r.fy: build_peers(r, holds[r.fy]) for r in releases}
    rows = {}
    for slug, unitid in SCHOOLS.items():
        data = build_finance(releases, unitid, withdrawals={fy: ids.get(unitid, {}) for fy, ids in holds.items()})
        validate_finance(data)
        previous_band = None
        for year in data["years"]:
            reporter = year["reporter"]
            if (reporter["status"] != "standalone" or reporter["months"] != 12 or reporter["STAT_F"] != "1"
                    or reporter["F1SYSTYP"] != "2" or reporter["CONTROL"] != "2"):
                raise SourceError(f"Review {slug} reporting period and entity for FY{year['fy']}")
            peers = pools[year["fy"]](year, previous_band, unitid)
            previous_band = peers["band"] if peers else None
            if peers:
                year["peers"] = peers
        for previous, current, step in zip(data["years"], data["years"][1:], data["series"]["endowment"]):
            power = purchasing_power(previous, current, step)
            if power:
                current["power"] = power
        rows[slug] = data
    return rows


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Directory containing the pinned NCES ZIPs")
    args = parser.parse_args()
    output = Path(__file__).resolve().parents[2] / "web" / ".finance-preview.json"
    write_json(output, build(args.source))
    print(f"Wrote {len(SCHOOLS)} schools to {output.name}")
