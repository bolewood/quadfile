"""Build the reviewed schools' finance files from the pinned IPEDS ZIPs.

A plain run writes a draft to web/.finance-preview/ for review. After review, run
it again with --release to replace the committed files and their digests.
"""

import argparse
import hashlib
import json
import re
import tempfile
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
    # Added December 28, 2026 from the reviewed FY2024 roster screen.
    "agnes-scott-college": "138600", "albertus-magnus-college": "128498", "albion-college": "168546",
    "allegheny-college": "210669", "american-university": "131159", "amherst": "164465",
    "arcadia-university": "211088", "ashland-university": "201104", "augustana-college": "143084",
    "augustana-university": "219000", "aurora-university": "143118", "baldwin-wallace-university": "201195",
    "barnard": "189097", "barry-university": "132471", "baylor-university": "223232",
    "beloit-college": "238333", "benedictine-university": "145619", "bennington-college": "230816",
    "berklee-college-of-music": "164748", "biola-university": "110097", "boston-college": "164924",
    "bowdoin": "161004", "bradley-university": "143358", "brandeis": "165015", "bryn-mawr-college": "211273",
    "bucknell": "211291", "california-baptist-university": "110361", "california-lutheran-university": "110413",
    "caltech": "110404", "canisius-university": "189705", "carleton-college": "173258",
    "central-college": "153108", "centre-college": "156408", "claremont-mckenna": "112260",
    "colgate-university": "190099", "college-of-the-atlantic": "160959", "college-of-the-holy-cross": "166124",
    "colorado-college": "126678", "columbia": "190150", "columbia-college-chicago": "144281",
    "connecticut-college": "128902", "creighton-university": "181002", "daemen-university": "190725",
    "dartmouth": "182670", "davidson-college": "198385", "denison-university": "202523",
    "depauw-university": "150400", "desales-university": "210739", "dickinson-college": "212009",
    "duquesne-university": "212106", "elon-university": "198516", "ferrum-college": "232089",
    "franklin-and-marshall-college": "212577", "furman-university": "218070", "george-fox-university": "208822",
    "gordon-college": "165936", "grinnell-college": "153384", "hamilton": "191515", "harvey-mudd": "115409",
    "haverford-college": "212911", "hillsdale-college": "170286", "hiram-college": "203128",
    "hobart-william-smith-colleges": "191630", "hollins-university": "232308", "hope-college": "170301",
    "howard-university": "131520", "illinois-institute-of-technology": "145725",
    "immaculata-university": "213011", "johns-hopkins": "162928", "kenyon": "203535", "knox-college": "146427",
    "lafayette-college": "213385", "lee-university": "220613", "lehigh": "213543",
    "lindenwood-university": "177968", "linfield-university": "209065", "loyola-marymount-university": "117946",
    "loyola-university-maryland": "163046", "macalester-college": "173902", "manhattan-college": "192703",
    "marist-college": "192819", "marymount-university": "232706",
    "maryville-university-of-saint-louis": "178059", "milwaukee-school-of-engineering": "239318",
    "mit": "166683", "mount-holyoke-college": "166939", "northwestern": "147767",
    "norwich-university": "230995", "nyu": "193900", "occidental-college": "120254",
    "ohio-wesleyan-university": "204909", "otis-college-of-art-and-design": "120403",
    "pacific-university": "209612", "palm-beach-atlantic-university": "136330",
    "pepperdine-university": "121150", "pitzer-college": "121257", "point-park-university": "215442",
    "princeton": "186131", "quincy-university": "148131", "rhodes-college": "221351",
    "saint-ambrose-university": "154235", "samford-university": "102049", "sarah-lawrence-college": "195304",
    "scripps-college": "123165", "skidmore-college": "195526", "smith-college": "167835",
    "soka-university-of-america": "399911", "southwestern-university": "228343", "spelman-college": "141060",
    "st-lawrence-university": "195216", "st-olaf-college": "174844", "stetson-university": "137546",
    "stevens-institute-of-technology": "186867", "swarthmore": "216287", "taylor-university": "152530",
    "texas-christian-university": "228875", "the-college-of-wooster": "206589",
    "the-university-of-the-south": "221519", "thomas-jefferson-university": "216366",
    "trinity-college": "130590", "trinity-university": "229267", "tufts": "168148",
    "tulane-university": "160755", "uchicago": "144050", "union-college": "196866",
    "university-of-detroit-mercy": "169716", "university-of-la-verne": "117140",
    "university-of-miami": "135726", "university-of-puget-sound": "236328", "university-of-richmond": "233374",
    "university-of-rochester": "195030", "university-of-the-incarnate-word": "225627",
    "university-of-the-pacific": "120883", "usc": "123961", "valparaiso-university": "152600",
    "vassar-college": "197133", "villanova-university": "216597", "wabash-college": "152673",
    "wake-forest": "199847", "washington-and-lee": "234207", "washington-college": "164216",
    "wellesley-college": "168218", "western-new-england-university": "168254", "whitman-college": "237057",
    "williams-college": "168342", "wingate-university": "199962", "worcester-polytechnic-institute": "168421",
    "yale": "130794", "young-harris-college": "141361",
}

