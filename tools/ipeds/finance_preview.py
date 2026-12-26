"""Build the opt-in, local finance preview from the reviewed IPEDS files."""

import argparse
import csv
import re
from copy import deepcopy
from pathlib import Path

from tools.ipeds.finance_peers import build_peers
from tools.ipeds.finance_f2 import (
    DEFAULT_DIGESTS, SourceError, build_finance, load_digests, load_release, read_period, validate_finance, write_json,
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

FIRST_YEAR = 2019
DEFAULT_CPI = Path(__file__).with_name("finance_cpi.csv")

# Reviewed withdrawals travel with the source pins, including on rebuilds.
# Finance ZIP SHA-256 -> UNITID -> field -> public-safe reason.
WITHDRAWALS: dict[str, dict[str, dict[str, str]]] = {}


def source_files(years) -> list[str]:
    """Every NCES ZIP the given fiscal years need, in the order the pins are kept."""
    finance = [f"F{(fy - 1) % 100:02}{fy % 100:02}_F2" for fy in years]
    coded = [f"{family}{fy}{part}.zip" for family in ("FLAGS", "HD") for fy in years for part in ("_Dict", "")]
    return [f"{name}.zip" for name in finance] + [f"{name}_Dict.zip" for name in finance] + coded


def pinned_years(pins) -> range:
    """The pins alone set the fiscal years: complete, consecutive and from the first."""
    years = range(FIRST_YEAR, FIRST_YEAR + len(pins) // 6)
    if not pins or set(pins) != set(source_files(years)):
        raise SourceError(f"Source pins must cover complete, consecutive fiscal years from FY{FIRST_YEAR}")
    return years


def load_cpi(path: Path) -> dict[str, str]:
    """BLS CPI-U, US city average, all items, unadjusted, as {"2019-06": "256.143"}.

    Index 1982–84 = 100. https://fred.stlouisfed.org/series/CPIAUCNS
    Reads the FRED download or the reviewed May to September rows kept here.
    A month FRED leaves blank is left out.
    """
    with path.open(encoding="utf-8-sig", newline="") as stream:
        rows = list(csv.reader(stream))
    if not rows or rows[0] != ["observation_date", "CPIAUCNS"]:
        raise SourceError(f"{path.name} is not the CPIAUCNS series")
    series: dict[str, str] = {}
    for row in rows[1:]:
        if len(row) != 2 or not re.fullmatch(r"[0-9]{4}-(0[1-9]|1[0-2])-01", row[0]) or row[0][:7] in series:
            raise SourceError(f"{path.name} has an unreadable or repeated month: {row!r}")
        if row[1] in ("", "."):
            continue
        if not re.fullmatch(r"[0-9]+\.[0-9]+", row[1]) or float(row[1]) <= 0:
            raise SourceError(f"{path.name} has an unreadable index for {row[0]}")
        series[row[0][:7]] = row[1]
    return series


CPI = {month: float(value) for month, value in load_cpi(DEFAULT_CPI).items()}


def purchasing_power(previous, year, transition, cpi=CPI):
    """Use comparable closes only. A missing month has no nearest-month fallback."""
    start, end = previous["end"], year["end"]
    if transition["growth"] is None or start not in cpi or end not in cpi:
        return None
    first, last = transition["previousClose"], year["items"]["F2H02"]["value"]
    return {
        "from": start, "to": end, "start": first, "end": last,
        "cpiStart": cpi[start], "cpiEnd": cpi[end], "nominal": transition["growth"],
        "real": last / first * cpi[start] / cpi[end] - 1,
    }


def build(source: Path, *, withdrawals=None, pins=None, cpi=CPI) -> dict:
    """Build {slug: finance}. `withdrawals` is {finance ZIP digest: {UNITID: {code: reason}}}."""
    pins = load_digests(DEFAULT_DIGESTS) if pins is None else pins
    releases = [load_release(source, pins, fy) for fy in pinned_years(pins)]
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
                    or reporter["F1SYSTYP"] != "2" or reporter["CONTROL"] != "2"
                    or read_period(reporter, year["fy"])[3]):
                raise SourceError(f"Review {slug} reporting period and entity for FY{year['fy']}")
            peers = pools[year["fy"]](year, previous_band, unitid)
            previous_band = peers["band"] if peers else None
            if peers:
                year["peers"] = peers
        for previous, current, step in zip(data["years"], data["years"][1:], data["series"]["endowment"]):
            power = purchasing_power(previous, current, step, cpi)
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
