# School trend years (PRD 041)

Builds `public.school_trend_years`, the materialized trend projection behind
the hub's metric band and trend charts
([PRD 041](../../docs/prd/041-school-page-trends-and-insights.md), Rollout
step 2). One row per school, metric, source and year, with a gate status and
reason for every row.

## One implementation of the gates

The builder is TypeScript run by plain Node. It imports the web app's own
modules, so the table holds the numbers the site computes:

| Module | Role |
| --- | --- |
| `web/src/lib/trend-gates.ts` | `buildSchoolTrendRows()` and the B22, C9, H2, IPEDS and Scorecard gates |
| `web/src/lib/c1-hub-gate.ts` | C1 gate (`gateC1Counts`, `ipedsAdmissions`), called as `gatedYearFacts` calls it |
| `web/src/lib/acceptance-history.ts` | Printed C1 counts (`printedC1Counts`, `buildAcceptanceHistory`) |
| `web/src/lib/campus-filings.ts` | Not-included and combined campuses |
| `web/src/lib/extract-merge.ts` | Canonical + LLM-fallback merge, the same one `fetchExtract` uses |
| `web/src/lib/public-documents.ts` | ADR 0008 takedown and hidden-quality filters |
| `web/src/lib/school-alias.ts` | Alias merge, as the hub does it |
| `web/src/lib/trend-years.ts` | Row type, metric catalogue, chart-series helpers |

`trend-builder.ts` reads PostgREST and assembles each school's inputs the way
the hub's query layer does (takedowns dropped, alias merge, then
quality-hidden filings dropped; projected counts kept only for served
documents). `build_school_trend_years.ts` is the CLI over it: options, keys,
report file. `register-ts.mjs` lets Node resolve the web code's extensionless
imports, the `@/` alias and bare JSON imports (no dependencies; Node 22.15+,
types stripped natively from Node 23.6).

## Run

Dry run (default): reads with the anon key and writes a JSON report to
`scratch/trends/`. Always name schools; artifact reads are spaced
`--delay-ms` apart (default 1500) because the production database is small.

```sh
cd /Users/santhonys/Projects/quadfile
set -a && source web/.env.local && set +a
node --import ./tools/trends/register-ts.mjs tools/trends/build_school_trend_years.ts \
  --dry-run --schools harvard,unc,earlham-college,tufts
```

The summary line reports C1 agreement with `/acceptance-rate`: years whose
counts differ (only possible where the hub gate kept an IPEDS-corroborated
projected row), years withheld here but shown there, and the reverse.

Apply (owner only, after the migration is applied from `main`): writes each
school through `replace_school_trend_years` with the service-role key, one
transaction per school. A full-catalog apply (no `--schools`, no `--limit`)
then prunes schools the build no longer produced, unless any school failed.

```sh
cd /Users/santhonys/Projects/quadfile
set -a && source .env && set +a
node --import ./tools/trends/register-ts.mjs tools/trends/build_school_trend_years.ts \
  --apply --schools harvard
```

