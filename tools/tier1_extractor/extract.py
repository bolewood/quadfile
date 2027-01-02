"""
Tier 1 CDS extractor: read filled CDS Excel workbooks.

The CDS Initiative publishes an Excel template with section tabs (CDS-A
through CDS-J) and a hidden lookup layer. Each field has a known cell
position derived from the template's column-AA/AC formulas. Schools that
publish their CDS as a filled copy of this template have values at those
same cell positions — so we can extract deterministically without OCR or
layout parsing.

The extraction strategy:
  1. Parse the CDS template to build a question_number → (sheet, cell) map
     from the column-AA (question number) and column-AC (answer formula)
     on each section tab.
  2. Open the filled XLSX and read the value at each mapped cell position.
  3. Emit canonical JSON keyed by question_number, same shape as Tier 2.

This is the highest-fidelity extraction tier for XLSX sources. Schools
that use the standard template layout get near-100% coverage with zero
ambiguity. Schools with custom layouts will get partial or zero coverage
and should fall through to Tier 4 (Docling) via PDF conversion.

Usage:
    python tools/tier1_extractor/extract.py \\
        path/to/filled.xlsx \\
        schemas/cds_schema_2025_26.json

    # Or with a non-default template:
    python tools/tier1_extractor/extract.py \\
        path/to/filled.xlsx \\
        schemas/cds_schema_2025_26.json \\
        --template schemas/templates/cds_2025-26_template.xlsx

Env: none required (pure local file processing).
"""

from __future__ import annotations

import argparse
import bisect
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

import openpyxl
from openpyxl.utils import get_column_letter
from openpyxl.utils.cell import coordinate_to_tuple


PRODUCER_NAME = "tier1_xlsx"
PRODUCER_VERSION = "0.2.6"
MIN_TEMPLATE_FIELDS_BEFORE_FALLBACK = 25
# Row drift (#651): how far from a field's template row a shifted workbook
# may have moved it, and the column holding each row's printed label.
ROW_DRIFT_WINDOW = 25
LABEL_COLUMN = 2  # column B


class TemplateCellMap(dict):
    """{question_number: (sheet, cell)} plus the template's column-B labels.

    ``row_labels[sheet][row]`` is the normalized label the template prints on
    each row of a section tab. Extraction uses it to notice a workbook whose
    rows were inserted or deleted (Cornell 2025-26 CDS-C sits one row below
    the template from C13 on; NYU 2025-26 three rows above it) and read each
    field from the row that carries its label. A plain dict, or a map built
    from a template without labels, reads the mapped cells as before.
    """

    def __init__(self, *args, row_labels: dict[str, dict[int, str]] | None = None, **kwargs):
        super().__init__(*args, **kwargs)
        self.row_labels: dict[str, dict[int, str]] = row_labels or {}

    def copy(self) -> "TemplateCellMap":
        return TemplateCellMap(self, row_labels=self.row_labels)

# Default template path relative to the repo root.
_REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_TEMPLATE = _REPO_ROOT / "schemas" / "templates" / "cds_2025-26_template.xlsx"


def normalize_question_number(raw: str) -> str:
    m = re.match(r"^([A-Z])\.?(.+)$", str(raw).strip())
    if not m:
        return str(raw).strip()
    section, rest = m.groups()
    if rest.isdigit():
        rest = rest.zfill(3)
    return f"{section}.{rest}"


def build_cell_map(template_path: Path) -> TemplateCellMap:
    """Parse the CDS template to build {question_number: (sheet_name, cell_ref)}.

    The template has hidden columns on each CDS-* section tab:
      - Column AA (27): question_number (e.g., "A.001", "B.101")
      - Column AC (29): formula referencing the answer cell (e.g., =IF($D$4<>"",$D$4,""))

    We parse the formula to extract the cell reference, giving us a
    deterministic map from question_number to the cell position where
    schools enter their data.
    """
    wb = openpyxl.load_workbook(str(template_path), data_only=False, read_only=True)
    cell_map: dict[str, tuple[str, str]] = {}
    row_labels: dict[str, dict[int, str]] = {}

    for sheet_name in wb.sheetnames:
        if not sheet_name.startswith("CDS-"):
            continue
        ws = wb[sheet_name]
        row_labels[sheet_name] = read_row_labels(ws)
        for row in ws.iter_rows(min_row=2, min_col=27, max_col=29):
            qnum_cell = row[0]  # Column AA
            # Column AB is skipped (index 1)
            formula_cell = row[2]  # Column AC

            qnum = qnum_cell.value
            formula = formula_cell.value
            if not qnum or not formula:
                continue

            # Extract cell reference from IF formula.
            # Patterns: =IF($D$4<>"", $D$4, "")  or  =IF(D4<>"", D4, "")
            # We grab the first column-letter + row-number pair.
            m = re.search(r"[\$]?([A-Z]+)[\$]?(\d+)", str(formula))
            if m:
                cell_ref = f"{m.group(1)}{m.group(2)}"
                cell_map[str(qnum)] = (sheet_name, cell_ref)

    if not cell_map:
        # The reduced layout reads answers beside each row's own question
        # number, so it has no row drift to correct.
        cell_map = build_reduced_layout_cell_map(wb)
        row_labels = {}

    wb.close()
    return TemplateCellMap(cell_map, row_labels=row_labels)


def normalize_row_label(value) -> str:
    """Comparable form of a printed row label ("" for none)."""
    if value is None:
        return ""
    text = str(value)
    text = text.replace("\u2019", "'").replace("\u2018", "'").replace("\u201c", '"').replace("\u201d", '"')
    text = re.sub(r"\s+", " ", text).strip().lower()
    return text.rstrip(" :")


