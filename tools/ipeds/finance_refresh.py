"""Propose a refresh of the reviewed finance files when NCES adds or revises a source.

Reads a folder of NCES ZIPs and the FRED CPI-U download (cpi.csv), or fetches
them first with --fetch. File digests decide what changed. The existing finance
rules rebuild every school, and the pins, CPI rows, school files and their
digests are written together or not at all. Exit 0 means unchanged or changed,
as summary.json says. Exit 1 means blocked, with nothing written.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import time
import urllib.error
import urllib.request
import zipfile
from datetime import date
from pathlib import Path
from urllib.parse import urlsplit

from tools.ipeds import finance_f2 as f2
from tools.ipeds.download_release import USER_AGENT, download
from tools.ipeds.finance_f2 import SourceError
from tools.ipeds.finance_preview import (
    FIRST_YEAR, OUT_OF_SCOPE, SCHOOLS, build, digests, load_cpi, manifest_text, pinned_years, source_files,
)
from tools.ipeds.metadata import NCES_IPEDS_ACCESS_PAGE, parse_access_page, sha256_file

ROOT = Path(__file__).resolve().parents[2]
CPI_URL = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=CPIAUCNS"
# FRED stalled the bare loader name (checked 2026-12-26) and answers it with the
# project URL, the repo's usual form. Keep it our own name, not another client's.
CPI_USER_AGENT = f"{USER_AGENT} (+https://www.quadfile.org)"
PINS = "tools/ipeds/finance_sources.sha256"
CPI_ROWS = "tools/ipeds/finance_cpi.csv"
RELEASED = "web/src/data/finance"
MANIFEST = "web/src/lib/finance-pilot-digests.ts"
METRICS = {"investmentReturn": "Investment return", "distribution": "Distribution"}
GROUPS = ("byBand", "broader")
ROWS_SHOWN = 100  # In summary.md only. summary.json keeps every row.


# --- Inputs -------------------------------------------------------------------


class SameHost(urllib.request.HTTPRedirectHandler):
    """A new file has no reviewed digest yet, so its official host is the only proof of origin."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if urlsplit(newurl)[:2] != urlsplit(req.full_url)[:2]:
            raise SourceError(f"{req.full_url} redirects to another host")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def get(opener, url: str, path: Path, *, optional: bool = False) -> bool:
    """Download one file. Only a 404 on an optional file is an answer; anything else must succeed."""
    for wait in (2, 10, None):
        try:
            download(opener, url, path, user_agent=CPI_USER_AGENT if url == CPI_URL else USER_AGENT)
            if path.suffix == ".zip" and not zipfile.is_zipfile(path):
                raise SourceError(f"{path.name} is not a readable ZIP")
            return True
        except OSError as exc:
            code = getattr(exc, "code", None)
            if optional and code == 404:
                return False
            if wait is None or (code or 500) < 500:
                raise SourceError(f"Could not download {url}: {exc}") from exc
            time.sleep(wait)
    raise AssertionError("unreachable")


def fetch(folder: Path, pinned: range, opener=None) -> None:
    """Download every pinned year again, then each later year NCES has posted."""
    folder.mkdir(parents=True, exist_ok=True)
    if any(folder.iterdir()):
        raise SourceError("--fetch needs an empty folder")
    opener = opener or urllib.request.build_opener(SameHost())
    fy = FIRST_YEAR
    while fy <= date.today().year:
        first, *others = source_files([fy])
        if not get(opener, f2.files_url(fy) + first, folder / first, optional=fy not in pinned):
            break
        for name in others:
            get(opener, f2.files_url(fy) + name, folder / name)
        fy += 1
    # A moved file also answers 404. The release page must not know a later year.
    page = folder / "access.html"
    get(opener, NCES_IPEDS_ACCESS_PAGE, page)
    listed = [r.data_year for r in parse_access_page(page.read_text("utf-8", "replace")) if r.release_type != "preliminary"]
    if not listed or max(listed) >= fy:
        raise SourceError(
            f"NCES lists fiscal {max(listed)} but {source_files([fy])[0]} is not at its expected address"
            if listed else "The NCES release page lists no releases, so the newest year is unconfirmed"
        )
    get(opener, CPI_URL, folder / "cpi.csv")


