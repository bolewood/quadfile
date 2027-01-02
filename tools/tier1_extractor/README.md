# tier1_extractor

Deterministic CDS extraction from filled Excel workbooks via the template's cell-position map.

## Why this exists

The Common Data Set Initiative publishes an Excel template each year with section tabs (`CDS-A` through `CDS-J`) where schools fill in their values. The template also has an `Answer Sheet` tab with hidden lookup columns (`AA` = question number, `AC` = formula pointing at the answer cell on the matching section tab) that assemble every canonical field into one flat list.

Most filled XLSX files published by schools **strip the Answer Sheet** — they only ship the section tabs with data in the exact cell positions the template reserved. That makes the Answer Sheet useless as a direct key, but the template's formulas tell us exactly which cell holds each canonical field's answer. Parse the template once, apply the resulting `(sheet, cell)` map to any filled XLSX, and you get deterministic extraction with no layout parsing and no fuzzy matching.

This is the **Tier 1** extraction path:

| Tier | Input | Extractor | Accuracy |
|---|---|---|---|
| **Tier 1** | **Filled XLSX** | **this tool** | **~100% when school uses the standard template** |
| Tier 2 | Unflattened fillable PDF | `tools/tier2_extractor/` | ~100% when AcroForm is populated |
| Tier 3 | Filled DOCX | Review | No new conversion |
| Tier 4 | Flattened PDF | Review | No new conversion |
| Tier 5 | Image-only scan | Review | No new conversion |

## How it works

`build_cell_map(template_path)` opens the template in formula mode (not data-only). For the 2025-26 template, it walks every `CDS-*` sheet's hidden columns AA and AC, and parses each `=IF($D$4<>"",$D$4,"")`-style formula to extract the target cell reference. For the reduced 2024-25 answer sheet, where the hidden formula columns are not published, it falls back to the section-tab layout and maps each visible `Question Number` row to the adjacent `Answer` cell. The result is a `{question_number: (sheet_name, cell_ref)}` map with one entry per schema field for the selected template year.

`extract(xlsx_path, schema, cell_map)` opens the filled workbook in data-only mode, reads the value at each mapped cell, and emits canonical JSON keyed by `question_number`. Missing sheets are flagged in the stats; missing cells count as empty. If the template map produces fewer than 25 populated fields, the extractor scans the workbook for embedded `Question Number` / `Answer` columns and uses that workbook-native cell map only when it recovers more fields.

The extraction worker computes one cell map per canonical schema at startup and picks the map that matches the document's resolved schema year. Parsing each template takes ~2s; extracting a filled workbook takes ~1s.

## Usage

```bash
cd tools/tier1_extractor

# Extract canonical JSON to stdout
python extract.py \
    path/to/filled.xlsx \
    ../../schemas/cds_schema_2025_26.json

# Write to file, print summary to stderr
python extract.py \
    path/to/filled.xlsx \
    ../../schemas/cds_schema_2025_26.json \
    --output /tmp/extracted.json \
    --summary

# Use a non-default template
python extract.py \
    path/to/filled.xlsx \
    ../../schemas/cds_schema_2025_26.json \
    --template path/to/other-template.xlsx
```

Example summary:

```
[MissouriS-and-T-CDS 2025-26 Gold for Posting.xlsx]
  cell map fields:         1105
  schema fields populated: 711 (64%)
  empty cells:             394
  missing sheets:          []
```

## Output shape

```json
{
  "producer": "tier1_xlsx",
  "producer_version": "0.2.8",
  "schema_version": "2025-26",
  "source_xlsx": "MissouriS-and-T-CDS 2025-26 Gold for Posting.xlsx",
  "extracted_at": "2026-04-20T17:00:00Z",
  "stats": {
    "cell_map_fields_total": 1105,
    "schema_fields_populated": 711,
    "empty_cells": 394,
    "missing_sheets": [],
    "extraction_layout": "template_cell_map"
  },
  "values": {
    "A.001": {
      "value": "Rachel",
      "word_tag": "a0_first_name",
      "question": "First Name:",
      "section": "General Information",
      "subsection": "Respondent Information",
      "value_type": "Text"
    }
  }
}
```

Same shape as Tier 2's output (keyed by canonical `question_number`) so downstream consumers don't have to care which tier produced a given artifact.

### C9 submitter rows

