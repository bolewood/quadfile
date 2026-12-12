"""Read the College Scorecard data dictionary (PRD 050, "Parsing the dictionary").

Stdlib only: an .xlsx is a zip of XML. Reads the README "Released" date and the
``Most_Recent_Inst_Cohort_Map`` sheet (variable, cohort text, merged file), and
turns each cohort text into a period kind and a plain label. Unknown text is an
error, so a new federal phrasing gets a parser and a test before it loads.
"""

from __future__ import annotations

import datetime as dt
import posixpath
import re
import zipfile
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path

_MAIN = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
_DOC_REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
_PKG_REL = "{http://schemas.openxmlformats.org/package/2006/relationships}Relationship"

COHORT_SHEET = "Most_Recent_Inst_Cohort_Map"


class DictionaryError(ValueError):
    pass


class UnknownPhrase(DictionaryError):
    pass


@dataclass(frozen=True)
class CohortEntry:
    text: str
    merged_file: str | None  # '2024_25'


@dataclass(frozen=True)
class Dictionary:
    released: dt.date
    cohort_map: dict[str, CohortEntry]


@dataclass(frozen=True)
class Period:
    kind: str
    label: str
    dollar_year: int | None = None


# ── xlsx ────────────────────────────────────────────────────────────────


def _text(node: ET.Element) -> str:
    return "".join(t.text or "" for t in node.iter(f"{_MAIN}t"))


def _sheet_paths(z: zipfile.ZipFile) -> dict[str, str]:
    rels = {
        r.get("Id"): r.get("Target")
        for r in ET.fromstring(z.read("xl/_rels/workbook.xml.rels")).iter(_PKG_REL)
    }
    out = {}
    for sheet in ET.fromstring(z.read("xl/workbook.xml")).iter(f"{_MAIN}sheet"):
        target = rels[sheet.get(_DOC_REL)]
        out[sheet.get("name")] = (
            target.lstrip("/") if target.startswith("/") else posixpath.join("xl", target)
        )
    return out


def _rows(z: zipfile.ZipFile, path: str, shared: list[str]):
    for row in ET.fromstring(z.read(path)).iter(f"{_MAIN}row"):
        cells: dict[str, str] = {}
        for cell in row.findall(f"{_MAIN}c"):
            column = re.match(r"[A-Z]+", cell.get("r")).group()
            value = cell.find(f"{_MAIN}v")
            if cell.get("t") == "inlineStr":
                cells[column] = _text(cell)
            elif value is None:
                continue
            elif cell.get("t") == "s":
                cells[column] = shared[int(value.text)]
            else:
                cells[column] = value.text or ""
        yield cells


def read_dictionary(path: Path) -> Dictionary:
    with zipfile.ZipFile(path) as z:
        sheets = _sheet_paths(z)
        shared: list[str] = []
        if "xl/sharedStrings.xml" in z.namelist():
            shared = [_text(si) for si in ET.fromstring(z.read("xl/sharedStrings.xml"))]
        for name in ("README", COHORT_SHEET):
            if name not in sheets:
                raise DictionaryError(f"{path}: no sheet named {name}")

        released = None
        for cells in _rows(z, sheets["README"], shared):
            for value in cells.values():
                m = re.match(r"Released ([A-Z][a-z]+ \d{1,2}, \d{4})", value.strip())
                if m and released is None:
                    released = dt.datetime.strptime(m.group(1), "%B %d, %Y").date()
        if released is None:
            raise DictionaryError(f"{path}: README has no 'Released <date>' line")

        cohort_map: dict[str, CohortEntry] = {}
        for cells in _rows(z, sheets[COHORT_SHEET], shared):
            variable = cells.get("A", "").strip()
            if variable:
                merged = cells.get("C", "").strip()
                cohort_map[variable] = CohortEntry(
                    cells.get("B", "").strip(),
                    merged if re.fullmatch(r"\d{4}_\d{2}", merged) else None,
                )
    return Dictionary(released, cohort_map)