def read_pins(folder: Path, pinned: range) -> dict[str, str]:
    """Digest every file for the pinned years and any later Finance file present."""
    found = [2000 + int(m[1]) for path in folder.iterdir() if (m := re.fullmatch(r"F[0-9]{2}([0-9]{2})_F2\.zip", path.name))]
    names = source_files(range(FIRST_YEAR, max([*found, pinned[-1]]) + 1))
    missing = [name for name in [*names, "cpi.csv"] if not (folder / name).is_file()]
    if missing:
        raise SourceError(f"Missing source files: {', '.join(missing)}")
    return {name: sha256_file(folder / name) for name in names}


def extend_cpi(kept: dict[str, str], latest: dict[str, str], years: range) -> dict[str, str]:
    """Keep the reviewed rows and add each new year's May to September months."""
    changed = [month for month, value in kept.items() if float(latest.get(month, 0)) != float(value)]
    if changed:
        raise SourceError(f"CPI-U changed or is missing for reviewed months: {', '.join(changed)}")
    rows = {}
    for month in (f"{fy}-{number:02}" for fy in years for number in range(5, 10)):
        if month not in latest:
            raise SourceError(f"CPI-U has no value for {month}")
        rows[month] = kept.get(month, latest[month])
    return rows


# --- Comparison ---------------------------------------------------------------


def by_year(school: dict) -> dict[int, dict]:
    return {year["fy"]: year for year in school["years"]}


def sources(data: dict) -> dict[int, dict]:
    """Each year's source, from any school that has the year."""
    return {year["fy"]: year["source"] for school in data.values() for year in school["years"]}


def check_sources(old: dict, new: dict) -> None:
    """Refuse a different school or fiscal calendar, or a release label missing or older than the published one."""
    for slug, school in new.items():
        published = by_year(old[slug])
        latest = old[slug]["years"][-1]
        for year in school["years"]:
            known = published.get(year["fy"], latest)
            for name in ("INSTNM", "STABBR"):
                if year["reporter"][name] != known["reporter"][name]:
                    raise SourceError(f"Review {slug} identity for FY{year['fy']}: {name} is {year['reporter'][name]!r}, not {known['reporter'][name]!r}")
            for name in ("begin", "end"):
                if year[name][5:] != known[name][5:]:
                    raise SourceError(f"Review {slug} fiscal period for FY{year['fy']}: {name}s {year[name]}, published {known[name]}")
    before = sources(old)
    for fy, source in sources(new).items():
        if not source["status"].startswith(("Provisional", "Final")):
            raise SourceError(f"{source['file']}: {source['status']}")
        was = before.get(fy, source)
        if (was["status"].startswith("Final") and not source["status"].startswith("Final")
                or "_rv." in was["member"].lower() and "_rv." not in source["member"].lower()):
            raise SourceError(f"{source['file']} went back from {was['member']} ({was['status']}) to {source['member']} ({source['status']})")


def check_unchanged_years(old: dict, new: dict, changed: set[int]) -> None:
    """A year with the same six files must rebuild exactly, apart from what it borrows from the year before."""
    def own(year):
        year = {key: value for key, value in year.items() if key != "power"}
        return year | {"peers": year["peers"] | {"bandChanged": None}} if "peers" in year else year

    for slug, school in new.items():
        before = by_year(old[slug])
        for fy, year in by_year(school).items():
            if fy in changed:
                continue
            was, proposed = before[fy], year
            if fy - 1 in changed:
                was, proposed = own(was), own(proposed)
            if was != proposed:
                raise SourceError(f"{slug} FY{fy} changed although its source files did not")