def read_row_labels(ws) -> dict[int, str]:
    """{row: normalized column-B label} for every labelled row of a sheet."""
    labels: dict[int, str] = {}
    for row_idx, row in enumerate(
        ws.iter_rows(min_col=LABEL_COLUMN, max_col=LABEL_COLUMN, values_only=True), start=1
    ):
        label = normalize_row_label(row[0] if row else None)
        if label:
            labels[row_idx] = label
    return labels


def sheet_row_offsets(
    template_labels: dict[int, str],
    filled_labels: dict[int, str],
) -> dict[int, int]:
    """{template row: rows the workbook moved it} for rows that moved.

    Anchors are labels printed exactly once on the template sheet and once
    on the workbook sheet, within ROW_DRIFT_WINDOW rows of each other. A
    template row moves only when the anchors nearest above and below it
    agree on one non-zero offset and, where the template prints a label on
    that row, the workbook prints the same label at the moved row. Repeated
    labels ("Yes or No", "Month", "Total") never anchor, and an aligned
    workbook yields no entries, so its reads are unchanged.
    """
    def unique(labels: dict[int, str]) -> dict[str, int]:
        seen: dict[str, list[int]] = {}
        for row, label in labels.items():
            seen.setdefault(label, []).append(row)
        return {label: rows[0] for label, rows in seen.items() if len(rows) == 1}

    template_unique = unique(template_labels)
    filled_unique = unique(filled_labels)
    anchors = sorted(
        (template_row, filled_unique[label] - template_row)
        for label, template_row in template_unique.items()
        if label in filled_unique and abs(filled_unique[label] - template_row) <= ROW_DRIFT_WINDOW
    )
    if not anchors or all(offset == 0 for _, offset in anchors):
        return {}

    offsets: dict[int, int] = {}
    anchor_rows = [row for row, _ in anchors]
    last = anchor_rows[-1]

    for row in range(1, max(max(template_labels, default=0), last) + ROW_DRIFT_WINDOW + 1):
        pos = bisect.bisect_left(anchor_rows, row)
        if pos < len(anchors) and anchor_rows[pos] == row:
            offset = anchors[pos][1]
        else:
            above = anchors[pos - 1] if pos > 0 else None
            below = anchors[pos] if pos < len(anchors) else None
            if above is None or below is None or above[1] != below[1]:
                continue
            offset = above[1]
        if offset == 0:
            continue
        expected = template_labels.get(row)
        if expected and filled_labels.get(row) == expected:
            continue  # the workbook prints this row where the template does
        if expected and filled_labels.get(row + offset) != expected:
            continue
        offsets[row] = offset
    return offsets


def build_reduced_layout_cell_map(wb) -> dict[str, tuple[str, str]]:
    """Build a cell map for reduced templates whose section tabs have
    Question Number / Question / Answer columns directly in A/B/C.

    The 2024-25 template has no hidden AA/AC lookup layer. Filled copies
    still put answers in column C next to each canonical question number,
    so column A + C is the deterministic map.
    """
    cell_map: dict[str, tuple[str, str]] = {}
    for sheet_name in wb.sheetnames:
        if not sheet_name.startswith("CDS-"):
            continue
        ws = wb[sheet_name]
        header = [ws.cell(row=1, column=i).value for i in range(1, 4)]
        if header[:3] != ["Question Number", "Question", "Answer"]:
            continue
        for row_idx in range(2, ws.max_row + 1):
            qnum = ws.cell(row=row_idx, column=1).value
            if not qnum:
                continue
            normalized = normalize_question_number(str(qnum))
            cell_map[normalized] = (sheet_name, f"C{row_idx}")
    return cell_map


def load_schema(schema_path: Path) -> dict:
    with schema_path.open() as f:
        return json.load(f)


def extract(xlsx_path: Path, schema: dict, cell_map: dict[str, tuple[str, str]]) -> dict:
    """Extract values from a filled CDS XLSX using the template cell map."""
    wb = openpyxl.load_workbook(str(xlsx_path), data_only=True, read_only=True)
    qnum_to_field = {f["question_number"]: f for f in schema["fields"]}
    values, missing_sheets, empty_count = extract_values_from_cell_map(
        wb,
        cell_map,
        qnum_to_field,
        row_labels=getattr(cell_map, "row_labels", None),
    )
    extraction_layout = "template_cell_map"
    drifted_fields = getattr(values, "drifted_fields", 0)

    # Some schools publish populated workbooks where the hidden lookup layer
    # itself is filled as a tabular export: Question Number / Question /
    # Answer columns, often in AA/AB/AC. The standard template cell map points
    # to the visible input cells and can produce zero coverage there. If that
    # happens, fall back to the workbook's own answer columns.
    if len(values) < MIN_TEMPLATE_FIELDS_BEFORE_FALLBACK:
        embedded_map = build_embedded_answer_cell_map(wb)
        if embedded_map:
            fallback_values, fallback_missing, fallback_empty = extract_values_from_cell_map(
                wb,
                embedded_map,
                qnum_to_field,
            )
            if len(fallback_values) > len(values):
                values = fallback_values
                missing_sheets = fallback_missing
                empty_count = fallback_empty
                extraction_layout = "embedded_answer_columns"

    academic_profile_recovered = recover_c9_academic_profile_values(
        wb,
        qnum_to_field,
        values,
    )
    academic_profile_recovered += recover_act_subtest_percentiles(
        wb,
        qnum_to_field,
        values,
    )
    application_fields_recovered = recover_c1_application_values(
        wb,
        qnum_to_field,
        values,
    )

    wb.close()

    # All undergrad/grad gender totals are often blank in filled workbooks
    # even when FT/PT are present. Derive missing All cells (CDS: All=FT+PT).
    sys.path.insert(0, str(_REPO_ROOT / "tools" / "extraction_worker"))
    from b1_derive_totals import apply_b1_derived_all_totals  # noqa: WPS433

    b1_all_totals_derived = apply_b1_derived_all_totals(
        values, schema_fields=schema.get("fields") or []
    )

    return {
        "producer": PRODUCER_NAME,
        "producer_version": PRODUCER_VERSION,
        "schema_version": schema.get("schema_version"),
        "source_xlsx": xlsx_path.name,
        "extracted_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "stats": {
            "cell_map_fields_total": len(cell_map),
            "schema_fields_populated": len(values),
            "empty_cells": empty_count,
            "missing_sheets": sorted(missing_sheets),
            "extraction_layout": extraction_layout,
            "row_drift_fields_moved": drifted_fields if extraction_layout == "template_cell_map" else 0,
            "academic_profile_fields_recovered": academic_profile_recovered,
            "application_fields_recovered": application_fields_recovered,
            "b1_all_totals_derived": b1_all_totals_derived,
        },
        "values": values,
    }