C.901 to C.904 are recovered from their printed labels when a workbook does not match the template. `Submitting SAT Scores` and `Submitting ACT Scores` read the next two cells. `Percent submitting SAT scores` and `Percent submitting ACT scores` are read only directly under adjacent `Percent` and `Number` headings that line up with the row. Older forms print the count's own label in the next cell, so without the headings these rows are left alone. A blank under verified headings removes the value read from the template's cell.

Version 0.2.5 added the `Percent submitting` labels. Stored extractions keep their old values until they are re-extracted (#224).

### J1 percentages

Excel stores 22% as `0.22` and keeps the unit in the cell's number format. J.101 to J.220 are read with that unit, so `0.22` in a percent-formatted cell becomes `22%`. Blanks stay blank and a zero becomes `0%`. A value is converted only when all of these hold:

- **Format:** the cell's format is a plain `0%`, `0.0%`, `0.00%` and so on. Formats with sections, conditions, or a quoted, escaped, spacing or fill `%` are not converted.
- **Range:** the share is between 0% and 100%.
- **Meaning, printed form:** the row names the discipline once. The nearest heading row above names the three award levels once each, in neighbouring columns, with no other award heading.
- **Meaning, flat table:** the cell is under the only `Answer` heading, and the row's question number, question and sub-section agree.

Otherwise the stored value is returned, as in earlier versions. A number is never judged by its size: `0.4` without a percent format may be 0.4% or 40%.

Limits:

- A total that rounds to just over 100% stays `1.001`, so a report can show `1.0%` under correct shares. The projection takes no percentage above 100%, and converting it would drop its number.
- A table with extra columns such as "Number of Bachelor's" is not converted.
- This does not choose a different cell. A field read from the wrong place keeps its wrong value.

Other sections still return the stored fraction. This started in version 0.2.8. 0.2.6 and 0.2.7 were used by unmerged work and were not released. Stored extractions keep their old values until they are re-extracted (#224).

## Tested against

| XLSX | Fields populated | Result |
|---|---:|---|
| Missouri S&T 2025-26 | 711 / 1105 (64%) | End-to-end dry run, every sampled value matches source |
| Virginia Tech 2025-26 | 680+ | Embedded answer-column fallback, production drain |
| Aims Community College 2022-23 | 274 / 1105 (25%) | Drain pass |
| Adelphi University (multiple years) | 36-58 | Drain pass, older template years |

Corpus-wide, several hundred XLSX source rows are routed through Tier 1 (live counts: [/pipeline-observation](https://www.quadfile.org/pipeline-observation)). In the `2024+` projection the median populated field count was 521 and the max 782 at the time of the last audit. Older template years and partial fills remain lower.

## Known gaps

1. **Only templates with machine-readable question/cell maps get deterministic maps.** The worker currently has deterministic Tier 1 cell maps for 2024-25, 2025-26 and 2026-27. The 2023-24 XLSX template is a visual form layout with no hidden lookup map, so the worker passes an empty map and relies on workbook-native Question Number / Answer column detection. Filled XLSXs from 2019-20 through 2023-24 that lack those columns still need a visual-layout mapper or a PDF Tier 4 route.
2. **Custom template variants.** Some schools post an Excel file that looks like a CDS but uses a custom layout (no standard section tabs, no stable question/answer columns, or renamed tabs). These can still populate zero fields. Route them to Tier 4 via PDF conversion as a fallback.
3. **DOCX is routed, not extracted.** ZIP internals are now inspected before routing, so DOCX no longer lands in Tier 1 as fake XLSX. Those rows correctly route to Tier 3, whose extractor is still pending PRD 007.
4. **No type coercion.** Every value is emitted as a string, matching the Tier 2 pattern. Outside J1, a percent-formatted cell is emitted as its stored fraction. Downstream consumers coerce per field using the schema's `value_type` metadata.

## See also

- [`tools/tier2_extractor/`](../tier2_extractor/) — the AcroForm Tier 2 extractor; Tier 1 mirrors its output shape
- [`tools/schema_builder/`](../schema_builder/) — builds the canonical schema JSON from the same Excel template
- [`schemas/templates/`](../../schemas/templates/) — archived templates; Tier 1 currently parses year-specific cell maps from 2024-25, 2025-26 and 2026-27
- [`docs/decisions/0006-tiered-extraction-strategy.md`](../../docs/decisions/0006-tiered-extraction-strategy.md) — tier ladder rationale