# Years left out because that year's federal records place the school in a multi-campus
# organization. No other year may be missing, and these must stay out of scope.
OUT_OF_SCOPE = {
    "linfield-university": {2019, 2020, 2021},
    "palm-beach-atlantic-university": {2019},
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


def in_scope(reporter) -> bool:
    """One private nonprofit campus reporting a full year for itself."""
    return (reporter["status"] == "standalone" and reporter["months"] == 12 and reporter["STAT_F"] == "1"
            and reporter["F1SYSTYP"] == "2" and reporter["CONTROL"] == "2")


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
        omitted = OUT_OF_SCOPE.get(slug, set())
        if omitted - set(YEARS):
            raise SourceError(f"Review the omission of {slug} outside the filing window")
        for release in releases:
            if release.fy not in omitted:
                continue
            # The page gives a specific reason. Another scope failure cannot establish it.
            if build_finance([release], unitid)["years"][0]["reporter"]["F1SYSTYP"] != "1":
                raise SourceError(f"Review the omission of {slug} for FY{release.fy}")
        data = build_finance(
            [r for r in releases if r.fy not in omitted], unitid,
            withdrawals={fy: ids.get(unitid, {}) for fy, ids in holds.items()},
        )
        validate_finance(data)
        previous_band = None
        for year in data["years"]:
            if not in_scope(year["reporter"]):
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


WEB = Path(__file__).resolve().parents[2] / "web"
DRAFT = WEB / ".finance-preview"
RELEASED = WEB / "src" / "data" / "finance"
MANIFEST = WEB / "src" / "lib" / "finance-pilot-digests.ts"


def digests(folder: Path) -> dict[str, str]:
    files = sorted(folder.glob("*.json"), key=lambda path: path.stem)
    return {path.stem: hashlib.sha256(path.read_bytes()).hexdigest() for path in files}


def write_schools(folder: Path, rows: dict) -> dict[str, str]:
    """Write one file per school and return the digests of what is on disk."""
    for slug, finance in rows.items():
        write_json(folder / f"{slug}.json", finance)
    return digests(folder)


def write_draft(rows: dict, draft: Path = DRAFT) -> dict[str, str]:
    """Start a new draft for review. The only step that changes the draft folder."""
    for path in draft.glob("*.json"):
        path.unlink()
    return write_schools(draft, rows)


def write_manifest(path: Path, pins: dict[str, str]) -> None:
    path.write_text(
        "// Generated by tools/ipeds/finance_preview.py --release. Do not edit by hand.\n"
        "// The reviewed schools and the SHA-256 of each one's file in src/data/finance.\n"
        "export const FINANCE_PILOT_SHA256: Readonly<Record<string, string>> = "
        + json.dumps(pins, indent=2)[:-2] + ",\n};\n"
        "// Fiscal years left out because that year's federal records place the school in a\n"
        "// multi-campus organization. A gap not listed here has no known reason.\n"
        "export const FINANCE_OUT_OF_SCOPE: Readonly<Record<string, readonly number[]>> = {\n"
        + "".join(f'  "{slug}": {sorted(years)},\n' for slug, years in sorted(OUT_OF_SCOPE.items()) if slug in pins)
        + "};\n",
        encoding="utf-8",
    )


def release(rows: dict, *, draft: Path = DRAFT, released: Path = RELEASED, manifest: Path = MANIFEST) -> None:
    """Replace the committed files, but only with a build that matches the draft already reviewed.

    Never writes to the draft, so a mismatch keeps failing until someone makes a new one.
    """
    if not rows:
        raise SourceError("Empty release. Use the pilot off switch to disable all schools.")
    with tempfile.TemporaryDirectory() as scratch:
        pins = write_schools(Path(scratch), rows)
    if pins != digests(draft):
        raise SourceError("This build differs from the draft. Make a new draft without --release and review it.")
    listed = set(re.findall(r'^  "([a-z0-9-]+)": "[0-9a-f]{64}"', manifest.read_text(encoding="utf-8"), re.M)) if manifest.exists() else set()
    present = {path.name for path in released.iterdir()} if released.exists() else set()
    unexpected = sorted(present - {f"{slug}.json" for slug in listed | rows.keys()})
    if unexpected:
        raise SourceError(f"Unexpected files in {released.name}, nothing released: {', '.join(unexpected)}")
    # Files first. If this stops partway, the old digests refuse every changed school.
    for slug in listed - rows.keys():
        (released / f"{slug}.json").unlink(missing_ok=True)
    if write_schools(released, rows) != pins:
        raise SourceError("The released files do not match the draft")
    write_manifest(manifest, pins)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path, help="Directory containing the pinned NCES ZIPs")
    parser.add_argument("--release", action="store_true", help="Replace the committed files after reviewing the draft")
    args = parser.parse_args()
    schools = build(args.source)
    if args.release:
        release(schools)
        print(f"Released {len(schools)} schools")
    else:
        now, before = write_draft(schools), digests(RELEASED)
        changed = [slug for slug in sorted(now.keys() | before.keys()) if now.get(slug) != before.get(slug)]
        print(f"Drafted {len(now)} schools in {DRAFT.name}. {len(changed)} differ from the committed files.")
        print("\n".join(changed))