class _Values(dict):
    """Extracted values, the cell each was read from, and how many rows had drifted."""

    drifted_fields = 0

    def __init__(self):
        super().__init__()
        self.cells: dict[str, tuple[str, str]] = {}


def extract_values_from_cell_map(
    wb,
    cell_map: dict[str, tuple[str, str]],
    qnum_to_field: dict[str, dict],
    row_labels: dict[str, dict[int, str]] | None = None,
) -> tuple[dict, set[str], int]:
    available_sheets = set(wb.sheetnames)
    sheet_aliases = build_sheet_aliases(available_sheets)
    values = _Values()
    missing_sheets = set()
    empty_count = 0
    offsets_by_sheet: dict[str, dict[int, int]] = {}

    for qnum, (sheet_name, cell_ref) in cell_map.items():
        resolved_sheet_name = sheet_name if sheet_name in available_sheets else sheet_aliases.get(sheet_name)
        if not resolved_sheet_name:
            missing_sheets.add(sheet_name)
            continue

        ws = wb[resolved_sheet_name]
        template_labels = (row_labels or {}).get(sheet_name)
        if template_labels:
            if resolved_sheet_name not in offsets_by_sheet:
                offsets_by_sheet[resolved_sheet_name] = sheet_row_offsets(
                    template_labels, read_row_labels(ws)
                )
            cell_match = re.fullmatch(r"([A-Z]+)(\d+)", cell_ref)
            offset = offsets_by_sheet[resolved_sheet_name].get(int(cell_match.group(2))) if cell_match else None
            if offset:
                cell_ref = f"{cell_match.group(1)}{int(cell_match.group(2)) + offset}"
                values.drifted_fields += 1
        try:
            val = ws[cell_ref].value
        except Exception:
            continue

        if val is None:
            empty_count += 1
            continue

        s = str(val).strip()
        if not s:
            empty_count += 1
            continue

        field = qnum_to_field.get(qnum, {})
        values.cells[qnum] = (resolved_sheet_name, cell_ref)
        values[qnum] = {
            "value": s,
            "word_tag": field.get("word_tag"),
            "question": field.get("question"),
            "section": field.get("section"),
            "subsection": field.get("subsection"),
            "value_type": field.get("value_type"),
        }

    return values, missing_sheets, empty_count


def build_sheet_aliases(available_sheets: set[str]) -> dict[str, str]:
    """Map official template tab names to common school-published variants."""
    aliases: dict[str, str] = {}
    for section in "ABCDEFGHIJ":
        official = f"CDS-{section}"
        if official not in available_sheets and section in available_sheets:
            aliases[official] = section
    descriptive_aliases = {
        "CDS-A": ("Information",),
        "CDS-B": ("Enrollment",),
        "CDS-C": ("Admission", "Admissions"),
        "CDS-D": ("Transfer",),
        "CDS-E": ("Academic",),
        "CDS-F": ("Student Life",),
        "CDS-G": ("Expenses",),
        "CDS-H": ("Financial Aid",),
        "CDS-I": ("Faculty",),
        "CDS-J": ("Degrees",),
    }
    for official, candidates in descriptive_aliases.items():
        if official in available_sheets or official in aliases:
            continue
        for candidate in candidates:
            if candidate in available_sheets:
                aliases[official] = candidate
                break
    return aliases