def find_exceptions(data: dict) -> set[tuple[int, str, str]]:
    """What a reviewer should look at, as (fiscal year, school, finding)."""
    found = set()
    for slug, school in data.items():
        steps = {step["to"]: step for step in school["series"]["endowment"]}
        previous = None
        for year in school["years"]:
            fy, items, notes = year["fy"], year["items"], []
            notes += [f"{name} held: {reason}" for name, reason in year["reasons"].items()]
            notes += [f"{name} ratio held: {ratio['reason']}" for name, ratio in year["ratios"].items() if "reason" in ratio]
            for code, item in items.items():
                if item["value"] is None and not item.get("unsupported"):
                    notes.append(f"{code} held: {item['reason']}")
                elif item["value"] == 0 and previous and previous["items"][code]["value"]:
                    notes.append(f"{code} is zero after a nonzero year")
            notes += [
                f"{code} is negative" for code in (*f2.EXPENSE_LINES, *f2.REVENUE_LINES, "F2D16")
                if code != "F2D10" and (items[code]["value"] or 0) < 0
            ]
            if "peers" not in year:
                notes.append("No peer comparison")
            else:
                notes += [
                    f"{METRICS[metric]} peers withheld ({group}): fewer than 20"
                    for group in GROUPS for metric in METRICS if "reason" in year["peers"][group][metric]
                ]
            step = steps.get(fy)
            if step and "reason" in step:
                notes.append(f"Endowment {step['status']}, gap {money(step['gap'])}: {step['reason']}")
            elif step and "power" not in year:
                notes.append(f"Real growth withheld: no CPI-U row for {previous['end']} or {year['end']}")
            found |= {(fy, slug, note) for note in notes}
            if "statusNote" in year["source"]:
                found.add((fy, "all", year["source"]["statusNote"]))
            previous = year
    return found


def find_differences(old: dict, new: dict) -> list[list]:
    """Each filed line, reporter field or peer figure that moved in a published year."""
    rows = []
    for slug, school in new.items():
        before = by_year(old[slug])
        for fy, year in by_year(school).items():
            if fy not in before:
                continue
            for code, item in year["items"].items():
                was = before[fy]["items"][code]
                if was != item:
                    rows.append([fy, slug, code, *(f"{money(i['value'])} (flag {i['flag'].strip() or 'none'})" for i in (was, item))])
            for name, value in year["reporter"].items():
                if before[fy]["reporter"][name] != value:
                    rows.append([fy, slug, name, str(before[fy]["reporter"][name]), str(value)])
            # Compare the unrounded figures. Only the display is rounded.
            for group in GROUPS:
                for metric in METRICS:
                    pair = [(one.get("peers") or {}).get(group, {}).get(metric) for one in (before[fy], year)]
                    if pair[0] != pair[1]:
                        rows.append([fy, slug, f"{METRICS[metric]} peers ({group})", *map(peer_text, pair)])
            for key, label in (("power", "Purchasing power"), ("peers", "Band change")):
                field = "real" if key == "power" else "bandChanged"
                pair = [one.get(key, {}).get(field) for one in (before[fy], year)]
                if pair[0] != pair[1]:
                    rows.append([fy, slug, label, *map(share if key == "power" else str, pair)])
        steps = {step["to"]: step for step in old[slug]["series"]["endowment"]}
        for step in school["series"]["endowment"]:
            fy = step["to"]
            if fy in steps and step != steps[fy]:
                rows.append([fy, slug, "Endowment growth", *(
                    f"{share(s['growth'])}, {s['status']}, gap {money(s['gap'])}" for s in (steps[fy], step)
                )])
    return rows


def find_exclusions(data: dict, fy: int) -> dict[str, dict[str, int]]:
    """How the broader pool reconciles to every F2 filer. Returns depend on the closing month."""
    seen: dict[str, dict[str, int]] = {}
    for school in data.values():
        year = by_year(school).get(fy, {})
        for metric in METRICS if "peers" in year else ():
            peer = year["peers"]["broader"][metric]
            key = METRICS[metric] + (f", {year['end']}" if metric == "investmentReturn" else "")
            seen.setdefault(key, {"Eligible": peer["count"], **dict(sorted(peer["excluded"].items()))})
    return seen


# --- Report -------------------------------------------------------------------


def money(value: int | None) -> str:
    return "held" if value is None else f"{'−' if value < 0 else ''}${abs(value):,}"


def share(value: float | None) -> str:
    return "held" if value is None else f"{value:.2%}".replace("-", "−")


def peer_text(peer: dict | None) -> str:
    return "none" if peer is None else f"{peer['count']} peers, {peer['count'] + sum(peer['excluded'].values())} filers, median {share(peer['median'])}"


