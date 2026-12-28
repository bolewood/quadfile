#!/usr/bin/env python3
"""Compute signed finance exhibits from cached NCES IPEDS Finance F2 files.

PRD 056. Reads pinned local ZIPs only: Finance, FLAGS and the institutional
directory for each fiscal year, each with its own dictionary. Every exhibit
stands on its own operands, so a held endowment never hides a balanced revenue
diagram. Held amounts become null with a reason, and the source text and flag
are kept.

The endowment draw-rate recipe has its own rules and does not use this module.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import os
import re
import sys
import tempfile
import zipfile
from pathlib import Path
from typing import Any, Iterable, Mapping, NamedTuple

from openpyxl import load_workbook

DEFAULT_DIGESTS = Path(__file__).with_name("finance_sources.sha256")
LEGACY_FILES = "https://nces.ed.gov/ipeds/datacenter/data/"
COMPLETE_FILES = "https://nces.ed.gov/ipeds/complete-data-files/"
DEFINITION_VERSION = "f2-exhibits-2"
MAX_SAFE_INTEGER = 2**53 - 1

# Variable titles as printed in the F2 dictionary. Each release's own dictionary
# must still match before its codes are treated as the same measures.
TITLES = {
    "F2A02": "Total assets",
    "F2A03": "Total liabilities",
    "F2A03A": "Debt related to Property, Plant, and Equipment",
    "F2A04": "Total unrestricted net assets",
    "F2A05": "Total restricted net assets",
    "F2A06": "Total net assets",
    "F2B01": "Total revenues and investment return",
    "F2B02": "Total expenses",
    "F2B03": "Other specific changes in net assets",
    "F2B04": "Total change in net assets",
    "F2B05": "Net assets, beginning of the year",
    "F2B06": "Adjustments to beginning of year net assets",
    "F2B07": "Net assets, end of the year",
    "F2D01": "Tuition and fees - Total",
    "F2D02": "Federal appropriations - Total",
    "F2D03": "State appropriations - Total",
    "F2D04": "Local appropriations - Total",
    "F2D05": "Federal grants and contracts - Total",
    "F2D06": "State grants and contracts - Total",
    "F2D07": "Local grants and contracts - Total",
    "F2D08": "Private gifts, grants, and contracts - Total",
    "F2D09": "Contributions from affiliated entities - Total",
    "F2D10": "Investment return - Total",
    "F2D11": "Sales and services of educational activities - Total",
    "F2D12": "Sales and services of auxiliary enterprises - Total",
    "F2D13": "Hospital revenue - Total",
    "F2D14": "Independent operations revenue - Total",
    "F2D15": "Other revenue - Total",
    "F2D16": "Total revenues and investment return - Total",
    "F2E011": "Instruction-Total amount",
    "F2E021": "Research-Total amount",
    "F2E031": "Public service-Total amount",
    "F2E041": "Academic support-Total amount",
    "F2E051": "Student service-Total amount",
    "F2E061": "Institutional support-Total amount",
    "F2E071": "Auxiliary enterprises-Total amount",
    "F2E081": "Net grant aid to students-Total amount",
    "F2E091": "Hospital services-Total amount",
    "F2E101": "Independent operations-Total Amount",
    "F2E121": "Other expenses-Total amount",
    "F2E131": "Total expenses-Total amount",
    "F2E136": "Total expenses-Interest",
    "F2H01": "Value of endowment assets at the beginning of the fiscal year",
    "F2H02": "Value of endowment assets at the end of the fiscal year",
    "F2H03A": "New gifts and additions",
    "F2H03B": "Endowment net investment return",
    "F2H03C": "Spending distribution for current use",
    "F2H03D": "Other changes in value of endowment net assets",
}
# Lines a year's form never asked for. The dictionary and file must both agree.
UNSUPPORTED = {2019: ("F2H03A", "F2H03B", "F2H03C", "F2H03D")}
NOT_COLLECTED = "Not collected on the FY{fy} form, which has opening and closing endowment values only"

LABELS = {
    code: re.sub(r"\s*-\s*total( amount)?$", "", title, flags=re.I)
    for code, title in TITLES.items()
} | {
    "F2E136": "Interest expense",
    "F2H03D": "Other changes (calculated residual)",
}

REVENUE_GROUPS = (
    ("Net tuition and fees", ("F2D01",)),
    ("Government support", tuple(f"F2D{n:02}" for n in range(2, 8))),
    ("Private and affiliated support", ("F2D08", "F2D09")),
    ("Investment return", ("F2D10",)),
    ("Auxiliary sales", ("F2D12",)),
    ("Other revenue", ("F2D11", "F2D13", "F2D14", "F2D15")),
)
EXPENSE_GROUPS = (
    ("Instruction", ("F2E011",)),
    ("Research and public service", ("F2E021", "F2E031")),
    ("Academic support", ("F2E041",)),
    ("Student services", ("F2E051",)),
    ("Institutional support", ("F2E061",)),
    ("Auxiliary and other expenses", ("F2E071", "F2E081", "F2E091", "F2E101", "F2E121")),
)
REVENUE_LINES = tuple(sorted(code for _, codes in REVENUE_GROUPS for code in codes))
EXPENSE_LINES = tuple(sorted(code for _, codes in EXPENSE_GROUPS for code in codes))

# Derived lines and the signed operands that must reproduce them exactly.
# Order matters: F2B07 uses F2B04.
FORMULAS: dict[str, tuple[tuple[int, str], ...]] = {
    "F2D16": tuple((1, code) for code in REVENUE_LINES),
    "F2E131": tuple((1, code) for code in EXPENSE_LINES),
    "F2A06": ((1, "F2A02"), (-1, "F2A03")),
    "F2B04": ((1, "F2B01"), (-1, "F2B02"), (1, "F2B03")),
    "F2B07": ((1, "F2B05"), (1, "F2B06"), (1, "F2B04")),
    "F2H03D": ((1, "F2H02"), (-1, "F2H01"), (-1, "F2H03A"), (-1, "F2H03B"), (-1, "F2H03C")),
}
EXHIBITS = {
    "diagram": REVENUE_LINES + ("F2D16",) + EXPENSE_LINES + ("F2E131",),
    "position": ("F2A02", "F2A03", "F2A04", "F2A05", "F2A06"),
    "bridge": tuple(f"F2B{n:02}" for n in range(1, 8)),
    "endowment": ("F2H01", "F2H02", "F2H03A", "F2H03B", "F2H03C", "F2H03D"),
}
# Shown beside an exhibit but not needed for it.
OPTIONAL = {"diagram": ("F2E136",), "position": ("F2A03A",)}

FLAG_LABELS = {
    "A": "Not applicable",
    "B": "Institution left item blank",
    "C": "Analyst corrected reported value",
    "D": "Do not know",
    "G": "Data generated from other data values",
    "H": "Value not derived - data not usable",
    "J": "Logical imputation",
    "K": "Ratio adjustment",
    "L": "Imputed using the Group Median procedure",
    "N": "Imputed using Nearest Neighbor procedure",
    "P": "Imputed using Carry Forward procedure",
    "R": "Reported",
    "Z": "Implied zero",
}

# Codes read from the FLAGS and directory files, as each year's dictionary prints them.
CODES = {
    "FLAGS": {
        ("FORM_F", "2"): "FASB Reporting Standards",
        ("PRCH_F", "-2"): "Not applicable",
        ("PRCH_F", "1"): "Parent record - includes data from branch campuses",
        ("PRCH_F", "2"): "Child record - data reported with parent campus",
        ("PRCH_F", "3"): "Partial child record - reports revenues/expenses. Assets/liabilties reported with parent",
        ("PRCHTP_F", "-2"): "Not applicable",
        ("STAT_F", "1"): "Respondent",
    },
    "HD": {
        ("CONTROL", "2"): "Private not-for-profit",
        ("DEGGRANT", "1"): "Degree-granting",
        ("F1SYSTYP", "1"): "Institution is part of a multi-institution or multi-campus organization",
        ("F1SYSTYP", "2"): "Institution is NOT part of a multi-institution or multi-campus organization",
        ("ICLEVEL", "1"): "Four or more years",
        ("UGOFFER", "1"): "Undergraduate degree or certificate offering",
    },
}

POSITIVE_DISTRIBUTION = "F2H03C is positive and its direction is undocumented"
RATIOS = {"distribution": ("F2H03C", -1), "investmentReturn": ("F2H03B", 1)}


class SourceError(ValueError):
    """The requested source cannot be trusted or found. Nothing is written."""


class Record(NamedTuple):
    number: int  # CSV record, counting the header as 1
    values: dict[str, str]


class Table(NamedTuple):
    file: str
    sha256: str
    member: str
    member_sha256: str
    columns: frozenset[str]
    records: dict[str, Record]
    dictionary: str = ""
    dictionary_sha256: str = ""


class Release(NamedTuple):
    fy: int
    finance: Table
    flags: Table
    directory: Table
    dictionary: str
    dictionary_sha256: str
    status: str
    status_note: str | None = None


# --- Source files -----------------------------------------------------------


def files_url(fy: int) -> str:
    return COMPLETE_FILES if fy >= 2023 else LEGACY_FILES


def load_digests(path: Path) -> dict[str, str]:
    """Read `sha256sum` output into {file name: digest}."""
    digests: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        match = re.fullmatch(r"([0-9a-f]{64}) [ *](\S+)", line.rstrip())
        if not match or match[2] in digests:
            raise SourceError(f"unreadable or repeated digest line: {line!r}")
        digests[match[2]] = match[1]
    return digests


def open_pinned(source_dir: Path, name: str, digests: Mapping[str, str]) -> tuple[zipfile.ZipFile, str]:
    if name not in digests:
        raise SourceError(f"{name} has no pinned digest")
    try:
        content = (source_dir / name).read_bytes()
    except OSError as exc:
        raise SourceError(f"requested table {name} is missing: {exc.strerror}") from exc
    digest = hashlib.sha256(content).hexdigest()
    if digest != digests[name]:
        raise SourceError(f"{name} does not match its pinned digest")
    try:
        archive = zipfile.ZipFile(io.BytesIO(content))
        damaged = archive.testzip()
    except zipfile.BadZipFile as exc:
        raise SourceError(f"{name} is not a readable ZIP") from exc
    if damaged:
        raise SourceError(f"{name} contains a damaged member: {damaged}")
    return archive, digest


def read_table(source_dir: Path, name: str, digests: Mapping[str, str]) -> Table:
    archive, digest = open_pinned(source_dir, name, digests)
    stem = Path(name).stem.lower()
    members = {member.lower(): member for member in archive.namelist()}
    # NCES ships the final release beside the provisional one with an _rv suffix.
    member = members.get(f"{stem}_rv.csv") or members.get(f"{stem}.csv")
    if member is None:
        raise SourceError(f"{name} has no {stem}.csv member")
    content = archive.read(member)
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = content.decode("cp1252", errors="replace")
    rows = csv.reader(io.StringIO(text, newline=""))
    header = [column.strip() for column in next(rows, [])]
    if "UNITID" not in header or len(set(header)) != len(header):
        raise SourceError(f"{member} has a missing UNITID or repeated column")
    records: dict[str, Record] = {}
    for number, row in enumerate(rows, 2):
        if not row:
            continue
        if len(row) != len(header):
            raise SourceError(f"{member} record {number} has {len(row)} of {len(header)} columns")
        values = dict(zip(header, row))
        unitid = values["UNITID"].strip()
        if unitid in records:
            raise SourceError(f"{member} repeats UNITID {unitid}")
        records[unitid] = Record(number, values)
    if not records:
        raise SourceError(f"{member} is empty")
    return Table(name, digest, member, hashlib.sha256(content).hexdigest(), frozenset(header), records)


def read_dictionary(archive: zipfile.ZipFile) -> dict[str, list[list[str]]]:
    """Return the dictionary workbook's sheets as nonempty text cells."""
    member = next((name for name in archive.namelist() if name.lower().endswith(".xlsx")), None)
    if member is None:
        raise SourceError("dictionary ZIP has no workbook")
    book = load_workbook(io.BytesIO(archive.read(member)), read_only=True, data_only=True)
    return {
        sheet.title.strip().lower(): [
            [str(cell).strip() for cell in row if cell is not None] for row in sheet.values
        ]
        for sheet in book
    }