def recover_c9_academic_profile_values(
    wb,
    qnum_to_field: dict[str, dict],
    values: dict,
) -> int:
    """Recover C9 SAT/ACT profile fields from visible row labels.

    Some school-published XLSX files preserve the CDS-C visible tables but shift
    row positions relative to the official template. For academic profile rows,
    the visible row labels and column order are stable enough to use as the
    deterministic source of truth, and this avoids publishing application-date
    cells as SAT Math percentiles when a workbook removed earlier template rows.

    "Percent submitting SAT scores" names only the share, and older forms print
    "Number submitting SAT scores" further along the same row. That label is
    therefore read only under adjacent Percent and Number column headings
    (Purdue 2024-25).
    """
    available_sheets = set(wb.sheetnames)
    sheet_name = "CDS-C" if "CDS-C" in available_sheets else build_sheet_aliases(available_sheets).get("CDS-C")
    if not sheet_name:
        return 0
    ws = wb[sheet_name]
    recovered: dict[str, object] = {}

    submit_rows = {
        "submitting sat scores": ("C.901", "C.903"),
        "submitting act scores": ("C.902", "C.904"),
    }
    # Labels that need the Percent | Number headings above them.
    headed_submit_rows = {
        "percent submitting sat scores": ("C.901", "C.903"),
        "percent submitting act scores": ("C.902", "C.904"),
    }
    score_rows = {
        "sat composite": ("C.905", "C.906", "C.907"),
        "sat evidence based reading and writing": ("C.908", "C.909", "C.910"),
        "sat math": ("C.911", "C.912", "C.913"),
        "act composite": ("C.914", "C.915", "C.916"),
    }

    in_c9 = False
    percent_col = None  # zero-based column of the open Percent | Number heading
    for row in ws.iter_rows(max_col=12):
        row_values = [cell.value for cell in row]
        row_text = " ".join(_norm_label(v) for v in row_values if v is not None)
        if _is_c9_header(row_text):
            in_c9 = True
            continue
        if in_c9 and ("c10" in row_text or "class rank" in row_text):
            break
        if not in_c9:
            continue

        label_col = None
        label = ""
        for col_idx, value in enumerate(row_values, start=1):
            normalized = _norm_label(value)
            if not normalized:
                continue
            if normalized in submit_rows or normalized in headed_submit_rows or normalized in score_rows:
                label_col = col_idx
                label = normalized
            break
        if row_text and label not in headed_submit_rows:
            # A heading covers only the submitter rows directly below it.
            percent_col = _percent_number_heading(row_values)
        if not label_col:
            continue

        if label in submit_rows:
            percent_q, count_q = submit_rows[label]
            percent_value = _row_value(row_values, label_col)
            count_value = _row_value(row_values, label_col + 1)
            recovered[percent_q] = percent_value if _is_c9_value(percent_value) else None
            recovered[count_q] = count_value if _is_c9_value(count_value) else None
        elif label in headed_submit_rows:
            percent_q, count_q = headed_submit_rows[label]
            if percent_col != label_col or percent_q in recovered:
                continue
            percent_value = _row_value(row_values, percent_col)
            count_value = _row_value(row_values, percent_col + 1)
            recovered[percent_q] = percent_value if _is_share_like(percent_value) else None
            recovered[count_q] = count_value if _is_number_like(count_value) else None
        elif label in score_rows:
            for offset, qnum in enumerate(score_rows[label], start=1):
                raw_value = _row_value(row_values, label_col - 1 + offset)
                recovered[qnum] = raw_value if _is_c9_value(raw_value) else None

    count = 0
    for qnum, raw_value in recovered.items():
        if qnum not in qnum_to_field:
            continue
        if raw_value is None:
            if qnum in values:
                del values[qnum]
                count += 1
            continue
        value = str(raw_value).strip()
        if not value:
            continue
        if values.get(qnum, {}).get("value") == value:
            continue
        values[qnum] = _field_record(qnum, value, qnum_to_field)
        count += 1
    return count


# ACT subtest percentiles: (subtest, percentile) -> question number.
ACT_SUBTEST_QNUMS = {
    (subtest, percentile): f"C.{917 + 3 * row + column}"
    for row, subtest in enumerate(("math", "english", "writing", "science", "reading"))
    for column, percentile in enumerate(("25", "50", "75"))
}
_ACT_SUBTEST_QUESTION = re.compile(r"act (math|english|writing|science|reading) (25|50|75)th percentile(?: score)?")
_PERCENTILE_HEADING = re.compile(r"(25|50|75)th percentile(?: [a-z ]+)?")
# The only rows that may stand between percentile headings and an ACT subtest.
_ASSESSMENT_ROW = re.compile(
    r"act (?:composite|(?P<subtest>math|english|writing|science|reading))"
    r"|sat (?:composite|math|writing|essay(?: subscore)?|critical reading|reading|evidence based reading and writing)"
)
_NOT_A_PERCENTILE_ROW = {"total", "below", "range", "ranges", "distribution", "percent", "number"}