# ── cohort map text → period ────────────────────────────────────────────

_YR = r"(\d{4}-\d{2})"
_DCY = r"reported in IPEDS DCY\d{4}-\d{2}"


def _dash(years: str) -> str:
    return years.replace("-", "–")


# (pattern, kind, label builder, dollar-year group). One row per PRD 050 pattern.
_PATTERNS = (
    (rf"AcadYr {_YR}, {_DCY}", "academic_year",
     lambda m: f"{_dash(m[1])} school year", None),
    (r"OPE FY(\d{4})", "as_of", lambda m: f"fiscal year {m[1]}", None),
    (rf"Fall (\d{{4}}), {_DCY}", "fall_snapshot", lambda m: f"fall {m[1]}", None),
    (rf"Fall (\d{{4}}) or AcadYr {_YR} cohort \(differs by institutional calendar\), {_DCY}",
     "fall_cohort",
     lambda m: f"students who started in fall {m[1]} or the {_dash(m[2])} year", None),
    (rf"Fall (\d{{4}}) bachelor's-seeking cohort, {_DCY}", "fall_cohort",
     lambda m: f"students who started in fall {m[1]}", None),
    (r"NSLDS FY(\d{4}), FY(\d{4}) pooled cohorts", "aid_cohort",
     lambda m: f"borrowers who left school in federal fiscal years {m[1]} and {m[2]}", None),
    (rf"NSLDS AY{_YR}, AY{_YR} pooled cohorts", "aid_cohort",
     lambda m: f"federal-aid students in {_dash(m[1])} and {_dash(m[2])}", None),
    (rf"Treasury AY{_YR}, AY{_YR} pooled cohort measured in CY(\d{{4}}), CY(\d{{4}}), "
     r"inflation adjusted to (\d{4}) dollars", "entry_cohort_measured",
     lambda m: (f"students who started in {_dash(m[1])} or {_dash(m[2])}, "
                f"earnings in {m[3]} and {m[4]} ({m[5]} dollars)"), 5),
    (r"FSA FY(\d{4}) cohort measured in FY(\d{4})", "measured_cohort",
     lambda m: f"borrowers entering repayment in fiscal {m[1]}, measured in fiscal {m[2]}", None),
    (r"NSLDS pooled FY(\d{4}), FY(\d{4}) cohorts measured in FY(\d{4}), FY(\d{4})",
     "measured_cohort",
     lambda m: (f"borrowers entering repayment in fiscal {m[1]} and {m[2]}, "
                f"measured in {m[3]} and {m[4]}"), None),
    (rf"FY(\d{{4}}), {_DCY}", "fiscal_year", lambda m: f"fiscal year {m[1]}", None),
    (rf"FY(\d{{4}}) \(numerator\) and AY{_YR} \(denominator\), {_DCY}", "mixed",
     lambda m: f"fiscal {m[1]} spending per {_dash(m[2])} student", None),
    (rf"AcadYr {_YR} salaries of Fall \d{{4}} faculty, {_DCY}", "academic_year",
     lambda m: f"{_dash(m[1])} salaries", None),
)


def parse_period(text: str, expected_kind: str) -> Period:
    """Parse one cohort map string for a variable whose reviewed config expects
    ``expected_kind``. Identity fields are dated like metrics ("AcadYr
    2025-26"), so ``as_of`` accepts an academic year and shows no label."""
    for pattern, kind, label, dollar_group in _PATTERNS:
        match = re.fullmatch(pattern, text)
        if not match:
            continue
        if expected_kind == "as_of" and kind in ("as_of", "academic_year"):
            return Period("as_of", "")
        if kind != expected_kind:
            raise DictionaryError(
                f"text {text!r} parses as {kind}, but the column config expects {expected_kind}"
            )
        return Period(kind, label(match), int(match[dollar_group]) if dollar_group else None)
    raise UnknownPhrase(f"no parser for cohort map text {text!r}")