def release_status(introduction: list[list[str]], member: str) -> str:
    """Read the release label NCES prints for this member, never guess from its name."""
    stem = Path(member).stem.upper()
    rows = [row for row in introduction if row]
    names = [row[1].upper() for row in rows if row[0] == "Filename" and len(row) > 1]
    for row, following in zip(rows, rows[1:]):
        if row == ["Filename", stem]:
            match = re.fullmatch(r"(Provisional|Final(?:/revised)?) release:", following[0])
            if match and len(following) > 1:
                return f"{match[1].removesuffix('/revised')} release, {following[1]}"
    title = next((re.fullmatch(r"\((Provisional|Final)(?:/revised)? release\)", row[0]) for row in rows[1:2]), None)
    if title and names == [stem]:
        return f"{title[1]} release"
    return f"{'Revised' if stem.endswith('_RV') else 'Published'} CSV, release status unverified"


def status_conflict(introduction: list[list[str]], status: str) -> str | None:
    """Say so when the dictionary's title and its entry for this member disagree."""
    title = next((row[0] for row in introduction[1:2] if row), "")
    match = re.fullmatch(r"\((Provisional|Final)(?:/revised)? release\)", title)
    kind = status.split()[0]
    if not match or kind not in ("Provisional", "Final") or match[1] == kind:
        return None
    return f"The dictionary is titled {title[1:-1]!r} but lists this file as {status!r}. The file's own entry is used."


