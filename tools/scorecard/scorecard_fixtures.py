"""Shared helpers for the loader tests: the committed June 2026 cuts, and a
writer for small dictionaries shaped like the federal one (shared strings, the
same two sheets)."""

from __future__ import annotations

import csv
import datetime as dt
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

FIXTURES = Path(__file__).resolve().parent / "fixtures"
CSV_NAME = "Most-Recent-Cohorts-Institution_06102026.csv"


def cohort_map() -> dict[str, tuple[str, str]]:
    with open(FIXTURES / "cohort_map.csv", newline="") as handle:
        return {r["variable"]: (r["text"], r["merged_file"]) for r in csv.DictReader(handle)}


def june_rows() -> list[dict[str, str]]:
    with open(FIXTURES / CSV_NAME, newline="") as handle:
        return list(csv.DictReader(handle))


def write_csv(path: Path, rows: list[dict[str, str]]) -> Path:
    with open(path, "w", newline="") as handle:
        writer = csv.DictWriter(handle, list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    return path


def write_dictionary(path: Path, cohorts: dict[str, tuple[str, str]],
                     released: dt.date = dt.date(2026, 6, 10)) -> Path:
    strings: list[str] = []

    def sheet(rows: list[list[str]]) -> str:
        out = []
        for number, row in enumerate(rows, 1):
            cells = []
            for letter, value in zip("ABC", row):
                strings.append(value)
                cells.append(f'<c r="{letter}{number}" t="s"><v>{len(strings) - 1}</v></c>')
            out.append(f'<row r="{number}">{"".join(cells)}</row>')
        return f'<worksheet xmlns="{main}"><sheetData>{"".join(out)}</sheetData></worksheet>'

    main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    readme = sheet([[f"Released {released:%B} {released.day}, {released.year}"]])
    cmap = sheet([["Variable Name", "Cohort", "Merged file"],
                  *[[v, text, merged] for v, (text, merged) in cohorts.items()]])
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("xl/workbook.xml",
                   f'<workbook xmlns="{main}" xmlns:r="{rel}"><sheets>'
                   '<sheet name="README" sheetId="1" r:id="rId1"/>'
                   '<sheet name="Most_Recent_Inst_Cohort_Map" sheetId="5" r:id="rId6"/>'
                   "</sheets></workbook>")
        z.writestr("xl/_rels/workbook.xml.rels",
                   '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>'
                   '<Relationship Id="rId6" Target="worksheets/sheet6.xml"/></Relationships>')
        z.writestr("xl/worksheets/sheet1.xml", readme)
        z.writestr("xl/worksheets/sheet6.xml", cmap)
        z.writestr("xl/sharedStrings.xml", f'<sst xmlns="{main}">' + "".join(
            f"<si><t>{escape(s)}</t></si>" for s in strings) + "</sst>")
    return path
