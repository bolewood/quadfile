# IPEDS coverage layer

PRD 021 adds a federal NCES/IPEDS baseline for schools that do not publish a
Common Data Set and for CDS schools where a source-labeled federal context row
is useful. The public UI reads curated facts, not raw IPEDS JSON.

Loaded collections run from 2004-05 through 2024-25 (June 2026 backfill). The
newest is the 2024-25 provisional release of March 2026. Current public facts
are served through `ipeds_current_facts`, a stable view backed by the
materialized `ipeds_current_facts_cache`. A school's current facts can come
from different releases and data years, so readers show each fact's own year
(see [Public defaults](#public-defaults)). Historical analysis should query
`ipeds_facts` with `ipeds_id`, `field_key`, and a bounded `data_year` range.

### Baseline labels and release checks

Keep the compatibility keys `federal_loan_rate` and `federal_loan_average`
bound to SFA `LOAN_P` and `LOAN_A`. These include private and institutional
student loans and exclude parent loans. Federal-only `FLOAN_*` would require
separate keys. `doctor_degrees_awarded` counts research and scholarship
awards (`DOCDEGRS`), excluding professional practice and other doctorates.

The web reader applies `ipeds-baseline.ts` after the raw cache, including
for the school facts API and MCP. Direct database views reflect stored rows.
Before retiring the temporary guards, compare each UNITID and variable in
the [NCES complete files](https://nces.ed.gov/ipeds/datacenter/DataFiles.aspx)
with the same collection's Access projection and public selection.

The reader and projection interpret item flags even when the label is
missing. The ADM2024, SFA2324, EF2024D and COST1_2024 dictionaries list
J (logical), K (ratio adjustment), L (group median), N (nearest neighbor)
and P (carry forward). An implied zero (Z) keeps its numeric value.
An item label alone does not establish imputation.

- Provisional ADM2024, UNITID 230995. If the X column itself is absent,
  only the six verified SAT reading and math percentiles have a carry-forward
  fallback. An explicit flag takes precedence.
- Final 2023–24. Compare the original and revised CSV members in
  `ADM2023.zip` and `DRVGR2023.zip`. In ADM, 215442 has eleven
  not-applicable items and 496803 has revised ENRLT and ENRLFT.
  In DRVGR, TRRTTOT is blank for 206589 and 141237. For 485546 the
  three GBA rates are blank and GRRTTOT is revised. The guard masks
  only superseded numbers. Revised numbers require a verified projection.

Preview changes separately before any load. Preserve original releases.
Check that a skipped blank cannot leave the old number selected as final,
that zeros survive, and that unrelated rows and suppressions are unchanged.
Verify both stored and current views before removing any guard. Reverting
the reader alone restores the prior presentation without modifying records.

Install the IPEDS tool dependencies before downloading or applying a release:

```bash
python3 -m pip install -r tools/ipeds/requirements.txt
```

## Local finance preview

[PRD 056](../../docs/prd/056-institutional-finance-scorecard.md) covers a
standalone finance page linked from eligible school overviews. This
pilot covers 169 private nonprofits from FY2019 through FY2024. Of the
360 schools screened, 180 file F1A, two have neither form, three public
institutions use F2 and six private institutions fail the campus scope
check. The roster contains 1,010 school-years. Linfield starts in FY2022
and Palm Beach Atlantic in FY2020 because earlier federal records place
them in multi-campus organizations. Never bridge these gaps.

Use the Python requirements above and the standard [web setup](../../web/README.md).
Put the 36 original [NCES IPEDS files](https://nces.ed.gov/ipeds/datacenter/DataFiles.aspx)
listed in [finance_sources.sha256](finance_sources.sha256) in a directory and
set `IPEDS_FINANCE_SOURCE_DIR` to its absolute path. NCES may replace ZIPs at
the same URL. Stop on a digest mismatch. Keep the original reviewed files.

FY2019–22 use the older Data Center URL. FY2023–24 use Complete Data Files
for Finance, FLAGS, the directory and all three dictionaries together. To retrieve
these public inputs into an empty directory from the repository root, run

```sh
set -e
mkdir -p "${IPEDS_FINANCE_SOURCE_DIR:?}"
while read -r hash file; do
  case "$file" in
    F1819_*|F1920_*|F2021_*|F2122_*|FLAGS2019*|HD2019*|FLAGS202[012]*|HD202[012]*) path=datacenter/data ;;
    *) path=complete-data-files ;;
  esac
  curl -fsSL "https://nces.ed.gov/ipeds/$path/$file" -o "$IPEDS_FINANCE_SOURCE_DIR/$file"
done < tools/ipeds/finance_sources.sha256
(cd "$IPEDS_FINANCE_SOURCE_DIR" && sha256sum -c -) < tools/ipeds/finance_sources.sha256
```

Then run

```sh
python3 -m unittest tools.ipeds.test_finance_f2 tools.ipeds.test_finance_peers
python3 -m tools.ipeds.finance_preview "$IPEDS_FINANCE_SOURCE_DIR"
cd web
npm test -- finance
FINANCE_PREVIEW=1 npm run dev -- --hostname 127.0.0.1
```

Open `/schools/georgetown` and follow the finance link. On
`/schools/georgetown/finances`, removing investment return changes revenue
minus expenses from −$34,570,000 to +$72,384,000 in FY2022 and from
+$67,363,000 to −$94,293,000 in FY2023. The provisional FY2024
comparison is +$268,692,000 to −$111,677,000. Check that expenses and the full
net asset bridge stay fixed. Compare the selected CSV against the record
and flags in the source ZIPs. Try Stanford’s August year-end, Pomona’s
negative FY2022 revenue and a school outside the cohort. Restart without
the switch to check the links disappear and the routes return 404.

The generator checks the source pins, entity, fiscal periods and signed
identities. It writes one file per school in the ignored `web/.finance-preview/`
directory. Compare with `diff -qr web/.finance-preview web/src/data/finance`
from the repository root. Both readers use only the committed files. The
generator requires no database load or production credentials. The app
still needs its usual school data connection or local fixtures.

### Refresh the finance pilot

The [monthly probe](../../.github/workflows/ipeds-release-probe.yml) runs
on the fifth at 15:24 UTC. Its separate finance job has read-only repository
access and runs even when the Access check is not due. It checks individual
F2, FLAGS and directory files, their dictionaries and monthly CPI-U values.
It can prepare a review package. It cannot open a PR or publish data.

Use a clean disposable checkout of main. For an offline run, put the ZIPs
and the [CPIAUCNS CSV](https://fred.stlouisfed.org/graph/fredgraph.csv?id=CPIAUCNS)
named `cpi.csv` together. For a public source check, add `--fetch` and use
an empty input directory. Keep both directories outside Git. The command
writes proposed changes to the checkout only after validation.

```sh
set -e
out=$(mktemp -d)
python -m tools.ipeds.finance_refresh "$IPEDS_FINANCE_SOURCE_DIR" --evidence "$out"
tools/ipeds/finance_review.sh "$out"
```

An unchanged run must reproduce the reviewed files exactly. Stop on a
failure. Check the missing or conflicting source, identity, period or
withdrawal before proposing a change. Keep the approved version in service.
The baseline includes 1,010 filings at 169 schools. Only the four documented
multi-campus years may be absent. Recheck their federal flags on revisions.

For a change, inspect the **finance-review** artifact. Check the base commit,
source hashes and release labels, then reproduce the patch independently.
Read the full `summary.json` for historical differences, peer exclusions,
and exceptions beyond the short Markdown tables. Check the CPI months in
`finance_cpi.csv` against the download. A change outside
the pilot can affect its peer figures. Allow changes only to the source pins,
CPI file, affected school JSON files and generated digest manifest. Reject
roster changes, dropped holds or edits to unrelated files.

Use one maintainer-reviewed PR from `chore/ipeds-finance` into `main`.
An identical pending proposal produces no new patch. Check for an existing
PR before opening one and reconcile changed inputs there. Never reopen
a rejected proposal automatically. In a fresh checkout of the exact base,
run `git apply --check "$out/refresh.patch"` before applying with
`git apply --index "$out/refresh.patch"`. Stop on drift. Run the pinned
finance tests, verify another rebuild proposes nothing and check the reader
and downloads before approval. Use `review.md` for the PR description.

### Reading the comparison

Use Stanford to compare fiscal years ending in August. Its size band has
only two eligible return peers in FY2023. Choosing all eligible private
nonprofits gives 25. Distributions pool full years across closing months.
Each table and selected-year CSV lists exclusions alphabetically.
Each filer counts once under its first failed rule.
Sum those counts and the eligible count to recover the release population.
Rebuild the pool from the same ZIPs with `finance_peers.py`. The preview
schools never define the pool. Year-end dollar values remain nominal.
Georgetown grew 2.77% from June 2022 to June 2023 but lost 0.19% in
purchasing power. The 30 monthly [BLS CPI-U observations](https://fred.stlouisfed.org/series/CPIAUCNS)
for May through September 2019–24 are pinned in [finance_cpi.csv](finance_cpi.csv).
Copy the FRED CSV to `cpi.csv` beside the ZIPs to run the optional index check.
A break or missing month withholds real growth.
Check June and August in the [BLS unadjusted series](https://www.bls.gov/regions/mid-atlantic/data/consumerpriceindexhistorical_us_table.htm).
The [FRED CSV](https://fred.stlouisfed.org/graph/fredgraph.csv?id=CPIAUCNS) through November 2026 had SHA-256
`f6db628852b6dc4cb4a7b5c881ccaba61f2ea12edbf7fb16df564b3017be4876`.
New observations change that file’s digest. The preview makes no live request.

FY2019–22 use final files. The FY2019 form provides endowment balances
without the four movement lines. Keep the close and leave the components
unavailable. A positive F2H03C holds the movement bridge and distribution
ratio pending sign review. Do not replace it with its absolute value.
Boston University and Washington University in St Louis have FY2020
openings below their FY2019 closes. Keep both balances and omit growth
across each break. [FY2024](https://nces.ed.gov/ipeds/complete-data-files/F2324_F2.zip)
is provisional. Use the flags from each exact member.

FY2022 uses the December 2024 final release. FY2023 uses
[f2223_f2_rv.csv](https://nces.ed.gov/ipeds/complete-data-files/F2223_F2.zip),
including its own item flags. The [dictionary](https://nces.ed.gov/ipeds/complete-data-files/F2223_F2_Dict.zip)
calls the workbook final/revised but labels this member provisional, January
2026. Preserve both statements. A cross-check against [2023–24 final Access](https://nces.ed.gov/ipeds/use-the-data/download-access-database)
matched all 170 non-ID values per row for 1,766 filers. Access lacks the item
flags. Among the 48 fields used here, revision changed 280 amounts at 42
institutions and 18 flags at five. Santa Clara's student services and other
expenses now use $79,695,000 and a reported $0. The total stays fixed.

The separate public F1A form stays outside this preview. In the
[revised FY2023 F1A file](https://nces.ed.gov/ipeds/complete-data-files/F2223_F1A.zip),
Georgia State's F1D01 less F1B25 equals Perimeter's F1B25. On expenses,
F1D02 less F1C191 is $150,078,614 while Perimeter's F1C191 is $144,952,012.
The $5,126,602 difference remains unresolved. Do not infer campus shares.

The [provisional FY2024 F1A file](https://nces.ed.gov/ipeds/complete-data-files/F2324_F1A.zip)
reconciles both totals for this pair. Perimeter accounts for the
$147,221,555 revenue and $153,469,694 expense differences that year.
That check cannot clear FY2023. For a September close, Troy University
(102368) reports $90,870,578 of state appropriations (F1B11) and
$341,161,856 of net position (F1A06 + F1A19 − F1A13 − F1A20).
Check against the [F1A dictionary](https://nces.ed.gov/ipeds/complete-data-files/F2324_F1A_Dict.zip).
Part H can include affiliated foundations outside this balance sheet.

### Rebuild, withdraw or roll back the local preview

1. Stop the preview. Retain the current revision, ZIPs, digest and snapshot
   privately. Record active holds in `WITHDRAWALS` in `finance_preview.py`
   as `{finance_zip_sha256: {unitid: {field: reason}}}` with string keys and
   a reader-safe reason. A temporary `build(..., withdrawals=...)` adds to
   these holds for a rehearsal only. A changed ZIP requires fresh review.
2. Review the scope. Hold each affected field, including repeated amounts
   such as D16/B01 and any affected adjacent opening/close. This suppresses
   observations, not source access or inference by subtraction. Disable the
   preview entirely if the source itself must be restricted.
3. Regenerate twice and compare the per-file checksums. Review differences
   from the committed files for all schools, including peer denominators,
   growth, and unaffected exhibits. After review, run
   `python3 -m tools.ipeds.finance_preview "$IPEDS_FINANCE_SOURCE_DIR" --release`
   in the checkout. This updates files and pins locally. Inspect the entire
   diff before proposing publication. Stop on unexpected changes.
4. Restart locally. Use a new browser context to check the hub, direct page,
   exact tables and CSV in both modes. With a missing or mismatched snapshot,
   expect no finance link, a working school page and a 404 on the finance URL.
   Previously open tabs and saved files cannot be recalled.
5. To roll back, restore a reviewed revision and its matching files **with
   every current withdrawal retained**. Rebuild and repeat the checks. If
   there is no safe snapshot, keep the switch off.

### Reader pilot

The [server reader](../../web/src/lib/finance-reviewed.ts) reads only the
[school file](../../web/src/data/finance) named by a slug in the
[generated SHA-256 manifest](../../web/src/lib/finance-pilot-digests.ts).
A failed digest check closes that page. Keep drafts and ZIPs out of Git.

In `web`, run `npm test -- finance school-hub-almanac` for offline checks.
For the linked experience, use the standard web setup with
`npm run build` and `npm start`.
Start at `/schools/georgetown` and follow the dated Finances link to
`/schools/georgetown/finances`. Check both overview links and
no-store headers on HTML and Flight. The overview needs the normal
school data connection or a local fixture. The snapshot alone cannot
exercise the shared school layout. For a school outside the pilot, expect
no link and a 404 on the finance page. Vercel Preview intentionally has
the same behavior for all schools. The CDS API stays unchanged.

**Search eligibility, December 28, 2026.** In production, check both normal
and crawler HTML for the self-canonical and absence of indexing or following
blocks in metadata and response headers. Confirm that `robots.txt` permits
crawling. Compare the finance URLs in `/sitemap.xml` with the 169 approved
pages, one entry per eligible school. Exclude aliases, missing or unverified
files and disabled routes. Check that development previews remain noindex
and absent from the sitemap. Verify that the public article and overview
link retain provisional labels without Preview wording. Search engines
decide whether and when to index an eligible URL.

**Release scope.** The December 28 decision extends the original pilot’s
five-reader and hosted recovery exceptions to these 149 additional schools
only. Neither exercise was performed for this expansion. All other checks
still apply. Before further expansion, complete both exercises and obtain
separate approval. Check withdrawal on both the overview and finance page.
An overview can retain its link and fiscal
date for seven days or longer if regeneration fails. Keep financial
figures and analysis off the cached overview. A local build or a Vercel
Preview 404 cannot establish hosted recovery.

For a withdrawal, follow the source review above. Check that the
overview, finance and sitemap server traces include every pinned school file.
A single exclusion can change other schools’ peer tables. Check
the same URLs twice with fresh clients, including a restart, both investment
settings, affected peer groups, earlier years and downloaded figures.

To stop serving the pilot, set `FINANCE_PILOT_OFF=1` for a new release or
restore a build with the pilot disabled. Recheck the direct URLs before
resuming. Never restore a snapshot that predates a current hold. Correct
forward with a reviewed build. Older deployment URLs, Git history, open
tabs and saved copies can retain prior figures. The pilot is suitable only
for public information. See the [release gates](../../docs/prd/056-institutional-finance-scorecard.md#release-gates).

## Workflow

Run IPEDS loads from a fresh `main` checkout after the corresponding migrations
have landed and been applied. Feature-branch loads can put production ahead of
the committed schema.

1. Download the official NCES metadata workbook and mapped CSV table ZIPs. The
   downloader writes into `scratch/ipeds/<collection-year>-<release-type>/` and
   creates a `release.json` manifest with normalized release-date metadata and
   source URLs.

```bash
python tools/ipeds/download_release.py
```

Install `mdbtools` for final releases and provisional releases whose mapped
table is available only in the official Access ZIP:

```bash
brew install mdbtools
python tools/ipeds/download_release.py \
  --collection-year 2024-25 \
  --release-type provisional \
  --tables F2324_F2 \
  --access-fallback
```

For preliminary and provisional releases, the downloader prefers data-generator
CSV ZIPs. `--access-fallback` exports mapped tables that return 404 from the CSV
endpoint. Final releases route directly to the official Access database because
the data-generator URL pins `HasRV=0` and can return stale provisional values.
Release-year and optional release-type selection are strict: a request that is
not on the official page exits instead of silently substituting another release.
The generated `release.json` records the actual release, source mode, downloaded
or Access-exported tables, and unresolved tables; unresolved Finance F2 tables
exit nonzero.

Finance Part H final releases may be Access-only. For example:

```bash
python tools/ipeds/download_release.py \
  --collection-year 2023-24 \
  --release-type final \
  --tables F2223_F2
```

The loader reads `release.json` so an Access-exported table keeps the official
Access bundle URL as table provenance rather than the data-generator URL that
returned 404.

2. Dry-run the loader. This parses metadata, reads the ZIPs, projects public
   facts, and writes `scratch/ipeds/ipeds-<year>-<release>-report.json`. Review
   row counts, missing tables, projected fact counts, and any schema-drift notes
   before applying. To check a reload of an already loaded release, see
   [Same-release corrections](#same-release-corrections).

```bash
python tools/ipeds/load_release.py \
  --metadata-xlsx scratch/ipeds/2024-25-provisional/IPEDS202425Tablesdoc.xlsx \
  --data-dir scratch/ipeds/2024-25-provisional \
  --collection-year 2024-25 \
  --data-year 2024 \
  --release-type provisional \
  --release-date 2026-03-01 \
  --release-date-text "March 2026" \
  --metadata-url https://nces.ed.gov/ipeds/tablefiles/tableDocs/IPEDS202425Tablesdoc.xlsx
```

3. After reviewing the report and after the migration has landed/applied from
   `main`, re-run with `--apply`. This requires `SUPABASE_URL`,
   `SUPABASE_SERVICE_ROLE_KEY`, and `IPEDS_ADMIN_DATABASE_URL` in `.env`.
   `IPEDS_ADMIN_DATABASE_URL` must be a direct PostgreSQL or Supavisor
   **session-mode** URI copied from the target project's database connection
   settings. Do not substitute a transaction-mode pooler URI.

```bash
python tools/ipeds/load_release.py ... --apply
```

The loader preflights the administrative session before writing. Normal release
metadata, raw-row, fact, pruning, and supersession writes continue through
PostgREST with the service role. Publication then uses the dedicated database
session, sets a 10-minute statement timeout, refreshes
`ipeds_current_facts_cache`, and finally refreshes browser source-mode flags.
The current-facts cache is required; browser source modes remain best-effort.
The loader prints `applied release ...` only after the required cache refresh
succeeds.

The split is intentional. The cache refresh scans millions of historical facts
and takes about 65–71 seconds in production. PostgREST's service-role requests
inherit the `authenticator` role's 8-second statement timeout, so the ordinary
API path cannot complete this administrative operation. There is no PostgREST
fallback for either post-load refresh: retrying the same known-short path would
only repeat the timeout. If an operator applies rows manually, run these
functions through a direct or session-mode database connection in this order:

```sql
select public.refresh_ipeds_current_facts_cache();
select public.refresh_ipeds_browser_source_modes();
```

### Apply failure and recovery semantics

- Missing, malformed, or unreachable `IPEDS_ADMIN_DATABASE_URL` fails the
  preflight before release writes begin. Connection errors identify the config
  name and safe error class/SQLSTATE only; the URI and password are never
  printed.
- A PostgREST write failure is a data-load failure. The loader does not print
  `release data writes completed` or `applied release`; correct the write error
  and rerun the exact command.
- If the required cache refresh fails after writes, the loader exits 4 and says
  `release data writes completed, but required publication failed`. It does not
  claim success. Correct the administrative session or timeout issue and rerun
  the exact `--apply` command. Upserts, stale-row pruning, release-priority
  checks, and supersession are idempotent at the same release/mapping scope.
- If only `refresh_ipeds_browser_source_modes()` fails, the loader warns after
  confirming that the current-facts cache was published, then completes. Rerun
  the function later through the same administrative session if browser badges
  need recovery.
- The default dry run stays offline. Adding `--compare-live` reads Supabase
  through the service client. Neither dry run requires `IPEDS_ADMIN_DATABASE_URL`.

For a targeted backfill with unchanged source files, you can restrict
projection to one or more display groups. Omit this restriction when
replacing a table source so all dependent fields refresh together.

```bash
python tools/ipeds/load_release.py ... --display-groups Costs --apply
```

Targeted reruns upsert table, column, and valueset metadata only for tables
loaded in that run, and existing release notes are merged. Re-pass
`--release-date-text` from that release's `release.json` on every dry run and
apply; the loader validates manifest provenance rather than accepting a release
type, metadata URL, or date text that contradicts the downloaded data.

## Endowment spike audit

The `Endowment` mapping group covers Finance Part H for all F2 filers: beginning
and ending endowment value, new gifts, investment return, spending distribution,
and other/residual change. `F2H03` is deliberately not mapped because it is the
calculated change `(F2H02 - F2H01)`. Component detail begins in fiscal year 2020.

The `Endowment` group in `mappings.py` and `analyze_endowment.py` are in the
repo; a dry run that loads zero facts means the mapping did not match the
release. Download the current FY2023 final release, then derive every loader provenance value from
the emitted manifest:

```bash
python -m tools.ipeds.download_release \
  --collection-year 2023-24 \
  --release-type final \
  --tables F2223_F2

RELEASE_MANIFEST="$(python3 - <<'PY'
import json
from pathlib import Path
matches = []
for path in Path("scratch/ipeds").glob("2023-24-*/release.json"):
    manifest = json.loads(path.read_text())
    if manifest.get("collection_year") == "2023-24" and manifest.get("release_type") == "final":
        matches.append(path)
if len(matches) != 1:
    raise SystemExit(f"expected one FY2023 final manifest, found {matches}")
print(matches[0])
PY
)"
RELEASE_DIR="$(dirname "$RELEASE_MANIFEST")"
METADATA_URL="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["metadata_url"])' "$RELEASE_MANIFEST")"
METADATA_XLSX="$RELEASE_DIR/$(basename "$METADATA_URL")"
RELEASE_TYPE="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["release_type"])' "$RELEASE_MANIFEST")"
RELEASE_DATE_TEXT="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["release_date_text"])' "$RELEASE_MANIFEST")"

python -m tools.ipeds.load_release \
  --metadata-xlsx "$METADATA_XLSX" \
  --metadata-url "$METADATA_URL" \
  --data-dir "$RELEASE_DIR" \
  --collection-year 2023-24 \
  --data-year 2023 \
  --release-type "$RELEASE_TYPE" \
  --release-date-text "$RELEASE_DATE_TEXT" \
  --display-groups Endowment

python -m tools.ipeds.analyze_endowment \
  --data-dir "$RELEASE_DIR" \
  --unitids 201195,148131,231420,203580,152080 \
  --out scratch/ipeds/endowment-spike-analysis.json
```

The dry-run gate is `F2223_F2` under `source_tables_loaded` and a positive
`facts_by_group.Endowment` count. The analysis report records the corrected five
fixtures, source manifest metadata and SHA-256, FY2023 spending-sign tolerance,
the single accounting identity
`(F2H02 - F2H01) = F2H03A + F2H03B + F2H03C + F2H03D`, draw-rate distribution,
and blank Part H rows. The analyzer fails if `release.json` does not identify
exactly one Finance source, its recorded artifact is missing, or a requested
fixture UNITID is absent. Blank screener-A rows project to no facts; no synthetic
`not_applicable` facts are expected. Draw rate is `abs(F2H03C) / F2H01` with no
small-endowment floor; the volatility note belongs with any consumer of the
metric. The $5 million denominator floor applies only to the future
`other_change_share` metric.

### Phase 1 endowment release cycles

**Status: complete for FY2020 to FY2024** (loaded and reconciled against the
June 2026 College Scorecard file in August 2026; the
`/recipes/endowment-draw-rate` page reads the result). The runbook below is kept
as the repeatable procedure for the next release. Phase 1 has no schema
migration. A Phase 2 `school_endowment_health` view has not been built; when it
is, it is a migration and must be applied from `main` after merge. Never apply
from a feature branch.

For each release: run one complete download, dry-run, review, analysis, and
apply cycle.

| Fiscal year | Collection | F2 table | Selected release | Download option |
|---|---|---|---|---|
| 2020 | 2020-21 | `F1920_F2` | final | — |
| 2021 | 2021-22 | `F2021_F2` | final | — |
| 2022 | 2022-23 | `F2122_F2` | final | — |
| 2023 | 2023-24 | `F2223_F2` | final | direct Access route |
| 2024 | 2024-25 | `F2324_F2` | provisional | `--access-fallback` |

For each row, pass `--collection-year`, `--release-type`, `--tables`, and the
listed download option. Locate that row's `release.json` as above; take its
directory, `release_type`, `release_date_text`, and `metadata_url`; run
`load_release` without `--apply`; review both reports; then rerun the exact same
loader command with `--apply`. Include `--release-date-text` on the apply and on
every later rerun because the date text is required provenance and the loader
validates it against the manifest. Run the sign and identity analysis separately
for every release. FY2020 and FY2021 may have roughly 194 and 184 positive
`F2H03C` rows respectively; those are tolerance bands, so material divergence
triggers investigation rather than an automatic count-based failure.

An apply first upserts the replacement data, then prunes stale raw rows for each
loaded table and stale facts only for the selected mappings. This keeps a
targeted display-group rerun from deleting other mappings that share a source
table, while preventing corrected sources from leaving stale same-release
values behind. A higher-priority or revised same-priority release then marks
matching same-year fields from older releases non-public; selected field keys
come from the mappings, so an all-blank final field cannot fall back to an older
public value. The loader refuses to apply a lower-priority release after a
higher-priority one is present. It also rejects a competing same-priority
revision unless the incoming official release date is strictly newer than every
loaded peer. These read-only guards run before any write. The current-facts
cache publishes last and its refresh is required; the browser source-mode
refresh remains best-effort.

Post-load endowment reconciliation uses the raw College Scorecard institution
file (`Most-Recent-Cohorts-Institution_*.zip`), which carries both `ENDOWBEGIN`
and `ENDOWEND`; `scorecard_summary` persists only `endowment_end` and cannot run
this gate. Join the raw Scorecard rows to a bounded `ipeds_facts` export by
UNITID, scan candidate fiscal years over the full in-scope private-nonprofit
population, document the best alignment, and require at least 99% exact matches.
PostgREST requests must use the Supabase REST endpoint and both auth headers:

```bash
curl "$SUPABASE_URL/rest/v1/ipeds_facts?field_key=in.(endowment_value_begin,endowment_value_end)&data_year=gte.2020&data_year=lte.2024&select=unitid,data_year,field_key,value_numeric" \
  -H "apikey: $SUPABASE_ANON_KEY" \
  -H "Authorization: Bearer $SUPABASE_ANON_KEY"
```

Run the checked-in reconciliation command against the untouched Scorecard CSV
or ZIP. It loads `.env`, uses the anon key in both required headers, paginates
both PostgREST tables, and writes no database data:

```bash
python -m tools.ipeds.reconcile_endowment_scorecard \
  /path/to/Most-Recent-Cohorts-Institution_06102026.zip \
  --min-year 2020 \
  --max-year 2024 \
  --threshold 0.99 \
  --min-reporting-coverage 0.95 \
  --out scratch/ipeds/endowment-scorecard-reconciliation-06102026.json
```

The June 10, 2026 Scorecard file empirically aligns to FY2024. Of 1,110
in-scope private-nonprofit Scorecard rows with both values, 1,079 have a
complete F2 fact pair. Direct UNITID comparison matches 1,060. The remaining 19
are reporting-entity consolidations: 16 exact OPEID6 allocation rollups and two
unique exact beginning-and-ending residual matches reconcile; the Chicago
School remains visible and unreconciled because its Dallas branch has `NA`
Scorecard values. The reporting-entity gate is therefore 1,078/1,079 = 99.907%
(pass). The 31 in-scope rows without a complete F2 pair are reported separately,
not counted as independent F2 reporters, and leave 97.207% population coverage,
above the command's default 95% anti-sparsity floor. All five corrected fixtures
(201195, 148131, 231420, 203580, and 152080) match both values exactly.

The consolidation detail in the JSON report is deliberately auditable. Every
member UNITID, OPEID6, value pair, inclusion flag, and matching method is
listed. The tool never uses fuzzy names, never discards ambiguous residual
matches, and never promotes a Scorecard branch without direct F2 facts into the
reporting-entity denominator.

## Recipe generators

Three scripts regenerate the checked-in data behind public recipes and write into `web/`. The two dataset builders read only public PostgREST resources; the XLSX builder reads the checked-in TypeScript dataset:

| Script | Output |
|---|---|
| `build_pricing_power_recipe.py` (`--out`) | `web/src/lib/pricing-power-recipe-data.ts` for `/recipes/acceptance-vs-yield` |
| `build_pricing_power_starter_xlsx.py` (`--data`, `--out`) | `web/public/recipes/acceptance-vs-yield-starter.xlsx`, built from the TypeScript dataset above (run it second) |
| `build_endowment_draw_rate_recipe.py` (`--min-year`, `--max-year`, `--generated-at`, `--out`) | `web/src/lib/endowment-draw-rate-recipe-data.ts` for `/recipes/endowment-draw-rate` |

## Source discipline

- Metadata comes from the official IPEDS Tablesdoc workbook.
- Table data comes from official IPEDS data-generator CSV ZIPs or, for final and
  Access-only releases, tables exported from the official Access database ZIP.
- Raw rows are preserved in `ipeds_raw_rows`; public products query
  `ipeds_facts`, `ipeds_current_facts`, or `school_facts_unified`.
  `ipeds_current_facts` is a stable view backed by the materialized
  `ipeds_current_facts_cache` serving surface.
- `release_date` is normalized to ISO form. Month-level NCES dates such as
  `March 2026` are stored as the first day of the month with
  `release_date_precision = "month"` in notes.
- Provisional/final status, source table, source variable, imputation status,
  and CDS-definition alignment must stay attached to every public fact.

## Release probe

The monthly GitHub Actions workflow `.github/workflows/ipeds-release-probe.yml`
checks the official NCES Access Database page for the next bundle. It no-ops
until 10 months after the latest loaded provisional Access release date, then
looks for both:

- the final release for the current collection year, and
- the provisional release for the next collection year.

For the `2024-25 provisional` Access release dated `March 2026`, the first
automatic due date is `2027-01-01`. When NCES publishes a matching release, the
workflow opens a GitHub issue with the exact download and dry-run commands.

Manual dry run:

```bash
python tools/ipeds/probe_releases.py --as-of 2027-01-01
```

Manual forced probe before the due date:

```bash
python tools/ipeds/probe_releases.py --force --out-json scratch/ipeds/probe-summary.json
```

Required GitHub Actions secrets:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`

The workflow uses `GITHUB_TOKEN` to create issues and does not mutate IPEDS
tables. Issue creation is idempotent by title:
`ipeds_release_available: <collection_year> <release_type>`.

## Applying a release issue

When the probe opens a release-available issue:

1. Run the suggested `download_release.py` command.
2. Run the suggested `load_release.py` command without `--apply`.
3. Review the generated report under `scratch/ipeds/`.
4. If migrations are needed for schema drift, ship/apply those first from
   `main`.
5. Re-run the same loader command with `--apply`.
6. Expire the cached school pages, which otherwise keep the old numbers for up
   to 7 days: `python tools/ops/revalidate_pages.py --all` (needs
   `COLLEGEDATA_REVALIDATE_URL` and `REVALIDATE_SECRET`).
7. Confirm the probe now sees the release as loaded:

```bash
python tools/ipeds/probe_releases.py --as-of "$(date +%F)"
```

8. Spot-check the public serving view with the public anon key:

```bash
curl "$SUPABASE_URL/rest/v1/school_facts_unified?school_id=eq.goshen-college&select=school_name,field_label,display_value,release_type,collection_year,source_table,source_variable&limit=5" \
  -H "apikey: $SUPABASE_ANON_KEY" \
  -H "Authorization: Bearer $SUPABASE_ANON_KEY"
```

The probe should mark the target release as `loaded`, and school pages should
read the new current facts through `school_facts_unified`.

## Public query performance

`ipeds_facts` is a long-form historical table. Public queries should use the
same keys as the serving indexes:

- Prefer `ipeds_id` over raw `unitid`. `ipeds_id` is the public, zero-padded
  UNITID text key used by `institution_directory`, `school_facts_unified`, and
  the index-backed historical query path.
- Include `field_key` for analytical reads.
- Include `data_year` or a narrow `data_year` range when reading history.
- Use `school_facts_unified` for current school-page display and
  `ipeds_current_facts` for latest-per-school fact reads. Both avoid
  recomputing the latest-release window over the full historical table.

Fast historical example:

```bash
curl "$SUPABASE_URL/rest/v1/ipeds_facts?ipeds_id=eq.110635&field_key=in.(retention_rate_full_time,graduation_rate_6yr)&data_year=gte.2019&data_year=lte.2024&select=ipeds_id,data_year,field_key,value_numeric,source_table,source_variable&order=data_year.asc" \
  -H "apikey: $SUPABASE_ANON_KEY" \
  -H "Authorization: Bearer $SUPABASE_ANON_KEY"
```

## Public defaults

- Public school pages show facts from `school_facts_unified`, which only joins
  `institution_directory.in_scope = true`.
- `FederalBaselineTable` shows each fact's release type, collection year and
  data year in its own column. The group header names one release only when
  every fact shares it.
- The browser fallback row (`web/src/lib/browse-schools.ts`) derives
  acceptance from admits and applicants and yield from enrollees and admits.
  Each ratio needs a same-year pair. If a pair is missing, the fallback uses
  a published IPEDS rate when available. Its year
  label spans the years of the facts actually used.
- Imputed values remain visible but labeled.
- Imputed values should not feed rankings, editorial claims, or change
  intelligence unless a future PRD explicitly opts in.
- Baseline-only pages are marked `noindex` until the methodology and QA surface
  mature.

## Verification

Before shipping loader or probe changes:

```bash
python3 -m unittest discover -s tools/ipeds -p 'test_*.py'
git diff --check
```

For frontend changes that render IPEDS facts, also run the web typecheck/build
from `web/` and smoke the affected school page.

## Same-release corrections

The source revisions migration (`20261220120000_ipeds_revisions.sql`) is
installed. No evidence was backfilled for earlier loads, so
`ipeds_source_revisions` starts with the next apply of each table. A
`--compare-live` dry run reads only. Continue using the existing release probe for newly
listed releases.
The loader detects replacements of a table under the same Tablesdoc checksum
at ingestion time. The monthly listing probe cannot detect byte changes by
itself.

Add `--compare-live` to step 2 to read the current raw rows and write a private
`*-changes.json` beside the report. Compare the per-table added, removed and
changed UNITIDs, release priority, mapping changes and publication impact.
Exit 5 indicates a revision guard refused the input. A change report does
not authorize loading. For an approved file replacement, archive both inputs,
rerun without a display-group restriction and add `--allow-source-revision`.
A legacy table without a committed checksum first requires a matching copy
of its stored rows. Empty inputs, missing identifiers and duplicate UNITIDs
are unsafe under this single-row schema.

Apply uses a session advisory lock and appends source evidence before writing
raw rows and facts. The table checksum advances after pruning. These are
separate requests. On interruption, retry the same input and scope, then
verify publication and refresh. Never delete history to clear a guard.
The log contains fingerprints, so keep independent copies of the files too.
An earlier checksum can identify a source even when its original bytes
are unavailable. Re-exported CSV files may differ in padding or columns.

## Private offline archive

This archive is separate from the loader and its revision guard. Neither
command reads or writes the database.

Use a protected directory outside Git and a separate environment with the
normal requirements and DuckDB (tested with 2.0.1). Export one CSV per survey
table and release. All source columns stay text, including code fields.
The content-addressed copy is checked cell by cell.

```bash
python -m tools.ipeds.archive export "$CSV" "$PRIVATE_DIR"
python -m tools.ipeds.archive verify "$PRIVATE_DIR/catalog.json"
```

The second command uses a trusted, separately captured catalog. Each entry
records release_id, collection_year, data_year, release_type, metadata
(file and sha256), tables keyed by name (file, sha256, rows, raw_fingerprint)
and facts (table, field, count, fingerprint). Paths are relative to the
catalog. Use the catalog's chosen table file when NCES and stored versions
differ. Avoid globbing across versions. Verification reprojects the archive
without network access and compares the projected values, source variables,
labels, quality flags, imputation flags and visibility by field. This excludes
serving caches, school links, descriptive copy and timestamps. Verify source
ZIPs separately against the private checksum manifest. Keep an independent
off-host copy before considering any change to production retention.