def check_dictionary(sheets: Mapping[str, list[list[str]]], absent: Iterable[str] = ()) -> None:
    """Refuse a release whose variables or flags changed meaning."""
    rows = sheets.get("varlist") or [[]]
    header = [cell.lower() for cell in rows[0]]
    if "varname" not in header or "vartitle" not in header:
        raise SourceError("dictionary has no readable variable list")
    name, title = header.index("varname"), header.index("vartitle")
    titles = {row[name]: row[title].strip() for row in rows[1:] if len(row) > title}
    changed = sorted(code for code, expected in TITLES.items() if titles.get(code) != (None if code in absent else expected))
    if changed:
        raise SourceError(f"dictionary titles need review for {', '.join(changed)}")
    flags = {
        row[0].strip(): row[1].strip().rstrip(";")
        for row in sheets.get("imputation values", [])
        if len(row) == 2 and row[0] != "CodeValue"
    }
    if flags != FLAG_LABELS:
        raise SourceError("dictionary item flags need review")


def read_coded_table(source_dir: Path, family: str, fy: int, digests: Mapping[str, str]) -> Table:
    """Read FLAGS or HD with its own dictionary. Refuse codes that changed meaning."""
    name = f"{family}{fy}_Dict.zip"
    archive, digest = open_pinned(source_dir, name, digests)
    sheets = read_dictionary(archive)
    # Codes rarely change, so an older year's dictionary would otherwise pass.
    if ["Filename", f"{family}{fy}"] not in sheets.get("introduction", []):
        raise SourceError(f"{name} does not describe {family}{fy}")
    rows = sheets.get("frequencies") or [[]]
    header = [cell.lower() for cell in rows[0]]
    if not {"varname", "codevalue", "valuelabel"} <= set(header):
        raise SourceError(f"{name} has no readable code list")
    at = [header.index(column) for column in ("varname", "codevalue", "valuelabel")]
    labels = {(row[at[0]], row[at[1]]): row[at[2]] for row in rows[1:] if len(row) > max(at)}
    changed = [" ".join(key) for key, expected in CODES[family].items() if labels.get(key) != expected]
    if changed:
        raise SourceError(f"{name} codes need review for {', '.join(changed)}")
    table = read_table(source_dir, f"{family}{fy}.zip", digests)
    return table._replace(dictionary=name, dictionary_sha256=digest)