def recover_act_subtest_percentiles(
    wb,
    qnum_to_field: dict[str, dict],
    values: dict,
) -> int:
    """Read C.917-C.931 by the printed ACT subtest and percentile.

    The 2024-25 template maps these fields onto cells that hold dates, fees and
    yes/no answers in a print-layout workbook, and onto other C9 rows in a flat
    export whose rows moved. Two printed sources are read instead:

    - a C9 table: "ACT Math" rows directly under percentile headings;
    - a flat export: "ACT Math: 25th Percentile" under "Question", with its
      answer under "Answer".

    Every source on the tab is collected, and they are used only if they all
    say the same. Tables are never combined, and no source is preferred.

    A source settles a field when it prints the field's cell, or prints the
    subtest's row with no column for that percentile. Any other field keeps its
    mapped value only if the row it was read from could be that subtest's row
    (``_mapped_act_row_fits``) and its column is not headed by another percentile.
    """
    available_sheets = set(wb.sheetnames)
    sheet_name = "CDS-C" if "CDS-C" in available_sheets else build_sheet_aliases(available_sheets).get("CDS-C")
    if not sheet_name:
        return 0

    mapped_cells: dict[str, tuple[int, int]] = {}  # question number -> (row, zero-based column)
    for qnum in ACT_SUBTEST_QNUMS.values():
        mapped_sheet, ref = getattr(values, "cells", {}).get(qnum, (None, ""))
        if qnum in values and mapped_sheet == sheet_name:
            row_idx, column = coordinate_to_tuple(ref)
            mapped_cells[qnum] = (row_idx, column - 1)
    mapped_rows = {row_idx: [] for row_idx, _ in mapped_cells.values()}
    max_col = max([12, *(column + 1 for _, column in mapped_cells.values())])

    # Each source is {question number: every answer printed for it}; None marks
    # a percentile the table has no column for.
    sources: list[dict[str, list]] = []
    table: dict[str, list] = {}
    flat: dict[str, list] = {}
    in_c9 = False
    headings: dict[str, int] = {}  # percentile -> zero-based column
    headings_complete = False
    flat_columns: tuple[int, int] | None = None  # (question, answer)
    misfiled: set[str] = set()  # mapped from a column headed by another percentile
    for row_idx, row in enumerate(wb[sheet_name].iter_rows(max_col=max_col, values_only=True), start=1):
        if row_idx in mapped_rows:
            mapped_rows[row_idx] = list(row)
        row_values = list(row[:12])
        labels = [_norm_label(value) for value in row_values]
        if "question" in labels and "answer" in labels:
            flat_columns = (labels.index("question"), labels.index("answer"))
            continue
        question = _ACT_SUBTEST_QUESTION.fullmatch(_row_value(labels, flat_columns[0]) or "") if flat_columns else None
        if question:
            flat.setdefault(ACT_SUBTEST_QNUMS[question.groups()], []).append(_row_value(row_values, flat_columns[1]))
            continue

        row_text = " ".join(label for label in labels if label)
        if not row_text:
            continue
        if _is_c9_header(row_text):
            in_c9, headings = True, {}
            continue
        if "c10" in row_text or "class rank" in row_text:
            in_c9, headings = False, {}  # keep looking: the tab may print C9 again
            continue
        if not in_c9:
            continue
        if "percentile" in row_text:
            headings = _percentile_heading_columns(labels)
            # With other text beside the headings, a missing one may only be unreadable.
            headings_complete = not any(labels[column] for column in range(min(headings.values(), default=0), len(labels))
                                        if column not in headings.values())
            table = {}
            continue
        # Some forms print the question tag ("C9") before the row label.
        label_col = next((column for column, text in enumerate(labels) if text and text != "c9"), None)
        assessment = _ASSESSMENT_ROW.fullmatch(labels[label_col]) if label_col is not None else None
        if not assessment:
            headings = {}  # anything else ends the table these headings cover
            continue
        subtest = assessment.group("subtest")
        if not subtest or not headings or label_col >= min(headings.values()):
            continue
        if not table:
            sources.append(table)
        outside = any(labels[column] for column in range(label_col + 1, len(labels)) if column not in headings.values())
        for percentile in ("25", "50", "75"):
            qnum = ACT_SUBTEST_QNUMS[subtest, percentile]
            if percentile in headings:
                table.setdefault(qnum, []).append(_row_value(row_values, headings[percentile]))
            elif headings_complete and not outside:
                table.setdefault(qnum, []).append(None)
            mapped_row, mapped_column = mapped_cells.get(qnum, (None, None))
            if mapped_row == row_idx and mapped_column in headings.values() and mapped_column != headings.get(percentile):
                misfiled.add(qnum)
    if flat:
        sources.append(flat)

    agreed = sources[0] if sources and all(source == sources[0] for source in sources) else {}
    count = 0
    for (subtest, percentile), qnum in ACT_SUBTEST_QNUMS.items():
        if qnum not in qnum_to_field:
            continue
        current = values.get(qnum, {}).get("value")
        answers = {"" if answer is None else str(answer).strip() for answer in agreed.get(qnum, [])}
        if len(answers) == 1:
            answer = answers.pop()
            if current == (answer or None):
                continue
            if _is_act_score(answer):
                values[qnum] = _field_record(qnum, answer, qnum_to_field)
                count += 1
                continue
        elif current is None or qnum not in mapped_cells:
            continue
        elif qnum not in misfiled:
            row_idx, column = mapped_cells[qnum]
            if _mapped_act_row_fits(mapped_rows[row_idx][:column], subtest, percentile, qnum, current):
                continue
        if current is not None:
            del values[qnum]
            count += 1
    return count


def _mapped_act_row_fits(cells_before: list, subtest: str, percentile: str, qnum: str, value: str) -> bool:
    """Whether a mapped value's own row could be this subtest's row.

    True when the row carries the question number or names the subtest. A row
    that is unlabelled, or says ACT without naming a test, is unclear: its value
    stays only if it could be a score. Any other label means the template's cell
    holds something else here.
    """
    texts = [_norm_label(cell) for cell in cells_before if isinstance(cell, str) and not _is_number_like(cell)]
    texts = [text for text in texts if text]
    if any(normalize_question_number(str(cell)) == qnum for cell in cells_before if cell is not None):
        return True
    unclear = not texts
    for text in texts:
        words = set(text.split())
        if "act" not in words or "sat" in words or words & _NOT_A_PERCENTILE_ROW:
            continue
        if any(re.search(r"\d", word) and word != f"{percentile}th" for word in words):
            continue
        if "median" in words and percentile != "50":
            continue
        named = words & {"composite", "math", "english", "writing", "science", "reading"}
        if subtest in named:
            return True
        unclear = unclear or not named
    return unclear and _is_act_score(value)


def _is_act_score(text: str) -> bool:
    """A plain number from 1 to 36, whole or fractional."""
    return bool(re.fullmatch(r"\d+(?:\.\d+)?", text)) and 1 <= float(text) <= 36


def _percentile_heading_columns(labels: list[str]) -> dict[str, int]:
    """{percentile: zero-based column}, or {} unless every percentile heading is clear."""
    columns: dict[str, int] = {}
    for column, label in enumerate(labels):
        if "percentile" not in label:
            continue
        heading = _PERCENTILE_HEADING.fullmatch(label)
        if not heading or heading.group(1) in columns:
            return {}
        columns[heading.group(1)] = column
    return columns if {"25", "75"} <= columns.keys() else {}


_C1_BY_SEX_TOTAL_QNS = frozenset({"C.1T01", "C.1T02", "C.1T03"})


