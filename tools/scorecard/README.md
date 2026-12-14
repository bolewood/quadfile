# Scorecard pipeline

Loads a curated
39-column subset of the federal [College Scorecard](https://collegescorecard.ed.gov/data/)
into `scorecard_summary`, joined to the CDS archive on IPEDS UNITID and
exposed via the public PostgREST API at `/rest/v1/cds_scorecard`. The summary
feeds PRD 017 match-list enrichment and PRD 018 `school_merit_profile` context.
A separate directory load from a Scorecard institution file feeds the PRD 015
institution directory and coverage layer.

The design rationale, the field-by-field selection, and the list of
deliberately-excluded Scorecard fields live in
[`docs/research/scorecard-summary-table-v2-plan.md`](../../docs/research/scorecard-summary-table-v2-plan.md).
The operational story (what's loaded, what's not, what to do about it)
is below.

## What's live right now

- **`scorecard_summary`**: one row per IPEDS UNITID. The current release is November 2, 2026 (`release_id = '2026-11-02'`, `is_current_release = true`). Schools a later release dropped keep their older values as retained rows (`is_current_release = false`). `scorecard_data_year` is a legacy hand-typed label. Periods come per field from `scorecard_field_provenance` (see [History and serving](#history-and-serving)).
- **`scorecard_history`**, **`scorecard_releases`**, **`scorecard_field_provenance`** and **`scorecard_designations`**: immutable per-release observations, release registrations, per-column periods and dated designation flags. All are public-read.
- **`institution_directory`**: loaded by a separate `load_directory.py` run with its own identity checks and `scorecard_data_year` label. Its vintage can differ from the summary's current release (see [Release validation](#release-validation)).
- **`cds_documents.ipeds_id`**: populated for nearly all manifest rows. The rest are mostly non-Title-IV or non-school rows. Slug aliases are reconciled through `institution_slug_crosswalk` (see "Slug aliases" below).
- **`cds_scorecard` view**. One row per CDS document with the Scorecard outcome slice attached, plus `release_id`, `is_current_release` and `current_release_id`. A null Scorecard side means the document did not join to a Scorecard row. Check both the document’s IPEDS ID and coverage in the summary. A null value in a matched row means the federal file had no value, as with PBI and HSI in November 2026.
- **`school_merit_profile`**: joins latest primary Section H CDS merit/need-aid facts to selected Scorecard affordability and outcome fields.

Row counts change with every refresh. See [/coverage](https://www.quadfile.org/coverage) for current numbers.

## Files

- [`backfill_ipeds_ids.py`](./backfill_ipeds_ids.py) — one-shot fill of `cds_documents.ipeds_id` for rows inserted before the migration shipped. New rows pick up `ipeds_id` automatically via the archive edge functions (`_shared/archive.ts` reads it off `SchoolInput`).
- [`refresh_summary.py`](./refresh_summary.py) — validated per-release load of `scorecard_summary`, `scorecard_history`, `scorecard_releases` and `scorecard_field_provenance` from the Scorecard Most-Recent Institution CSV. Schema-drift guard fails on renamed columns. Per-row dedup prevents `ON CONFLICT` failures. A school a release drops keeps its row, marked `is_current_release = false`.
- [`probe_releases.py`](./probe_releases.py) — read-only check of the federal data page against `scorecard_releases`. It runs weekly on the owned host ([`host/`](./host/), station `scorecard_release_probe`). The `scorecard-release-probe.yml` workflow is manual dispatch only.
- [`research_snapshot.py`](./research_snapshot.py) — optional offline Parquet copy of every federal column (see [History and serving](#history-and-serving)).
- [`load_directory.py`](./load_directory.py) — PRD 015 M1. Refreshes `institution_directory` and `institution_slug_crosswalk` from a Scorecard institution CSV in its own run (step 4 of [First-time setup](#first-time-setup)). Before slug assignment or any database connection, the shared finder identity guard verifies every `schools.yaml` UNITID against the incoming official name/domain and fails closed on mismatches. It reserves every reviewed `retired_aliases` slug during assignment, refuses collisions with canonical `schools.yaml` claims, and prevents generated non-primary aliases from taking a retired slug. It then applies the MVP in-scope filter (active, undergraduate-serving, two-or-four-year, degree-granting), preserves verified `schools.yaml` slugs, and generates deterministic slugs for Scorecard-only rows with collision resolution `state → city → ipeds_id`. When given the immediately previous release via `--previous-csv`, it stabilizes one-release `PREDDEG 2/3/4 → 1` regressions only when current `HIGHDEG` still confirms an associate-or-higher award. Apply runs print the live scope delta, mark rows absent from the new Scorecard vintage out of scope, refresh `refreshed_at`, and rebuild `institution_cds_coverage`. Writes a refresh summary to `scratch/scorecard/directory-refresh-<year>.json`.
- [`test_load_directory.py`](./test_load_directory.py) — unit tests for the loader's pure functions (slug determinism, collision tiers, schools.yaml preservation, in-scope filter, UNITID normalization, crosswalk construction).
- [`build_waitlist_recipe.py`](./build_waitlist_recipe.py) — rebuilds `web/src/lib/waitlist-recipe-data.ts` from public PostgREST (`school_browser_rows` C2 counts joined by IPEDS id to `institution_directory` and `scorecard_summary`). Keeps rows with at least one wait-list count, excludes rows whose counts are internally impossible (listed in the file header), and needs only `SUPABASE_ANON_KEY` or `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Selection rules are in the script docstring.
- [`build_alignment_gap_recipe.py`](./build_alignment_gap_recipe.py) — rebuilds `web/src/lib/alignment-gap-recipe-data.ts` from public PostgREST. Panel B is `scorecard_summary` × `institution_directory` × `school_browser_rows` SAT midpoints. Panel A is `school_merit_profile` CDS H2A × Scorecard endowment and `school_browser_rows` enrollment, keeping published `$0` grants. Requires `SUPABASE_URL` and `SUPABASE_ANON_KEY`. The recipe page at `/recipes/alignment-gap` reads the generated TypeScript; it does not query live at request time.

## History and serving

`scorecard_history` stores the curated observations and calculator link for
each (ipeds_id, release_id). Join to `scorecard_field_provenance` on release
and column. Dates identify releases. Each measure has its own period.
March 2026 is a historical registration with limited validation, as recorded
in `scorecard_releases`. The database rejects edits, deletes and truncation.

The history migration (`20261219120000_scorecard_history.sql`) must be in place
before the loader runs. A load refuses to replace a current release whose
history is missing or differs from the serving rows. To bootstrap existing
releases call `backfill_history(cursor, directory)` inside one admin transaction
for each registered ZIP and dictionary pair. It checks both archive hashes
and the uncompressed CSV hash. A repeat checks every stored value. A mismatch
aborts. Normal loads compare the outgoing current rows against history, save
and verify the new snapshot, and update the serving table in one transaction.

`scorecard_summary` retains the original API and the incoming nulls. Use
`scorecard_designations` for current institutions when a dated historical
designation is appropriate. Always show `designation_release_id` alongside
the flags. For the reviewed November 2026 file only, the view can return
June 2026 flags and `is_historical=true`. A missing flag is unknown.
No borrowing is permitted for other releases, earnings, prices or debt.

The loader reports new and removed federal columns against the previous file.
For offline analysis install DuckDB in an isolated environment and run
`python -m tools.scorecard.research_snapshot OUTPUT_DIRECTORY ARCHIVE.zip`.
This preserves all federal columns as text, including identifiers and
suppression codes. Keep these optional Parquet files outside the repository.

## Release validation

`refresh_summary.py` refuses a release unless these pass (details in
[PRD 050](../../docs/prd/050-scorecard-field-provenance.md)):

1. every populated column has a period parsed from this release's dictionary, with explicit review for unavailable fields,
2. dates match, labels agree with values and coverage passes the checks below,
3. average net price matches its income brackets,
4. every value is explained by the federal merged file the dictionary names,
5. every stored value reads back equal to the CSV, or the load rolls back.

With a previous release, the loader reports losses and gains by stored
column among returning institutions. A drop of at least 10% in net coverage
blocks a field with 100 or more previously known values. Losing at least
half the previously known observations blocks any field even when new
observations offset that loss. Zero and false are known values.

The November 2, 2026 files report PBI and HSI as NA throughout. The default
load stops. For a reviewed transition from June 10, the explicit option
`--accept-november-2026-designation-loss` requires the reviewed CSV and
dictionary hashes, wholly unavailable fields and exactly 5,801 losses for
each. It stores null values and unverified periods with empty labels.
A null says nothing about an institution's designation. The check that the
baseline matches the live release by date and hashes still applies. The
current November 2 release was loaded this way, so
[`scorecard_designations`](#history-and-serving) serves dated PBI and HSI flags
for current-release institutions. If neither flag has a matching observation,
`designation_release_id` and `is_historical` are null. For retained schools,
query `scorecard_history` by UNITID and release. The directory import has its own identity checks and can
remain blocked, so run and verify step 4 of
[First-time setup](#first-time-setup) separately.

The per-column config is [`columns.py`](./columns.py), the dictionary parser
[`dictionary.py`](./dictionary.py) and the checks [`validate.py`](./validate.py).
A new cohort-map phrase fails check 1 until it has a parser and a test.
`--apply` needs `psycopg[binary]` and `SCORECARD_ADMIN_DATABASE_URL` (a direct
or session-mode PostgreSQL URI), so the load is one transaction. **Never put the
password in the URL:** the loader refuses it. Set `PGPASSWORD` instead:

```bash
export SCORECARD_ADMIN_DATABASE_URL='postgresql://USER@HOST:5432/postgres'
read -rs PGPASSWORD && export PGPASSWORD
```

After the writes, and in the same transaction, `--apply` asserts the inventory
(total = this release's rows + retained rows; current = this release's rows; no
null `release_id`; retained rows name a registered release) and rolls back on
any mismatch. Keep the loaded
CSV and dictionary together in one directory: the next load passes it as
`--previous-release`.

### Running the same load again

Repeating a successful `--apply` (same files and flags) is safe: the loader finds
the release already current, compares the release rows, provenance, stored values
and inventory with what it would write, and exits 0 without writing to the
database. Different files or flags under the same release date are refused.

### After a load

A load can turn a current row into a retained one. Migration
`20261214000000_scorecard_retained_row_readers.sql` must be applied before the
first load. After any load:

1. `select public.refresh_site_stats_cache();` (service role).
2. Rebuild school trend rows (`tools/trends/README.md`). The school page and the
   API's trends block already leave a dropped school's Scorecard points out as
   they read; only the stored `school_trend_years` rows wait for this.
3. Refresh the browser projection, so a dropped school's Scorecard values leave
   `school_browser_rows`.
4. `python tools/ops/revalidate_pages.py --all`.

### Orphan files in the archive

The dictionary and CSV zip are uploaded to `scorecard-archive` before the
database transaction starts, so a committed release never points at a missing
file. If the database write then fails, the objects stay with nothing
referencing them. They are named by SHA-256, so a retry uploads the same key
again, which is harmless. Do not delete them when a load fails. Any later
cleaner must first check the archive paths committed in `scorecard_releases`,
and must not run during a load.

### The first load: registering the March 2026 release

Production's rows came from the March 23, 2026 release. Schools in it that June
10 dropped are kept, so the first load names it too, in place of
`--previous-release`:

```bash
  --retained-release scratch/scorecard-reconciliation/march
```

The directory holds `Most-Recent-Cohorts-Institution_03232026.zip` (SHA-256
`7339f051879e8481b101d2c6fc90b3cf957593bf71f8f9a14fef513e88821e2d`) and that
release's dictionary, from
`https://web.archive.org/web/20260505033859id_/https://collegescorecard.ed.gov/files/CollegeScorecardDataDictionary.xlsx`
(SHA-256 `e24c19479917bcf28101271db25d20bb524d481a1b58a1e3b73de91aa36f592c`).
It is recorded as a historical registration, not a validated load. Later loads
do not pass this flag; rows already retained stay as they are.

## Migrations

Apply in order — the third depends on the first via `cds_manifest.ipeds_id`, and the fourth was added during initial load to adapt to the March 2026 Scorecard data dictionary.

| Migration | What it does |
|---|---|
| `20260420170000_ipeds_id.sql` | Adds `ipeds_id text` to `cds_documents`, indexes it, recreates the `cds_manifest` view to expose it. Header comment warns future authors that `cds_scorecard` now depends on `cds_manifest`. |
| `20260420170100_scorecard_summary.sql` | Creates `scorecard_summary` (43 columns, PK on `ipeds_id`, RLS-gated public read). |
| `20260420170200_cds_scorecard_view.sql` | Creates the joined `cds_scorecard` view with `WITH (security_invoker = true)`. |
| `20260420180000_scorecard_pell_remap.sql` | Drops `median_debt_non_pell` and `grad_rate_non_pell` (Scorecard removed the underlying CSV columns between the V2 plan and the March 2026 release). Recreates `cds_scorecard` without those fields. |
| `20260429113212_institution_directory.sql` | PRD 015 M1. Adds `institution_directory` (one row per Title-IV institution, with `in_scope` flag) and `institution_slug_crosswalk` (every alias for an institution → its canonical `school_id`). RLS-gated public read. Populated by `load_directory.py`. |
| `20260503120000_school_merit_profile.sql` | PRD 018. Creates `school_merit_profile`, latest primary 2024-25+ Section H CDS merit/need-aid facts plus selected Scorecard affordability/outcome fields. |
| `20261213000000_scorecard_field_provenance.sql` | PRD 050. `scorecard_releases`, `scorecard_field_provenance`, the private `scorecard-archive` bucket, and `release_id`, `is_current_release` and `npc_url` on `scorecard_summary`. |
| `20261214000000_scorecard_retained_row_readers.sql` | PRD 050. `site_stats_cache` counts current rows only. `cds_scorecard` and `school_merit_profile` gain `release_id`, `is_current_release` and `current_release_id`. |
| `20261214120000_scorecard_release_probe_station.sql` | Registers the weekly `scorecard_release_probe` board station and adds `release_id` to `scorecard_load` heartbeats. |
| `20261219120000_scorecard_history.sql` | Immutable `scorecard_history` (one row per institution and release) and the `scorecard_designations` view. |

## First-time setup

Already done in production. For re-setup elsewhere:

```bash
# 1. Apply migrations. Migrations reach production only from a fresh `main`
#    checkout after the PR merges; never from a feature branch and never by
#    pasting SQL into the Supabase SQL editor (that bypasses migration history).
git switch main && git pull --ff-only
supabase db push --linked

# 2. Backfill ipeds_id on existing cds_documents rows
#    Review the generated SQL first (default mode only prints it):
mkdir -p scratch/scorecard
python tools/scorecard/backfill_ipeds_ids.py > scratch/scorecard/backfill.sql
head -20 scratch/scorecard/backfill.sql       # sanity check
# Then write through the service-role client:
python tools/scorecard/backfill_ipeds_ids.py --apply

# 3. Load the Scorecard release (PRD 050). Needs the dated CSV zip, the data
#    dictionary shipped with it and the raw-data zip with the MERGED files.
#    Set SCORECARD_DATA_YEAR to the reviewed compatibility label for this file.
#    The dry run checks local inputs without writing to the database.
python tools/scorecard/refresh_summary.py \
  --csv ~/Downloads/Most-Recent-Cohorts-Institution_MMDDYYYY.zip \
  --release-date YYYY-MM-DD \
  --dictionary ~/Downloads/CollegeScorecardDataDictionary.xlsx \
  --merged-zip ~/Downloads/College_Scorecard_Raw_Data_MMDDYYYY.zip \
  --previous-release scratch/scorecard/previous \
  --data-year "${SCORECARD_DATA_YEAR:?set the reviewed label}" --dry-run
# Then run the same command with --apply instead of --dry-run, adding
# --merged-url <where the raw data zip was downloaded from> (and --csv-zip-url).
# --apply needs the CSV release .zip, not the unzipped file.
# Omit --previous-release only for the first load through this loader. That first
# load also needs --retained-release (below), or it rolls back on a null release_id.
# The directory must hold the CSV (or its zip) and dictionary that were loaded:
# --apply compares csv_sha256 and dictionary_sha256 with the current release.

# 4. Refresh the institution directory from the exact same CSV and vintage.
# Parse locally first, then audit the production delta without writing.
python tools/scorecard/load_directory.py \
  --csv scratch/scorecard/current/Most-Recent-Cohorts-Institution.csv \
  --previous-csv scratch/scorecard/previous/Most-Recent-Cohorts-Institution.csv \
  --data-year "${SCORECARD_DATA_YEAR:?set the reviewed label}"
python tools/scorecard/load_directory.py \
  --csv scratch/scorecard/current/Most-Recent-Cohorts-Institution.csv \
  --previous-csv scratch/scorecard/previous/Most-Recent-Cohorts-Institution.csv \
  --data-year "${SCORECARD_DATA_YEAR:?set the reviewed label}" --audit-live
python tools/scorecard/load_directory.py \
  --csv scratch/scorecard/current/Most-Recent-Cohorts-Institution.csv \
  --previous-csv scratch/scorecard/previous/Most-Recent-Cohorts-Institution.csv \
  --data-year "${SCORECARD_DATA_YEAR:?set the reviewed label}" --apply
```

## Release refresh

Scorecard publishes several Most-Recent-Cohorts bundles a year (March 23, June 10 and November 2 in 2026). The weekly probe flags a new one. Plan steps 3 and 4 separately. Review the directory audit and the impact on public school IDs before authorizing a directory change. Refreshing only `scorecard_summary` leaves search and coverage backed by the prior directory vintage.

`load_directory.py --apply` treats the incoming institution file as the complete vintage. Before writing, it prints the number and largest examples of schools entering and leaving public scope and records the full delta in the refresh summary JSON. Existing UNITIDs absent from the incoming file are retained for stable aliases but marked `missing_from_current_scorecard`, which hides them from public coverage/search. As a truncated-file guard, apply aborts if more than 250 existing UNITIDs are missing; raise `--max-missing` only after verifying the release is complete. The loader refreshes `institution_cds_coverage` after all directory writes, so corrected scope is visible immediately rather than waiting for the hourly projection refresh.

Always retain the prior complete institution CSV for the next directory run and pass it as `--previous-csv`. This is a narrow release-stability guard: if current `PREDDEG` falls from 2/3/4 to 1 while current `HIGHDEG` still says the institution awards an associate-or-higher degree, directory scope keeps the prior classification. The full affected list is written to the refresh JSON for review. Current closure, enrollment, institution-level, and highest-degree signals still win, and no regression is stabilized when the prior file is omitted.

The schema-drift guard fires loudly on any renamed/removed column, so the first symptom of a Scorecard schema change is a clean error from `refresh_summary.py` listing exactly which CSV columns are missing. When that happens:

1. Look the missing column up in the latest [data dictionary](https://collegescorecard.ed.gov/files/CollegeScorecardDataDictionary.xlsx) — Scorecard publishes a deprecation note for renames.
2. Update the column's source variables in `columns.py`.
3. If a column has no replacement, stop for review. Check whether the field is absent or unavailable in this release. Preserve the public contract and historical values. The November 2026 designation exception is limited to that reviewed file.

Then expire the cached school pages, which otherwise keep the old numbers for
up to 7 days (needs `QUADFILE_REVALIDATE_URL` and `REVALIDATE_SECRET`):

```bash
python tools/ops/revalidate_pages.py --all
```

## Querying the data

```bash
ANON="${SUPABASE_ANON_KEY:?set the public anon key}"

# Archived documents ordered by current Scorecard earnings. Schools can repeat.
curl "https://api.quadfile.org/rest/v1/cds_scorecard?is_current_release=eq.true&select=school_name,cds_year,release_id,earnings_10yr_median,graduation_rate_6yr,avg_net_price&earnings_10yr_median=not.is.null&extraction_status=eq.extracted&order=earnings_10yr_median.desc&limit=25" \
  -H "apikey: $ANON" -H "Authorization: Bearer $ANON"

# Net price by income bracket for one school
curl "https://api.quadfile.org/rest/v1/cds_scorecard?school_id=eq.harvard&select=school_name,release_id,is_current_release,net_price_0_30k,net_price_30k_48k,net_price_48k_75k,net_price_75k_110k,net_price_110k_plus&limit=1" \
  -H "apikey: $ANON" -H "Authorization: Bearer $ANON"

# Full summary for one institution by UNITID
curl "https://api.quadfile.org/rest/v1/scorecard_summary?ipeds_id=eq.166027&select=*" \
  -H "apikey: $ANON" -H "Authorization: Bearer $ANON"

# Latest CDS merit/need-aid profile plus Scorecard context
curl "https://api.quadfile.org/rest/v1/school_merit_profile?school_id=eq.yale&select=school_name,canonical_year,release_id,is_current_release,merit_profile_quality,avg_non_need_grant_first_year_ft,avg_net_price,earnings_10yr_median" \
  -H "apikey: $ANON" -H "Authorization: Bearer $ANON"
```

`cds_year` in `cds_scorecard` is the canonical CDS year for the document. The Scorecard values attached to every CDS year come from one release (`release_id`), and each measure covers its own period. Read periods from `scorecard_field_provenance` using both `release_id` and `column_name`. The legacy `scorecard_data_year` label does not describe them.

## Slug aliases

`cds_documents.school_id` slugs that differ from the canonical `schools.yaml`
id (for example IPEDS long-name variants) are handled by
`institution_slug_crosswalk` (PRD 015), populated by `load_directory.py`, and
by the finder identity guard (`tools/finder/identity_guard.py`) and redirect
guard (`tools/finder/school_redirect_guard.py`). If `ipeds_id` is NULL on a
document, check that the slug exists in `schools.yaml` (or as a
`retired_aliases` entry) and re-run `backfill_ipeds_ids.py`. It is idempotent
and only touches still-NULL rows.

## Schema-drift events (the running log)

Capture each Scorecard schema-rename event here so future-us doesn't relitigate:

- **2026-04-20 (March 2026 dictionary)**: Initial load. Three columns from the V2 plan turned out to be renamed or removed in the current dictionary:
  - `GRAD_DEBT_MDN_PELL` → renamed to `PELL_DEBT_MDN`. Remap-only; column kept in our table.
  - `GRAD_DEBT_MDN_NOPELL` → removed. Column dropped from `scorecard_summary` and `cds_scorecard` in `20260420180000_scorecard_pell_remap.sql`.
  - `C150_4_NONPELL` → removed (split into `C150_4_LOANNOPELL` + `C150_4_NOLOANNOPELL`, no clean weighted-average synthesis without per-cohort weights). Column dropped same migration.

## Requirements

```bash
pip install pandas supabase python-dotenv pyyaml 'psycopg[binary]'
```

`.env` at repo root (`load_directory.py` also accepts `--search-nicknames`, `--identity-exceptions` and `--summary-out`; run it with `--help`):

```
SUPABASE_URL=https://<project-ref>.supabase.co   # the project origin: a credentialed call must not depend on a redirect from the custom API host
SUPABASE_SERVICE_ROLE_KEY=...   # for --apply paths only; never check in
```