def table(header: list[str], rows: list) -> list[str]:
    """A Markdown table. Source text cannot add markup, links or mentions."""
    def line(cells):
        return "| " + " | ".join(re.sub(r"([\\|`<>\[\]*_@#])", r"\\\1", " ".join(str(cell).split())).replace("\\@", "@\u200b") for cell in cells) + " |"

    shown = [line(header), "|" + "---|" * len(header), *map(line, rows[:ROWS_SHOWN])]
    if len(rows) > ROWS_SHOWN:
        shown += ["", f"{len(rows) - ROWS_SHOWN} more rows are in summary.json."]
    return [*shown, ""]


def report(old: dict, new: dict, old_pins: dict, pins: dict, changed: list[int]) -> tuple[dict, str]:
    before, now = find_exceptions(old), find_exceptions(new)
    result = {
        "new_years": [fy for fy in changed if fy not in sources(old)],
        "files": [[name, old_pins.get(name, "new"), pins[name]] for name in pins if pins[name] != old_pins.get(name)],
        "releases": [[fy, source["member"], source["status"]] for fy, source in sorted(sources(new).items())],
        "annual": [
            [fy, slug, money(year["items"]["F2D16"]["value"]), money(year["items"]["F2E131"]["value"]), money(year["items"]["F2H02"]["value"]),
             share(step["growth"]) if step else "first year", share(year.get("power", {}).get("real"))]
            for fy in changed for slug, school in new.items()
            for year in [by_year(school).get(fy)] if year
            for step in [next((s for s in school["series"]["endowment"] if s["to"] == fy), None)]
        ],
        "differences": find_differences(old, new),
        "exclusions": {str(fy): find_exclusions(new, fy) for fy in changed},
        "exceptions": sorted(map(list, now - before)),
        "resolved_exceptions": sorted(map(list, before - now)),
        "standing_exceptions": sorted(map(list, now & before)),
    }
    result["revised_years"] = [fy for fy in changed if fy not in result["new_years"]]
    result["new_exceptions"] = len(result["exceptions"])
    years = lambda fys: ", ".join(f"FY{fy}" for fy in fys) or "none"
    text = [
        "## Finance pilot refresh", "",
        f"New years: {years(result['new_years'])}. Revised years: {years(result['revised_years'])}. Schools: {len(new)}.", "",
        "Left out, confirmed multi-campus in that year's directory: "
        + ("; ".join(f"{slug} {years(sorted(fys))}" for slug, fys in OUT_OF_SCOPE.items()) or "none") + ".", "",
        "### Source files", "", *table(["File", "Previous SHA-256", "New SHA-256"], [[n, a[:12], b[:12]] for n, a, b in result["files"]]),
        *table(["Fiscal year", "Member read", "Release label"], result["releases"]),
        "### Annual figures for new and revised years", "",
        *table(["Year", "School", "Revenue", "Expenses", "Closing endowment", "Growth", "Real growth"], result["annual"]),
        "### Differences in years already published", "",
        *(table(["Year", "School", "Field", "Published", "Proposed"], result["differences"]) if result["differences"] else ["None.", ""]),
        "### Peer pool exclusions", "",
        *table(["Year", "Comparison", "Group", "Filers"],
               [[fy, key, reason, count] for fy, pools in result["exclusions"].items() for key, pool in pools.items() for reason, count in pool.items()]),
        "### Exceptions to review", "",
        *(table(["Year", "School", "Finding"], result["exceptions"]) if result["exceptions"] else ["None new.", ""]),
        f"{len(result['standing_exceptions'])} already published and {len(result['resolved_exceptions'])} no longer present. summary.json lists both.", "",
    ]
    return result, "\n".join(text)


# --- Command ------------------------------------------------------------------


def write_all(root: Path, outputs: dict[str, bytes]) -> None:
    """Write every file or put the originals back."""
    originals = {name: (root / name).read_bytes() for name in outputs}
    try:
        for name, content in outputs.items():
            (root / name).write_bytes(content)
    except BaseException:
        for name, content in originals.items():
            (root / name).write_bytes(content)
        raise