def recover_c1_application_values(
    wb,
    qnum_to_field: dict[str, dict],
    values: dict,
) -> int:
    """Recover shifted C1 admissions rows from visible workbook labels.

    Several schools publish the standard 2024-25 workbook with C1 answers in
    the visible table's Total / residency columns instead of the template's
    mapped answer cells. The 2025-26 template keeps those residency columns
    but puts Total last (In-State, Out-of-State, International, Unknown,
    Total). Compacting non-empty numbers left-to-right and zipping them onto
    All-first slots therefore treats in-state as the college total — Issue
    #159, Wabash 911 vs 2,496. Map by header when the residency block is
    present, and never publish a total smaller than a gender component.
    """
    available_sheets = set(wb.sheetnames)
    sheet_name = "CDS-C" if "CDS-C" in available_sheets else build_sheet_aliases(available_sheets).get("CDS-C")
    if not sheet_name:
        return 0
    ws = wb[sheet_name]
    recovered: dict[str, object] = {}
    residency_columns: dict[int, str] | None = None

    def lookup(gender: str, residency: str, action: str, unit_load: str = "All") -> str | None:
        target_gender_aliases = {
            "Males": {"men", "male", "males"},
            "Females": {"women", "female", "females"},
            "Another Gender": {"another gender"},
            "Unknown": {"unknown", "students of unknown sex", "unknown gender"},
            "All": {"all"},
        }[gender]
        for qnum, field in qnum_to_field.items():
            if not str(qnum).startswith("C.1"):
                continue
            # 2026-27 adds a Total row to the table by sex (C.1T01-C.1T03) with
            # the same dimensions as the residency table's Total (C.116-C.118)
            # and an earlier place in the schema. Left in, the residency Total
            # would land on it and C.116 would be refilled with a sum of the
            # rows by sex. The row's own cell is read through the cell map.
            if qnum in _C1_BY_SEX_TOTAL_QNS:
                continue
            field_gender = _norm_label(field.get("gender"))
            if field_gender not in target_gender_aliases:
                continue
            if str(field.get("residency") or "All") != residency:
                continue
            question = _norm_label(field.get("question"))
            if action == "admitted":
                if "admitted" not in question:
                    continue
            elif action == "applied":
                if "applied" not in question:
                    continue
            elif action == "enrolled":
                if "enrolled" not in question:
                    continue
                if unit_load == "FT" and "full time" not in question and field.get("unit_load") != "FT":
                    continue
                if unit_load == "PT" and "part time" not in question and field.get("unit_load") != "PT":
                    continue
                if unit_load == "All" and ("full time" in question or "part time" in question):
                    continue
            return qnum
        return None

    def first_number_after_label(row_values: list, label_col: int) -> object | None:
        for value in row_values[label_col:]:
            if _is_number_like(value):
                return value
        return None

    def gender_sum_for_action(action: str) -> float | None:
        total = 0.0
        found = False
        for gender in ("Males", "Females", "Another Gender", "Unknown"):
            qnum = lookup(gender, "All", action)
            raw = recovered.get(qnum) if qnum else None
            if raw is None and qnum:
                raw = values.get(qnum, {}).get("value")
            parsed = _parse_number_like(raw)
            if parsed is None:
                continue
            total += parsed
            found = True
        return total if found else None

    def assign_residency(action: str, residency: str, raw_value) -> None:
        qnum = lookup("All", residency, action)
        if qnum and _is_number_like(raw_value):
            recovered[qnum] = raw_value

    for row in ws.iter_rows(max_col=12):
        row_values = [cell.value for cell in row]
        header_columns = _c1_residency_header_columns(row_values)
        if header_columns:
            residency_columns = header_columns
            continue

        label_col = None
        label = ""
        for idx, value in enumerate(row_values):
            normalized = _norm_label(value)
            if "first time first year" in normalized and (
                "applied" in normalized
                or "admitted" in normalized
                or "enrolled" in normalized
            ):
                label_col = idx
                label = normalized
                break
        if label_col is None:
            continue

        action = None
        if "admitted" in label:
            action = "admitted"
        elif "applied" in label:
            action = "applied"
        elif "enrolled" in label:
            action = "enrolled"
        if not action:
            continue

        gender = None
        if " men " in f" {label} " or " males " in f" {label} ":
            gender = "Males"
        elif " women " in f" {label} " or " females " in f" {label} ":
            gender = "Females"
        elif "another gender" in label:
            gender = "Another Gender"
        elif "unknown gender" in label or "unknown sex" in label:
            gender = "Unknown"

        unit_load = "All"
        if action == "enrolled":
            if "full time" in label:
                unit_load = "FT"
            elif "part time" in label:
                unit_load = "PT"

        if gender:
            value = first_number_after_label(row_values, label_col + 1)
            qnum = lookup(gender, "All", action, unit_load)
            if qnum and value is not None:
                recovered[qnum] = value
            continue

        if " who " not in label:
            continue

        if residency_columns:
            for col_idx, residency in residency_columns.items():
                assign_residency(action, residency, _row_value(row_values, col_idx))
            continue

        numeric_values = [value for value in row_values[label_col + 1:] if _is_number_like(value)]
        if not numeric_values:
            continue
        gender_total = gender_sum_for_action(action)
        last_number = _parse_number_like(numeric_values[-1])
        if (
            len(numeric_values) >= 2
            and gender_total is not None
            and last_number is not None
            and abs(last_number - gender_total) <= 1
        ):
            assign_residency(action, "All", numeric_values[-1])
            for residency, value in zip(
                ("In-State", "Out-of-State", "Nonresidents", "Unknown"),
                numeric_values[:-1],
            ):
                assign_residency(action, residency, value)
            continue
        for residency, value in zip(
            ("All", "In-State", "Out-of-State", "Nonresidents", "Unknown"),
            numeric_values,
        ):
            assign_residency(action, residency, value)

    count = 0
    for qnum, raw_value in recovered.items():
        if qnum not in qnum_to_field:
            continue
        value = _format_recovered_number(raw_value)
        if not value:
            continue
        if values.get(qnum, {}).get("value") == value:
            continue
        values[qnum] = _field_record(qnum, value, qnum_to_field)
        count += 1
    count += _restore_incoherent_c1_totals(values, qnum_to_field)
    return count


def _c1_header_residency(normalized: str) -> str | None:
    if normalized in {"total", "all", "grand total"}:
        return "All"
    if "out of state" in normalized:
        return "Out-of-State"
    if normalized in {"in state", "instate"} or normalized.startswith("in state"):
        return "In-State"
    if "international" in normalized or "nonresident" in normalized:
        return "Nonresidents"
    if normalized in {"unknown", "unknown residency"}:
        return "Unknown"
    return None


