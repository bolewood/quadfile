# A school's latest valid report

The one answer to "what is this school's newest report?" (issue #709). Before
this, coverage, the renewal alarm, the school page and pipeline tools each
decided it their own way.

## Definition

The source of truth is SQL:
[`20261212120000_latest_valid_report.sql`](../supabase/migrations/20261212120000_latest_valid_report.sql).

- `public.cds_report_documents`: every public document, filed under the school
  that serves it.
- `public.cds_latest_valid_report`: one row per school.

A **valid report** is a document that:

1. is public: `removed_at is null` and `participation_status` is not `withdrawn`
   or `verified_absent`;
2. carries **no** `data_quality_flag` (`blank_template`, `wrong_file`,
   `low_coverage`, and any flag added later);
3. has a year of the form `YYYY-YY`. The year is
   `coalesce(detected_year, cds_year)`, the manifest's `canonical_year`, which is
   what the school page sorts by. A detected year therefore wins even when the
   filed year is valid, not only when it is `unknown`.

Aliases are merged as the school page merges them
(`web/src/lib/school-alias.ts`): only an unambiguous, non-retired alias with no
conflicting IPEDS id, one year and variant slot at a time. The merge runs before
the flag test, as on the page: a school's own extracted row wins its slot even
if it is then rejected.

The **latest** valid report is the newest year; within a year the
whole-institution filing wins over a sub-institution's.

## low_coverage: none of them counts

The threshold is the flag itself: no field count makes a `low_coverage`
document count. Measured 2026-12-12 on the 18 schools whose coverage
`latest_document_id` carried the flag (share of the 1,105 schema fields in the
newest canonical extraction):

| School | Fields | Share | Sections present |
|---|---|---|---|
| aims-community-college | 6 | 0.5% | C |
| california-state-university-fresno | 7 | 0.6% | AC |
| yeshiva-university | 7 | 0.6% | C |
| florida-southwestern-state-college | 9 | 0.8% | D |
| university-of-virginias-college-at-wise | 11 | 1.0% | H |
| bard-college | 12 | 1.1% | C |
| capital-university | 14 | 1.3% | A |
| united-states-air-force-academy | 17 | 1.5% | ACFHI |
| tennessee-state-university | 26 | 2.4% | J |
| reed-college | 27 | 2.4% | A |
| mount-vernon-nazarene-university | 41 | 3.7% | ABCDEFH |
| woodbury-university | 43 | 3.9% | B |
| covenant-college | 50 | 4.5% | ACDEFGHI |
| oral-roberts-university | 53 | 4.8% | BCDGHI |
| arcadia-university | 76 | 6.9% | ACFIJ |
| winthrop-university | 88 | 8.0% | BCDEFGHIJ |
| randolph-macon-college | 103 | 9.3% | H |
| bradley-university | 149 | 13.5% | ABCDEFGH |

- Carnegie Mellon's 2026-27 file, the example of what to exclude, has 249 fields
  (22.5%) in sections ABCDEFJ: its source URL is the section A file, but the
  extraction holds more. It has more fields than all 18 above, so no field
  cutoff excludes it and keeps any of them.
- Unflagged newest-year reports, for contrast (595 of 733 with a field count in
  the extraction ledger): median 555, 5th percentile 179, 1st percentile 127;
  53 have 249 or fewer. Field counts overlap, so they cannot separate the two.
- **Cost.** Partial but real reports such as Bradley 2025-26 (149 fields) no
  longer count, and coverage falls back to an older year or to
  `no_public_cds_found` while the page still lists the file.

A field cutoff would also make the view read `cds_artifacts` JSON on every
coverage refresh, which the small production database has not survived before.

## Where it is used

| Consumer | How |
|---|---|
| `institution_cds_coverage` (and search, which reads it) | the SQL view |
| School page | lists documents; `blank_template` and `wrong_file` are hidden, `low_coverage` stays listed |
| Public facts and `/browse` fallback ("which document") | `web/src/lib/latest-report.ts` |
| Renewal alarm, seed age, stuck-seed check | `tools/common/latest_report.py` |

The pipeline tools use the Python mirror rather than the view, so they keep
working between a merge and the migration being applied.

One deliberate difference: the page's newest **listed** year (and the old-report
note, which reads it) can be a `low_coverage` file that is not the latest
**valid** report. On 2026-12-12 that was 21 schools (11 of them with no valid
dated report at all), and the old-report note would read differently on four
pages (arcadia-university, bradley-university,
colorado-state-university-fort-collins, reed-college).

## Keeping the copies together

`tests/fixtures/latest_report_cases.json` runs against the SQL (on a throwaway
Postgres), the Python mirror, the school page's read path and
`tools/insights/listed_years.ts`. Change the definition by changing the fixture
first. A new retired slug in `web/src/data/school-redirects.json` needs a
migration that replaces `cds_retired_school_aliases()`; a test fails until then.
