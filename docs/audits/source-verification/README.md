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

## 2026-12-12-cds-ipeds-crosscheck.tsv

A comparison of stored values with IPEDS for the same fall, made by `tools/ops/cds_ipeds_crosscheck.py`. It is
**not** a source-file check: no file was opened, so a line says only that the school's CDS, as Quadfile stores it,
differs from IPEDS. It can be the school's figure or our extraction. Nothing was changed, held or suppressed.

One line per stored value over tolerance, ranked (1,348 lines). `status` is `open` (1,257), `campus_scope` (51:
shared IPEDS id or combined campus filing), `held` (6) or `verified` (34). `exposure_rank` is 1 quoted in a public
summary, 2 newest fall, 3 year page only, 4 trend chart only. Tolerances: counts 10%, rates 5 points, SAT 30
points, ACT 2 points, student-faculty ratio 2.

**Material findings** (open lines, 371 schools)

| exposure | open | what stands out |
|---|---|---|
| 1 public summary | 9 | all SAT or ACT submit shares; the widest is Western Kentucky fall 2023 ACT, 83.8% stored against 3% |
| 2 newest fall | 119 | C1 counts 39, submit shares 22, graduation rate 12, undergraduates 11 (7 differ by more than half) |
| 3 year page only | 1,061 | C1 counts 425, submit shares 243, undergraduates 100 |
| 4 trend chart only | 68 | C1 counts 63 |

The nine in summaries (fall, stored, IPEDS): Western Kentucky 2023 ACT 83.8 / 3; Howard 2024 SAT 47 / 23;
Bryn Mawr 2022 SAT 56 / 34; San Francisco 2022 SAT 3 / 17; East Carolina 2024 ACT 23 / 13; Bates 2022 SAT 25 / 17;
Southern Mississippi 2022 ACT 92 / 100; SUNY Oneonta 2022 SAT 31 / 25; Sewanee 2022 ACT 41 / 35.

Of the 119 newest-fall lines, 33 are on Browse. The other 86 show on school pages only; 72 of the 119 are schools
whose newest fall is 2023 or earlier.

**Against the earlier source check.** No line has the status "a source check found it wrong", for these reasons.
Of the five schools the second check found wrong, Montana 2024 admitted and Saint Mary's 2024 applicants are `held`.
Georgia Tech (2,122 then, 2,105 now) and Lewis & Clark (416, then 415) store a different enrolled figure than the one
checked, so the record no longer applies and the line is `open`. St. Lawrence 2022 enrolled now equals IPEDS (533).
The Saint Mary's hold does not reach Browse, which still shows 4,309.

**Year alignment.** A CDS year Y-(Y+1) pairs with IPEDS `data_year` Y for every field (retention: students who
entered in fall Y-1; graduation: the cohort that entered in fall Y-6, against the bachelor's six-year rate). For
example, Yale fall 2023 stored applicants 51,803, admitted 2,332 and enrolled 1,641 equal IPEDS 2023 exactly, and
differ from 2022 and 2024. The run measures this over all paired values and stops if another offset fits better.

**Limits**
- IPEDS is loaded through fall 2024. 469 of 733 schools have a newest fall of 2025 or 2026, so that figure could
  not be checked.
- 25,849 values were paired; 7,788 had no IPEDS fact. Published documents before fall 2019 (2,691) were not read.
- Scholarship and merit figures have no IPEDS counterpart.
- The run also used 204 C1 source-check records from unmerged work on #708 (`tools/trends/verified_values.jsonl`,
  local commit d2ee2ffc). Without them a rerun can list some values as open that this file marks `held` or
  `verified`.

## 2026-12-25: University of San Francisco 2022-23, C9 (#737)

A follow-up to the line for San Francisco 2022 SAT (3 stored, IPEDS 17). Page 10 of the archived PDF
(`c2bfa0cc358c5eb19b810a2e054b64c8b5c36fc81dd79a4099008a4738798960`) prints both rows. The extraction misread one
cell and missed three.

| Cell | Extracted | Printed |
|---|---|---|
| C.901 percent submitting SAT | 3 | 17.3% |
| C.902 percent submitting ACT | no cell | 7.9% |
| C.903 number submitting SAT | no cell | 269 |
| C.904 number submitting ACT | no cell | 123 |

The reviewed cells are in `web/src/data/cds-history.json` (`cells` on that filing), bound to the file's hash. The
stored extraction is unchanged, so a rerun of the crosscheck still lists the 3.