def load_release(source_dir: Path, digests: Mapping[str, str], fy: int) -> Release:
    finance_name = f"F{(fy - 1) % 100:02}{fy % 100:02}_F2"
    dictionary_name = f"{finance_name}_Dict.zip"
    dictionary, dictionary_digest = open_pinned(source_dir, dictionary_name, digests)
    sheets = read_dictionary(dictionary)
    absent = UNSUPPORTED.get(fy, ())
    check_dictionary(sheets, absent)
    finance = read_table(source_dir, f"{finance_name}.zip", digests)
    unexpected = sorted(finance.columns & {name for code in absent for name in (code, f"X{code}")})
    if unexpected:
        raise SourceError(f"{finance.member} has columns its dictionary omits: {', '.join(unexpected)}")
    introduction = sheets.get("introduction", [])
    status = release_status(introduction, finance.member)
    release = Release(
        fy,
        finance,
        read_coded_table(source_dir, "FLAGS", fy, digests),
        read_coded_table(source_dir, "HD", fy, digests),
        dictionary_name,
        dictionary_digest,
        status,
        status_conflict(introduction, status),
    )
    for table, needed in (
        (release.finance, {name for code in TITLES if code not in absent for name in (code, f"X{code}")}),
        (release.flags, {"FORM_F", "PRCH_F", "PRCHTP_F", "IDX_F", "PCF_F", "STAT_F", "FYBEG", "FYEND"}),
        (release.directory, {"INSTNM", "STABBR", "CONTROL", "F1SYSTYP", "ICLEVEL", "UGOFFER", "DEGGRANT"}),
    ):
        missing = sorted(needed - table.columns)
        if missing:
            raise SourceError(f"{table.member} is missing {', '.join(missing)}")
    return release


# --- One school-year --------------------------------------------------------