Daily refresh (#622): `.github/workflows/ops-page-refresh.yml` rebuilds the
schools whose CDS data changed since the last complete scheduled run (window: `tools/ops/sweep_window.py`) with
`--schools-file <runner temp file> --quiet --apply`. `--schools-file` takes
one slug per line (or comma-separated); an empty file builds nothing and
never falls through to the full catalog. `--quiet` keeps school ids out of
the console (per-school lines and slug warnings become counts) because the
workflow's logs are public; the JSON report still names every school. A dry
run reads with the anon key when one is set, else the service-role key.

Never run a full-catalog pass against production without spacing it out:
each school costs one artifact read per CDS year.

## Rows and gates

- **Rates are fractions** on [0, 1]; IPEDS percentages are divided by 100.
  For CDS C9, [readSubmitPercent](../../web/src/lib/submit-share.ts) preserves
  an explicit percent sign. Without one, a positive submitter count more
  than 5% above the class size blocks the share. For values up to 1, the
  ratio of submitters to enrolled first-years can resolve the scale.
  An unresolved bare `1` means 100% for `tier1_xlsx`, 1% for text readers,
  and unknown for AcroForm or unknown producers. The Python reader and
  TypeScript reader share [test cases](../browser_backend/fixtures/submit_share_cases.json).
- **C1** (`applicants`, `admitted`, `enrolled`, `admit_rate`,
  `enrolled_share`): the hub gate's decision for every CDS year, with its
  `GateReason` verbatim. An enrolled count of zero or less is not reported
  (as on `/acceptance-rate` and the year page).
- **C1 against IPEDS** (#708): each year is compared with IPEDS for its own
  fall (`ipeds_facts`, `data_year` = fall). The CDS is the authority and IPEDS
  only a cross-check: an IPEDS number is never shown in place of a CDS one.
  Applied or admitted more than 10% off holds the year
  (`ipeds_mismatch_unverified`); enrolled more than 10% off holds only
  `enrolled` and `enrolled_share`. A hold is not a verdict that the school is
  wrong. A year with no same-fall IPEDS keeps the earlier behaviour (the
  current IPEDS year). The year page also applies the independent source checks below.
- **C9**: SAT 400–1600 and ACT 1–36 whole numbers, 25th ≤ 75th, both ends
  present; submit shares 0–100% stored as fractions, SAT and ACT separate.
  Years before fall 2022 are suppressed (`c9_template_unverified`): the
  2022-23 template added 50th-percentile columns, and older extracts read
  with 2025-26 ids hold shifted cells at C.905–C.916. So is any year whose
  extract has no verified template (`c1TemplateForArtifact`, e.g. a pre-2024
  XLSX read with the 2025-26 cell map).
- **B22**: the cell depends on the template (B.2201 is the rate through
  2024-25; from 2025-26 it is the cohort count and B.2203 is the rate).
  (0, 100], and within ±15 points of IPEDS full-time retention for the same
  or an adjacent fall when IPEDS has one (`b22_ipeds_mismatch`), else
  `b22_no_ipeds`. CDS and IPEDS rows are kept as separate sources.
- **H2** (`avg_need_grant`, H.211): positive; H.205 (line e, the students
  H.211 averages over) not zero; at most 1.25× the higher IPEDS sticker price
  for the same or prior year, or $120,000 without one
  (`h2_total_vs_average_sanity`). Suppressed when the extract has no verified
  template (`h2_template_unverified`). H2's lines have not changed since
  2019-20, and legacy Tier 4 extracts from 2020-21 to 2022-23 were checked:
  A ≥ B ≥ … ≥ E, and the J package ≥ the K grant.
- **IPEDS** retention and sticker prices: latest release per year (final,
  provisional, preliminary), prices $2,000–$150,000.
- **Scorecard** net price and earnings: `is_level_only`. Each is labelled with
  its own period from `scorecard_field_provenance` for the row's release (PRD
  050), since the two cover different years. A release with no recorded period
  fails the school rather than writing a wrong year.
- **Takedowns** (ADR 0008): withdrawn, verified-absent, removed and
  blank-template filings are dropped before anything is built; a school with
  none left gets no rows, so the refresh deletes its old ones. The migration's
  trigger also deletes a document's rows the moment it is taken down.
- **Campuses**: a `not_included` campus gets its CDS rows suppressed
  (`not_included_campus`); a `combined` filing keeps them with
  `combined_filing = true` so peer buckets can leave it out. IPEDS
  administrative units get every CDS row suppressed (`administrative_unit`).

## Source checks: `verified_values.jsonl`

One line per count (`applicants`, `admitted`, `enrolled`) that a person checked
against the school's file. The human record of each check stays in
`docs/audits/source-verification/`; this file is what the builder reads, and it
adds the extraction version the audit records lack.

| Key | Meaning |
| --- | --- |
| `school_id`, `year_start`, `metric` | The count checked |
| `document_id`, `source_sha256` | The file that was read (`cds_documents`) |
| `extraction_version` | `<producer>-<producer_version>` of the newest canonical artifact behind the value |
| `stored_value`, `file_value` | What we held, and what the file prints |
| `verdict` | `file_matches_stored`, `stored_wrong` or `wrong_document` (the figures are not this school's, such as a two-campus total on a campus page) |
| `file_value_basis` | `stored_wrong` only: `printed_total`, `detail_sum`, or `incomplete_enrollment` (enrolled only, `file_value: null`) |
| `date`, `issue` | When and where |

A check is fresh only while the file, the extraction version and the stored
value are all unchanged. "Stored" means the figure in the current canonical
extract, never the browser projection.

| Verdict | Fresh | Stale |
| --- | --- | --- |
| `file_matches_stored` | shows the value (`verified_against_source`) even where IPEDS differs | ignored; the normal gate decides |
| `stored_wrong`, `wrong_document` | holds (`held_source_check`) | holds |

`file_value` is evidence only: it is never shown in place of the stored figure.
A fresh match covers a stale negative record for the same count. A rate is held
when either of its counts is. Every stale check with no fresh one covering it is
listed under `stale_verifications`.

The trend builder and the pages share one function
(`web/src/lib/source-checks.ts`). The year pages, their social images, the
school hub and `/acceptance-rate` read
`web/src/data/source-checks.json`, a copy of this file (the web build cannot
read `tools/`), so add every new record to both; a test fails when they differ.
The browser projection (`tools/browser_backend/source_checks.py`) withholds the
same negative counts from `school_browser_rows` and `cds_fields`, and with them
Browse, Match and the API. After adding a check for a 2024-25 or later document,
re-project it:

```bash
python tools/browser_backend/project_browser_data.py --document-id <uuid> --apply
```

IPEDS-mismatch holds are trend-table only. The year page's raw C1 table and the
per-school downloads blank every C1 cell of a held count (#729,
`web/src/lib/source-check-cells.ts`); the page's extracted markdown and its
`.md` download still carry the extracted figures.

## Reviewed cells

A filing in `web/src/data/cds-history.json` can carry `cells`: single answers checked against the original's pages.
The builder applies them before the gates, for the reviewed file only. Preview one filing offline from a private
snapshot (the `Snapshot` type in `preview_reviewed_cells.ts` lists its rows). It stops on any mismatch, or while the
school's summary is public:

```sh
node --import ./tools/trends/register-ts.mjs tools/trends/preview_reviewed_cells.ts snapshot.json
```

A merge to `main` ships the year page and downloads before the trend table is rebuilt, so suppress a summary that
quotes the old figure first. Then build the one school (`--dry-run`, then `--apply`) and refresh its pages.

## Tests

```sh
cd web
npx vitest run src/lib/trend-gates.test.ts src/lib/trend-years.test.ts trend-builder
npx tsc --noEmit
node_modules/.bin/tsc -p ../tools/trends/tsconfig.json
```

`trend-years.test.ts` runs the real `gatedYearFacts` (queries mocked) and
`buildAcceptanceHistory` against the builder across all 15 `GateReason`
branches, and pins the migration's columns, CHECK lists, grants, policy,
indexes and RPCs to `trend-years.ts`. `tools/trends/trend-builder.test.ts`
drives the I/O half against a fake PostgREST (pagination order, 429 retry,
row-cap guard, filtering order, prune skipped after a failure); `web/`'s
vitest config includes it, so `npm test` and CI run it.
