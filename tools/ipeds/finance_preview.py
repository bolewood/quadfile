"""Build the opt-in, local finance preview from the reviewed IPEDS files."""

import argparse
from pathlib import Path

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


def build(source: Path) -> dict:
    pins = load_digests(DEFAULT_DIGESTS)
    releases = [load_release(source, pins, fy) for fy in (2022, 2023)]
    rows = {}
    for slug, unitid in SCHOOLS.items():
        data = build_finance(releases, unitid)
        validate_finance(data)
        for year in data["years"]:
            reporter = year["reporter"]
            if (reporter["status"] != "standalone" or reporter["months"] != 12
                    or reporter["F1SYSTYP"] != "2" or reporter["CONTROL"] != "2"):
                raise SourceError(f"Review {slug} reporting period and entity for FY{year['fy']}")
        rows[slug] = data
    return rows


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Directory containing the pinned NCES ZIPs")
    args = parser.parse_args()
    output = Path(__file__).resolve().parents[2] / "web" / ".finance-preview.json"
    write_json(output, build(args.source))
    print(f"Wrote {len(SCHOOLS)} schools to {output.name}")