def refresh(source: Path, root: Path, *, download_first: bool = False, opener=None) -> tuple[dict, str]:
    old_pins = f2.load_digests(root / PINS)
    pinned = pinned_years(old_pins)
    paths = {slug: f"{RELEASED}/{slug}.json" for slug in SCHOOLS}
    if {path.name for path in (root / RELEASED).iterdir()} != {f"{slug}.json" for slug in SCHOOLS}:
        raise SourceError("The committed school files are not exactly the reviewed roster")
    manifest = (root / MANIFEST).read_bytes()
    if manifest != manifest_text(digests(root / RELEASED)).encode():
        raise SourceError(f"{MANIFEST} does not match the committed school files")
    old = {slug: json.loads((root / path).read_bytes()) for slug, path in paths.items()}
    for slug, school in old.items():
        filed = {fy: old_pins[source_files([fy])[0]] for fy in pinned if fy not in OUT_OF_SCOPE.get(slug, ())}
        if school["unitid"] != SCHOOLS[slug] or {fy: year["source"]["sha256"] for fy, year in by_year(school).items()} != filed:
            raise SourceError(f"The committed {slug} file does not match its federal ID, years or source pins")

    if download_first:
        fetch(source, pinned, opener)
    pins = read_pins(source, pinned)
    years = pinned_years(pins)
    kept = load_cpi(root / CPI_ROWS)
    cpi = extend_cpi(kept, load_cpi(source / "cpi.csv"), years)
    new = build(source, pins=pins, cpi={month: float(value) for month, value in cpi.items()})
    outputs = {
        paths[slug]: (json.dumps(school, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode()
        for slug, school in sorted(new.items())
    }
    outputs[MANIFEST] = manifest_text({Path(name).stem: hashlib.sha256(content).hexdigest() for name, content in outputs.items()}).encode()
    # The digests file covers every school file, so its own digest names the snapshot.
    base = {"status": "unchanged", "years": list(years),
            "previous_sha256": hashlib.sha256(manifest).hexdigest(), "snapshot_sha256": hashlib.sha256(outputs[MANIFEST]).hexdigest()}
    if pins == old_pins:
        if outputs[MANIFEST] != manifest or cpi != kept:
            raise SourceError("The source files are unchanged but the committed school files do not rebuild from them")
        return base, "Finance pilot: no source changed and every published school file rebuilt exactly.\n"

    changed = [fy for fy in years if any(pins[name] != old_pins.get(name) for name in source_files([fy]))]
    check_sources(old, new)
    check_unchanged_years(old, new, set(changed))
    result, text = report(old, new, old_pins, pins, changed)
    outputs |= {
        PINS: "".join(f"{pins[name]}  {name}\n" for name in source_files(years)).encode(),
        CPI_ROWS: "".join(["observation_date,CPIAUCNS\n", *(f"{month}-01,{value}\n" for month, value in cpi.items())]).encode(),
    }
    write_all(root, outputs)
    return base | result | {"status": "changed"}, text


def main(argv: list[str] | None = None, *, root: Path = ROOT, opener=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path, help="Folder of NCES ZIPs and cpi.csv")
    parser.add_argument("--fetch", action="store_true", help="Download the public files into this empty folder first")
    parser.add_argument("--evidence", type=Path, required=True, help="Folder for summary.json and summary.md")
    args = parser.parse_args(argv)
    args.evidence.mkdir(parents=True, exist_ok=True)
    for name in ("summary.json", "summary.md"):  # An earlier result must not outlive a failure.
        (args.evidence / name).unlink(missing_ok=True)
    try:
        result, text = refresh(args.source, root, download_first=args.fetch, opener=opener)
    except Exception as exc:  # Whatever went wrong, report it and propose nothing.
        reason = str(exc) if isinstance(exc, SourceError) else f"{type(exc).__name__}: {exc}"
        result, text = {"status": "blocked", "reason": reason}, f"Finance pilot refresh blocked. Nothing was changed.\n\n    {' '.join(reason.split())}\n"
    (args.evidence / "summary.md").write_text(text, encoding="utf-8")
    (args.evidence / "summary.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"{result['status']}: {result.get('reason') or result['snapshot_sha256']}", file=sys.stderr if result["status"] == "blocked" else sys.stdout)
    return 1 if result["status"] == "blocked" else 0


if __name__ == "__main__":
    raise SystemExit(main())