def _c1_residency_header_columns(row_values: list) -> dict[int, str] | None:
    found: dict[int, str] = {}
    for idx, value in enumerate(row_values):
        residency = _c1_header_residency(_norm_label(value))
        if residency:
            found[idx] = residency
    labels = set(found.values())
    if "In-State" in labels and ("All" in labels or "Out-of-State" in labels):
        return found
    return None


def _parse_number_like(value) -> float | None:
    if not _is_number_like(value):
        return None
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    try:
        return float(str(value).replace(",", "").strip())
    except ValueError:
        return None


def _format_recovered_number(value) -> str:
    parsed = _parse_number_like(value)
    if parsed is None:
        return str(value).strip() if value is not None else ""
    if parsed.is_integer():
        return str(int(parsed))
    return str(value).strip()


def _restore_incoherent_c1_totals(values: dict, qnum_to_field: dict[str, dict]) -> int:
    """Replace a missing, double-counted, truncated, or uncorroborated divergent C1 total."""
    stages: dict[str, dict] = {}
    for action in ("applied", "admitted", "enrolled"):
        total_qnum = None
        men_qnums: list[str] = []
        women_qnums: list[str] = []
        extra_qnums: list[str] = []
        residency_qnums: list[str] = []
        for qnum, field in qnum_to_field.items():
            if not str(qnum).startswith("C.1"):
                continue
            question = _norm_label(field.get("question"))
            if action == "admitted" and "admitted" not in question:
                continue
            if action == "applied" and "applied" not in question:
                continue
            if action == "enrolled":
                if "enrolled" not in question or "full time" in question or "part time" in question:
                    continue
            residency = str(field.get("residency") or "All")
            if residency in {"In-State", "Out-of-State", "Nonresidents", "Unknown"}:
                residency_qnums.append(qnum)
                continue
            if residency != "All":
                continue
            gender = _norm_label(field.get("gender"))
            if gender == "all":
                total_qnum = qnum
            elif gender in {"men", "male", "males"}:
                men_qnums.append(qnum)
            elif gender in {"women", "female", "females"}:
                women_qnums.append(qnum)
            elif gender in {"another gender", "unknown", "students of unknown sex", "unknown gender"}:
                extra_qnums.append(qnum)
        if not total_qnum:
            continue
        men_vals = [
            v for v in (_parse_number_like(values.get(q, {}).get("value")) for q in men_qnums) if v is not None
        ]
        women_vals = [
            v for v in (_parse_number_like(values.get(q, {}).get("value")) for q in women_qnums) if v is not None
        ]
        extra_pairs = [
            (q, v)
            for q in extra_qnums
            if (v := _parse_number_like(values.get(q, {}).get("value"))) is not None
        ]
        both_sexes_positive = bool(men_vals and women_vals and sum(men_vals) > 0 and sum(women_vals) > 0)
        single_sex_zero = None
        if men_vals and women_vals:
            if sum(men_vals) == 0 and sum(women_vals) > 0:
                single_sex_zero = "men"
            elif sum(women_vals) == 0 and sum(men_vals) > 0:
                single_sex_zero = "women"
        binary_sum = sum(men_vals) + sum(women_vals)
        if both_sexes_positive and binary_sum >= 20:
            extra_vals = [v for _, v in extra_pairs if abs(v - binary_sum) > 1]
        else:
            extra_vals = [v for _, v in extra_pairs]
        gender_values = men_vals + women_vals + extra_vals
        if not gender_values:
            continue
        stages[action] = {
            "total_qnum": total_qnum,
            "men_vals": men_vals,
            "women_vals": women_vals,
            "gender_values": gender_values,
            "gender_sum": sum(gender_values),
            "both_sexes_positive": both_sexes_positive,
            "single_sex_zero": single_sex_zero,
            "residency_qnums": residency_qnums,
        }

    paired_map = {"applied": ("admitted",), "admitted": ("applied",), "enrolled": ("applied", "admitted")}
    count = 0
    for action, st in stages.items():
        total_qnum = st["total_qnum"]
        gender_values = st["gender_values"]
        gender_sum = st["gender_sum"]
        both_sexes_positive = st["both_sexes_positive"]
        single_sex_zero = st["single_sex_zero"]
        total_value = _parse_number_like(values.get(total_qnum, {}).get("value"))
        if total_value is None:
            if not (st["men_vals"] and st["women_vals"]):
                continue
        else:
            res_vals = [
                v for v in (_parse_number_like(values.get(q, {}).get("value")) for q in st["residency_qnums"])
                if v is not None
            ]
            is_zero_with_positive = total_value == 0 and gender_sum > 0
            is_below_max = total_value + 0.5 < max(gender_values)
            is_coed_double = (
                both_sexes_positive
                and gender_sum > 0
                and 1.85 * gender_sum <= total_value <= 2.15 * gender_sum
            )
            is_single_sex_double = (
                single_sex_zero is not None
                and gender_sum > 0
                and abs(total_value - 2 * gender_sum) <= 1
                and any(stages.get(p, {}).get("single_sex_zero") == single_sex_zero for p in paired_map[action])
            )
            is_truncated_synthesis = (
                len(res_vals) >= 2
                and abs(sum(res_vals) - gender_sum) <= 1
                and total_value < sum(res_vals)
            )
            gsum_is_double_tot = total_value > 0 and 1.85 * total_value <= gender_sum <= 2.15 * total_value
            corrob = (
                len(res_vals) >= 2
                and abs(sum(res_vals) - total_value) <= max(2.0, 0.02 * total_value)
            )
            is_uncorroborated_divergent = (
                both_sexes_positive
                and gender_sum >= 50
                and abs(total_value - gender_sum) > 0.15 * gender_sum
                and not corrob
                and not gsum_is_double_tot
            )
            if not (
                is_zero_with_positive
                or is_below_max
                or is_coed_double
                or is_single_sex_double
                or is_truncated_synthesis
                or is_uncorroborated_divergent
            ):
                continue
        restored = _format_recovered_number(gender_sum)
        if values.get(total_qnum, {}).get("value") == restored:
            continue
        values[total_qnum] = _field_record(total_qnum, restored, qnum_to_field)
        count += 1
    return count


