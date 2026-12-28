"""Build the reviewed schools' finance files from the pinned IPEDS ZIPs.

A plain run writes a draft to web/.finance-preview/ for review. After review, run
it again with --release to replace the committed files and their digests.
"""

import argparse
import csv
import hashlib
import json
import re
import tempfile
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
    "linfield-university": {
        2019: ("Linfield College-McMinnville Campus", "OR"),
        2020: ("Linfield University-McMinnville Campus", "OR"),
        2021: ("Linfield University-McMinnville Campus", "OR"),
    },
    "palm-beach-atlantic-university": {2019: ("Palm Beach Atlantic University", "FL")},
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


def in_scope(reporter, fy: int) -> bool:
    """One private nonprofit campus reporting a full year for itself, inside the release year."""
    return (reporter["status"] == "standalone" and reporter["months"] == 12 and reporter["STAT_F"] == "1"
            and reporter["F1SYSTYP"] == "2" and reporter["CONTROL"] == "2" and not read_period(reporter, fy)[3])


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
        omitted = OUT_OF_SCOPE.get(slug, {})
        if set(omitted) - {r.fy for r in releases}:
            raise SourceError(f"Review the omission of {slug} outside the filing window")
        for release in releases:
            if release.fy not in omitted:
                continue
            # The page gives a specific reason. Another scope failure cannot establish it.
            reporter = build_finance([release], unitid)["years"][0]["reporter"]
            if (reporter["INSTNM"], reporter["STABBR"]) != omitted[release.fy]:
                raise SourceError(f"Review {slug} identity for omitted FY{release.fy}")
            if reporter["F1SYSTYP"] != "1" or reporter["CONTROL"] != "2":
                raise SourceError(f"Review the omission of {slug} for FY{release.fy}")
        data = build_finance(
            [r for r in releases if r.fy not in omitted], unitid,
            withdrawals={fy: ids.get(unitid, {}) for fy, ids in holds.items()},
        )
        validate_finance(data)
        previous_band = None
        for year in data["years"]:
            if not in_scope(year["reporter"], year["fy"]):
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


def manifest_text(pins: dict[str, str]) -> str:
    return (
        "// Generated by tools/ipeds/finance_preview.py --release. Do not edit by hand.\n"
        "// The reviewed schools and the SHA-256 of each one's file in src/data/finance.\n"
        "export const FINANCE_PILOT_SHA256: Readonly<Record<string, string>> = "
        + json.dumps(pins, indent=2)[:-2] + ",\n};\n"
        "// Fiscal years left out because that year's federal records place the school in a\n"
        "// multi-campus organization. A gap not listed here has no known reason.\n"
        "export const FINANCE_OUT_OF_SCOPE: Readonly<Record<string, readonly number[]>> = {\n"
        + "".join(f'  "{slug}": {sorted(years)},\n' for slug, years in sorted(OUT_OF_SCOPE.items()) if slug in pins)
        + "};\n"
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
    manifest.write_text(manifest_text(pins), encoding="utf-8")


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
