# Source verification records

Each JSONL file records a check of stored Common Data Set figures against the school's archived source file. The
first is the retrospective check of the 25 published summaries whose applicants, admitted or enrolled count changed
by 50% or more between consecutive falls (#708, 2026-12-12).

One line per document checked:

| Key | Meaning |
|---|---|
| `school_id`, `cds_year`, `document_id` | the document as filed in `cds_documents` |
| `sha256_computed`, `sha256_matches` | SHA-256 of the archived copy downloaded at check time, and whether it equals `source_sha256` |
| `institution_on_file`, `campus_on_file` | institution and campus as printed (A1, header) |
| `academic_year_on_file`, `as_of_date` | year title and the C1 reporting date as printed |
| `applied_file`, `admitted_file`, `enrolled_file` | C1 totals read from the file (summed from detail rows where no total is printed, and the notes say so) |
| `applied_stored`, `admitted_stored`, `enrolled_stored` | the figures Quadfile stored for that document at check time |
| `notes` | how each figure was read, and anything odd |

The checks were made by independent reviewers reading the files, not by the extraction pipeline. Results for
2026-12-12, by case:
- 21 were confirmed as real changes reported by the school.
- 2 large changes were not real: extraction errors, at West Chester 2021-22 enrolled and Indiana Bloomington
  2019-20 (IUPUI figures from an all-campus file).
- 2 had real changes but wrong stored figures: Kentucky State 2024-25 dropped the "another gender" row; Lincoln
  (PA) 2022-23 stored the sum of the gender rows instead of the printed total.

A follow-up check found Indiana Bloomington fall 2022 enrolled stored as 6,991 against 9,736 printed. That summary
was suppressed.

## 2026-12-12-ipeds-gap-cited-18.jsonl

This is the second check. It covers the 18 documents behind published C1 counts that differ from same-fall IPEDS by
10% or more, where a live summary may cite the count. These records also carry `ipeds` (the IPEDS figures) and
`verdicts`, one per flagged metric:
- `stored_wrong`;
- `file_differs_from_ipeds`: stored equals the file, and the school's own CDS differs from IPEDS;
- `wrong_document`;
- `unverifiable`.

**Results**

| Verdict | Schools |
|---|---|
| Stored figure wrong | Georgia Tech, Lewis & Clark, St. Lawrence, Montana, Saint Mary's (CA) |
| File differs from IPEDS | California Baptist, CSU Bakersfield, Colorado Mesa, Georgia State, Lamar, Regent, North Alabama, UW-Parkside, UW-Green Bay |
| Wrong document | none |

**Actions on the summaries**
- Suppressed: Georgia Tech, Lewis & Clark, St. Lawrence and Saint Mary's. Each cited a wrong figure.
- Held for review: UW-Green Bay. Its 2024-25 file repeats fall 2023's applied, admitted and gender rows.