def _row_value(row_values: list, zero_based_index: int):
    if zero_based_index < 0 or zero_based_index >= len(row_values):
        return None
    return row_values[zero_based_index]


def _is_c9_header(row_text: str) -> bool:
    return (
        "percent and number" in row_text
        and "first time first year" in row_text
        and "students" in row_text
        and "sat act" in row_text
    )


def _percent_number_heading(row_values: list) -> int | None:
    """Zero-based column of "Percent" in a row reading only Percent | Number."""
    headings = [(idx, _norm_label(v)) for idx, v in enumerate(row_values) if _norm_label(v)]
    if [text for _, text in headings] == ["percent", "number"] and headings[1][0] == headings[0][0] + 1:
        return headings[0][0]
    return None


def _field_record(qnum: str, value: str, qnum_to_field: dict[str, dict]) -> dict:
    field = qnum_to_field.get(qnum, {})
    return {
        "value": value,
        "word_tag": field.get("word_tag"),
        "question": field.get("question"),
        "section": field.get("section"),
        "subsection": field.get("subsection"),
        "value_type": field.get("value_type"),
    }


def _norm_label(value) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    text = text.replace("&", " and ")
    text = re.sub(r"[^a-z0-9]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def _is_c9_value(value) -> bool:
    if value is None:
        return False
    if isinstance(value, bool):
        return False
    return bool(str(value).strip())


def _is_number_like(value) -> bool:
    if value is None or isinstance(value, bool):
        return False
    if isinstance(value, (int, float)):
        return True
    return bool(re.fullmatch(r"\s*\d[\d,]*(?:\.\d+)?\s*", str(value)))


def _is_share_like(value) -> bool:
    if isinstance(value, str):
        value = value.strip().removesuffix("%")
    return _is_number_like(value)


def build_embedded_answer_cell_map(wb) -> dict[str, tuple[str, str]]:
    """Build qnum → answer-cell map from workbook-native answer columns."""
    cell_map: dict[str, tuple[str, str]] = {}
    for sheet_name in wb.sheetnames:
        if not sheet_name.startswith("CDS-"):
            continue
        ws = wb[sheet_name]
        header_row, qnum_col, answer_col = find_question_answer_columns(ws)
        if not header_row:
            continue
        for row_idx in range(header_row + 1, ws.max_row + 1):
            raw_qnum = ws.cell(row=row_idx, column=qnum_col).value
            if not raw_qnum:
                continue
            qnum = normalize_question_number(str(raw_qnum))
            cell_map[qnum] = (sheet_name, f"{get_column_letter(answer_col)}{row_idx}")
    return cell_map


def find_question_answer_columns(ws) -> tuple[int | None, int | None, int | None]:
    max_col = min(ws.max_column, 40)
    for row_idx in range(1, min(ws.max_row, 10) + 1):
        labels: dict[str, int] = {}
        for col_idx in range(1, max_col + 1):
            value = ws.cell(row=row_idx, column=col_idx).value
            if value is None:
                continue
            label = re.sub(r"\s+", " ", str(value).strip().lower())
            labels[label] = col_idx
        qnum_col = labels.get("question number") or labels.get("question numer")
        answer_col = labels.get("answer")
        if qnum_col and answer_col:
            return row_idx, qnum_col, answer_col
    return None, None, None


def extract_from_bytes(
    data: bytes,
    schema: dict,
    cell_map: dict[str, tuple[str, str]],
) -> dict:
    """Extract from in-memory bytes (used by the extraction worker)."""
    import tempfile

    with tempfile.NamedTemporaryFile(suffix=".xlsx", delete=True) as tmp:
        tmp.write(data)
        tmp.flush()
        return extract(Path(tmp.name), schema, cell_map)


def main():
    parser = argparse.ArgumentParser(description=__doc__.strip().split("\n\n")[0])
    parser.add_argument("xlsx", type=Path, help="Path to a filled CDS XLSX")
    parser.add_argument("schema", type=Path, help="Path to a cds_schema JSON")
    parser.add_argument(
        "--template",
        type=Path,
        default=DEFAULT_TEMPLATE,
        help="Path to the CDS Excel template (default: schemas/templates/cds_2025-26_template.xlsx)",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Write output here instead of stdout",
    )
    parser.add_argument(
        "--summary",
        action="store_true",
        help="Print a human-readable summary to stderr",
    )
    args = parser.parse_args()

    if not args.xlsx.exists():
        print(f"error: {args.xlsx} does not exist", file=sys.stderr)
        sys.exit(1)
    if not args.schema.exists():
        print(f"error: {args.schema} does not exist", file=sys.stderr)
        sys.exit(1)
    if not args.template.exists():
        print(f"error: template {args.template} does not exist", file=sys.stderr)
        sys.exit(1)

    cell_map = build_cell_map(args.template)
    schema = load_schema(args.schema)
    result = extract(args.xlsx, schema, cell_map)

    payload = json.dumps(result, indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(payload)
    else:
        print(payload)

    if args.summary:
        s = result["stats"]
        print(
            f"\n[{args.xlsx.name}]\n"
            f"  cell map fields:         {s['cell_map_fields_total']}\n"
            f"  schema fields populated: {s['schema_fields_populated']}"
            f" ({s['schema_fields_populated'] * 100 // max(s['cell_map_fields_total'], 1)}%)\n"
            f"  empty cells:             {s['empty_cells']}\n"
            f"  missing sheets:          {s['missing_sheets']}",
            file=sys.stderr,
        )


if __name__ == "__main__":
    main()