def read_item(row: Mapping[str, str], code: str) -> dict[str, Any]:
    """Apply the PRD 056 flag rules. Null value always carries a reason."""
    raw, flag = row[code], row[f"X{code}"]
    key, text = flag.strip(), raw.strip()
    value = int(text) if re.fullmatch(r"-?[0-9]+", text) else None
    reason = None
    if key not in FLAG_LABELS:
        reason = f"Reporting flag {key!r} is missing or unknown"
    elif key not in ("R", "Z", "G"):
        reason = f"Flag {key}: {FLAG_LABELS[key]}"
    elif key == "G" and code not in FORMULAS:
        reason = "Flag G: generated value has no verified formula"
    elif value is None:
        reason = "Blank or not a whole-dollar amount"
    elif key == "Z" and value != 0:
        reason = "Flag Z: implied zero conflicts with a nonzero amount"
    elif abs(value) > MAX_SAFE_INTEGER:
        reason = "Amount is too large to publish exactly"
    item = {
        "label": LABELS[code],
        "value": None if reason else value,
        "flag": flag,
        "raw": raw,
        "flagLabel": FLAG_LABELS.get(key, "Unknown"),
    }
    if reason:
        item["reason"] = reason
    return item


def read_items(row: Mapping[str, str], fy: int, codes: Iterable[str] = TITLES) -> dict[str, dict[str, Any]]:
    """Read each line. One the form never asked for is marked, not shown as blank or zero."""
    absent = UNSUPPORTED.get(fy, ())
    return {
        code: {
            "label": LABELS[code], "value": None, "flag": "", "raw": "", "flagLabel": "Not collected",
            "unsupported": True, "reason": NOT_COLLECTED.format(fy=fy),
        } if code in absent else read_item(row, code)
        for code in codes
    }


def withhold(item: dict[str, Any], reason: str) -> None:
    item["value"] = None
    item["reason"] = reason


def apply_formula(items: Mapping[str, dict[str, Any]], code: str) -> int | None:
    """Recompute a derived line, or None when an operand is held."""
    operands = [(sign, items[operand]["value"]) for sign, operand in FORMULAS[code]]
    if any(value is None for _, value in operands):
        return None
    return sum(sign * value for sign, value in operands)


def read_period(flags: Mapping[str, str], fy: int) -> tuple[str, str, int | None, str | None]:
    """Return begin, end, length in months and any reason the period is unverified."""
    months = []
    for name in ("FYBEG", "FYEND"):
        match = re.fullmatch(r"(0[1-9]|1[0-2])([0-9]{4})", flags[name].strip())
        if not match:
            return "", "", None, "Fiscal period is not reported"
        months.append(int(match[2]) * 12 + int(match[1]) - 1)
    begin, end = (f"{month // 12}-{month % 12 + 1:02}" for month in months)
    length = months[1] - months[0] + 1
    # An IPEDS finance year holds fiscal years ending October through September.
    if length < 1 or not (fy - 1) * 12 + 9 <= months[1] <= fy * 12 + 8:
        return begin, end, length, f"Fiscal period does not belong to the FY{fy} release"
    return begin, end, length, None


def read_scope(flags: Mapping[str, str], control: str) -> tuple[str, dict[str, str]]:
    """Return reporter status and the exhibits that do not describe this campus."""
    form, relation, parent = (flags[name].strip() for name in ("FORM_F", "PRCH_F", "IDX_F"))
    if form != "2":
        return "unresolved", dict.fromkeys(EXHIBITS, "Institution did not file the F2 finance form")
    if control != "2":
        return "unresolved", dict.fromkeys(EXHIBITS, "Only private nonprofit filers are reviewed for these exhibits")
    if flags["STAT_F"].strip() != "1":
        return "unresolved", dict.fromkeys(EXHIBITS, "Institution was not a full finance respondent")
    if relation == "-2" and parent == "-2":
        if flags["PRCHTP_F"].strip() != "-2" or flags["PCF_F"].strip() not in ("", "."):
            return "unresolved", dict.fromkeys(EXHIBITS, "Conflicting finance affiliation or allocation")
        return "standalone", {}
    if relation == "1":
        return "parent", dict.fromkeys(EXHIBITS, "Totals include other campuses")
    if relation == "2":
        return "child", dict.fromkeys(EXHIBITS, "Finance data are reported by a parent institution")
    if relation == "3" and re.fullmatch(r"[0-9]{6}", parent):
        # NCES: reports its own revenues and expenses; the parent reports the rest.
        reason = "Assets, liabilities and system-wide amounts are reported by a parent institution"
        return "partial child", {name: reason for name in EXHIBITS if name != "diagram"}
    return "unresolved", dict.fromkeys(EXHIBITS, "Reporting entity is unresolved")


def build_mode(items: Mapping[str, dict[str, Any]], *, investments: bool) -> dict[str, Any] | None:
    """Build both sides from signed lines. None when there is nothing to draw."""
    left: list[dict[str, Any]] = []
    right: list[dict[str, Any]] = []
    totals = {"revenue": 0, "expense": 0}
    reversed_revenue: list[dict[str, Any]] = []
    reversed_expense: list[dict[str, Any]] = []
    for kind, groups, same, reversals, note in (
        ("revenue", REVENUE_GROUPS, left, reversed_revenue, "revenue reduction"),
        ("expense", EXPENSE_GROUPS, right, reversed_expense, "expense credit"),
    ):
        for label, group in groups:
            lines = {code: items[code]["value"] for code in group if investments or code != "F2D10"}
            totals[kind] += sum(lines.values())
            # Split signs first: a grouped net could hide a reversal.
            for sign, side, name in ((1, same, label), (-1, reversals, f"{label} ({note})")):
                part = {code: value for code, value in lines.items() if value * sign > 0}
                if part:
                    side.append({"label": name, "kind": kind, "value": sum(part.values()), "codes": list(part)})
    # Ordinary flows come first on each side, then reversals, then the difference.
    left += reversed_expense
    right += reversed_revenue
    revenue, expenses = totals["revenue"], totals["expense"]
    difference = revenue - expenses
    if difference:
        side, label = (right, "Revenue above expenses") if difference > 0 else (left, "Expenses above revenue")
        side.append({"label": f"Difference: {label.lower()}", "kind": "difference", "value": difference, "codes": []})
    width = sum(abs(flow["value"]) for flow in left)
    if width != sum(abs(flow["value"]) for flow in right):
        raise AssertionError("signed flows do not balance")
    if not width:
        return None
    return {
        "revenue": revenue, "expenses": expenses, "difference": difference,
        "width": width, "left": left, "right": right,
    }


def exhibit_reasons(items: Mapping[str, dict[str, Any]], scope: Mapping[str, str]) -> dict[str, str]:
    """Explain each held exhibit from its own operands."""

    def differs(code: str, other: str) -> bool:
        pair = items[code]["value"], items[other]["value"]
        return None not in pair and pair[0] != pair[1]

    reasons = dict(scope)
    for name, codes in EXHIBITS.items():
        if name in reasons:
            continue
        missing = next((items[code]["reason"] for code in codes if items[code].get("unsupported")), None)
        if missing:
            reasons[name] = missing
            continue
        problems = [f"{code}: {items[code]['reason']}" for code in codes if items[code]["value"] is None]
        if not problems:
            problems = [
                f"{code} does not equal its components"
                for code in codes
                if code in FORMULAS and apply_formula(items, code) != items[code]["value"]
            ]
        if not problems and name == "position":
            if items["F2A04"]["value"] + items["F2A05"]["value"] != items["F2A06"]["value"]:
                problems.append("F2A06 does not equal F2A04 plus F2A05")
        if name == "bridge":
            # The bridge must land on the balance sheet's own closing figure.
            if items["F2A06"]["value"] is None:
                problems.append("F2A06 is held, so the closing balance is unverified")
            for code, other in (("F2B07", "F2A06"), ("F2B01", "F2D16"), ("F2B02", "F2E131")):
                if differs(code, other):
                    problems.append(f"{code} differs from {other}")
        if name == "endowment" and (items["F2H03C"]["value"] or 0) > 0:
            problems.append(POSITIVE_DISTRIBUTION)
        if problems:
            reasons[name] = "; ".join(problems)
    return reasons


def build_ratios(items: Mapping[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Signed ratios to opening endowment, each held on its own inputs."""
    opening = items["F2H01"]["value"]
    residual, expected = items["F2H03D"]["value"], apply_formula(items, "F2H03D")
    ratios = {}
    for name, (code, sign) in RATIOS.items():
        amount = items[code]["value"]
        reason = None
        if items[code].get("unsupported"):
            reason = items[code]["reason"]
        elif opening is None or amount is None:
            reason = "Opening value or component is held"
        elif opening <= 0:
            reason = "Opening endowment is not positive"
        elif name == "distribution" and amount > 0:
            reason = POSITIVE_DISTRIBUTION
        elif None not in (residual, expected) and residual != expected:
            reason = "Endowment components do not equal the reported change"
        ratio: dict[str, Any] = {
            "value": None if reason else sign * amount / opening,
            "numerator": code, "denominator": "F2H01",
        }
        if reason:
            ratio["reason"] = reason
        ratios[name] = ratio
    return ratios


def build_year(release: Release, unitid: str, *, withdrawn: Mapping[str, str] | None = None) -> dict[str, Any]:
    for table in (release.finance, release.flags, release.directory):
        if unitid not in table.records:
            raise SourceError(f"UNITID {unitid} is not in {table.member}")
    finance = release.finance.records[unitid]
    flag_record = release.flags.records[unitid]
    flags = flag_record.values
    directory = release.directory.records[unitid].values
    begin, end, months, period_reason = read_period(flags, release.fy)
    status, scope = read_scope(flags, directory["CONTROL"].strip())
    # A standalone finance response alone cannot clear a possible system
    # affiliation. This proof has no reviewed campus exceptions.
    if status == "standalone" and directory["F1SYSTYP"].strip() != "2":
        scope = dict.fromkeys(EXHIBITS, "Campus scope needs review against the institutional directory")
    if period_reason:
        scope = dict.fromkeys(EXHIBITS, period_reason) | scope

    items = read_items(finance.values, release.fy)
    # For an explicitly reviewed withdrawal, suppress the source cell in the
    # reader and CSV. Keep the original ZIP untouched. Recompute dependants below.
    for code, reason in (withdrawn or {}).items():
        if code not in items or items[code].get("unsupported") or not reason.strip():
            raise SourceError(f"Withdrawal needs an item on the FY{release.fy} form and a reason")
        withhold(items[code], reason)
        items[code]["raw"] = ""
    # A system total must not pass for a campus figure anywhere downstream.
    for name, reason in scope.items():
        for code in EXHIBITS[name] + OPTIONAL.get(name, ()):
            if not items[code].get("unsupported"):
                withhold(items[code], reason)
    for code in FORMULAS:
        item = items[code]
        if item["flag"].strip() == "G" and item["value"] is not None and apply_formula(items, code) != item["value"]:
            withhold(item, "Flag G: generated value could not be verified from eligible inputs")

    reasons = exhibit_reasons(items, scope)
    ratios = build_ratios(items)
    if withdrawn:
        # Hiding an operand can also hide the disagreement that held a figure.
        # A withdrawal may only ever remove figures, so keep the earlier holds.
        filed = build_year(release, unitid)
        reasons = filed["reasons"] | reasons
        for name, ratio in filed["ratios"].items():
            if "reason" in ratio and "reason" not in ratios[name]:
                ratios[name] = ratio
    modes: dict[str, Any] = {"included": None, "excluded": None}
    if "diagram" not in reasons:
        modes = {
            "included": build_mode(items, investments=True),
            "excluded": build_mode(items, investments=False),
        }
        if None in modes.values():
            reasons["diagram"] = "No nonzero amounts to draw in at least one view"
    base = files_url(release.fy)
    return {
        "fy": release.fy,
        "begin": begin,
        "end": end,
        "source": {
            "file": release.finance.file,
            "member": release.finance.member,
            "sha256": release.finance.sha256,
            "url": base + release.finance.file,
            "dictionary": base + release.dictionary,
            "record": finance.number,
            "status": release.status,
            **({"statusNote": release.status_note} if release.status_note else {}),
            "memberSha256": release.finance.member_sha256,
            "dictionarySha256": release.dictionary_sha256,
            "collectionYear": f"{release.fy}-{(release.fy + 1) % 100:02}",
            "flags": table_source(release.flags, flag_record, base),
            "directory": table_source(release.directory, release.directory.records[unitid], base),
        },
        "reporter": {
            "status": status,
            "months": months,
            **{name: directory[name].strip() for name in ("INSTNM", "CONTROL", "STABBR", "F1SYSTYP")},
            **{
                name: flags[name].strip()
                for name in ("FORM_F", "PRCH_F", "PRCHTP_F", "IDX_F", "PCF_F", "STAT_F", "FYBEG", "FYEND")
            },
        },
        "items": items,
        **modes,
        **{name: name not in reasons for name in ("position", "bridge", "endowment")},
        "ratios": ratios,
        "reasons": reasons,
    }


def table_source(table: Table, record: Record, base: str) -> dict[str, Any]:
    return {
        "file": table.file, "member": table.member, "sha256": table.sha256,
        "url": base + table.file, "record": record.number, "memberSha256": table.member_sha256,
        **({"dictionary": base + table.dictionary, "dictionarySha256": table.dictionary_sha256} if table.dictionary else {}),
    }


# --- Across years -------------------------------------------------


def endowment_transition(previous: Mapping[str, Any], current: Mapping[str, Any]) -> dict[str, Any]:
    """Compare a close with the next opening. Only an exact match allows growth.

    IPEDS documents no rounding allowance for Part H, so none is assumed.
    """
    close, opening, ending = (
        year["items"][code]["value"]
        for year, code in ((previous, "F2H02"), (current, "F2H01"), (current, "F2H02"))
    )
    result = {
        "from": previous["fy"], "to": current["fy"], "status": "unavailable",
        "previousClose": close, "opening": opening, "gap": None, "growth": None,
    }
    if current["fy"] != previous["fy"] + 1 or not next_month(previous["end"]) == current["begin"] != "":
        return result | {"reason": "Fiscal periods are not consecutive"}
    if previous["reporter"]["status"] != current["reporter"]["status"]:
        return result | {"reason": "Reporting entity changed"}
    if close is None or opening is None:
        return result | {"reason": "A closing or opening value is held"}
    result["gap"] = opening - close
    if result["gap"]:
        return result | {
            "status": "break",
            "reason": "Opening value differs from the previous close; the source gives no cause",
        }
    result["status"] = "continuous"
    if ending is None or close <= 0:
        return result | {"reason": "Growth needs a closing value and a positive start"}
    return result | {"growth": ending / close - 1}


def next_month(month: str) -> str:
    if not month:
        return ""
    year, number = map(int, month.split("-"))
    return f"{year + number // 12}-{number % 12 + 1:02}"


# --- Output -----------------------------------------------------------------


def build_finance(
    releases: Iterable[Release], unitid: str, *, withdrawals: Mapping[int, Mapping[str, str]] | None = None,
) -> dict[str, Any]:
    ordered = sorted(releases, key=lambda release: release.fy)
    years = [build_year(r, unitid, withdrawn=(withdrawals or {}).get(r.fy)) for r in ordered]
    return {
        "unitid": unitid,
        "name": ordered[-1].directory.records[unitid].values["INSTNM"].strip(),
        "definitionVersion": DEFINITION_VERSION,
        "years": years,
        "series": {"endowment": [endowment_transition(a, b) for a, b in zip(years, years[1:])]},
    }


def validate_finance(finance: Mapping[str, Any]) -> None:
    """Last check on the shared contract before anything is written."""

    def require(condition: bool, message: str) -> None:
        if not condition:
            raise SourceError(f"output contract: {message}")

    years = finance["years"]
    require(bool(finance["name"]) and bool(years), "name or years missing")
    require([y["fy"] for y in years] == sorted({y["fy"] for y in years}), "years must ascend once each")
    for year in years:
        require(set(year["items"]) == set(TITLES), "items are incomplete")
        for code, item in year["items"].items():
            require((item["value"] is None) == bool(item.get("reason")), f"{code} needs a value or a reason")
            require(bool(item.get("unsupported")) == (code in UNSUPPORTED.get(year["fy"], ())), f"{code} form support")
        for name in EXHIBITS:
            shown = year["included"] is not None and year["excluded"] is not None if name == "diagram" else year[name]
            require(shown == (name not in year["reasons"]), f"{name} state and reason disagree")
        for mode in (year["included"], year["excluded"]):
            if mode is None:
                continue
            for side in ("left", "right"):
                flows = mode[side]
                require(all(flow["value"] for flow in flows), "zero flow")
                require(sum(abs(flow["value"]) for flow in flows) == mode["width"], f"{side} side is unbalanced")
            require(mode["revenue"] - mode["expenses"] == mode["difference"], "difference")
            require(mode["width"] <= MAX_SAFE_INTEGER, "width is not a safe integer")


def write_json(path: Path, value: Any) -> None:
    """Replace the output in one step so a failure keeps the previous file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as stream:
            json.dump(value, stream, ensure_ascii=False, indent=2, allow_nan=False)
            stream.write("\n")
        os.replace(temporary, path)
    except BaseException:
        os.unlink(temporary)
        raise


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--source-dir", type=Path, required=True, help="Folder of cached NCES ZIPs")
    parser.add_argument("--sha256", type=Path, default=DEFAULT_DIGESTS, help="Pinned digests in sha256sum format")
    parser.add_argument("--unitid", required=True)
    parser.add_argument("--years", type=int, nargs="+", required=True, help="Fiscal years, such as 2022 2023")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        digests = load_digests(args.sha256)
        releases = [load_release(args.source_dir, digests, fy) for fy in sorted(set(args.years))]
        finance = build_finance(releases, args.unitid)
        validate_finance(finance)
        write_json(args.out, finance)
    except (OSError, SourceError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    print(f"wrote {args.out}: {finance['name']} ({args.unitid})")
    for year in finance["years"]:
        held = "; ".join(f"{name} held ({reason})" for name, reason in year["reasons"].items())
        source = year["source"]
        print(f"FY{year['fy']} {source['member']} record {source['record']}, {source['status']}: {held or 'all exhibits shown'}")
    for step in finance["series"]["endowment"]:
        print(f"endowment FY{step['from']} to FY{step['to']}: {step['status']}, gap {step['gap']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
