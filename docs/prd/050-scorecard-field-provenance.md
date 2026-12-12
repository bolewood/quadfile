# PRD 050: Scorecard field provenance and release validation

**Status:** Draft (2026-12-12). Design only. Implementation lands in separate PRs; the November
2026 Scorecard refresh is a separate step after this design ships (owner decision, 2026-12-12).
**Author:** Anthony Showalter (drafted with Claude)
**Related:** [PRD 041](041-school-page-trends-and-insights.md) (summary paragraphs, trend rows),
[PRD 044](044-three-prices-not-one-average.md) rev 2.1 (net-price population; interim no-year rule; in PR #699, merge together),
`tools/scorecard/refresh_summary.py`, `tools/scorecard/load_directory.py`, tracking issue #698

---

## Summary

Every College Scorecard value Quadfile serves is labeled with one string, `scorecard_data_year`,
typed by hand at load time (`refresh_summary.py --data-year 2022-23`) and stamped on all 6,322
rows of `scorecard_summary`. A Scorecard "Most-Recent" file mixes fields from many periods, so one
label is wrong for most of them. In production today it is wrong for all six fields checked below.

This PRD gives each Scorecard field its own provenance (source, release, measurement period,
cohort, population, dollar basis), read from the federal data dictionary that ships with the
release. It also makes the loader refuse a release whose periods it cannot establish, rather than
carrying the previous release's labels forward.

## Problem, with evidence

**What production serves.** Production was loaded on 2026-04-21, so it came from the
Scorecard release of March 23, 2026. Its values equal the June 10, 2026 file
(`Most-Recent-Cohorts-Institution_06102026`) on every row both have, for every field compared:

| Field | Rows equal / differ |
|---|---|
| `avg_net_price` (`NPT4_PUB`/`_PRIV`) | 5,035 / 0 |
| `earnings_10yr_median` (`MD_EARN_WNE_P10`) | 5,078 / 0 |
| `graduation_rate_6yr` (`C150_4`) | 2,263 / 0 |
| `median_debt_completers` (`GRAD_DEBT_MDN`) | 4,729 / 0 |
| `retention_rate_ft` (`RET_FT4`) | 2,058 / 0 |

Against the November 2026 file (`_11022026`) the same comparison differs on 4,930 of 4,936 net
prices and 5,035 of 5,035 earnings, so production has not taken the November release.

**What those values measure.** The federal data dictionary (`CollegeScorecardDataDictionary.xlsx`,
sheet `Most_Recent_Inst_Cohort_Map`) for both releases survives as Wayback Machine `id_` captures:
the 2026-05-05 capture reads "Released March 23, 2026" and the 2026-08-30 capture reads "Released
June 10, 2026". Of the sheet's 3,308 variables, 276 differ between the two (268 in their period text; 228 of the
276 are field-of-study program variables moving from AY2023-24 to AY2024-25), but both give the
same text for every field in this table:

| Field | Federal cohort map (verbatim) | Label shown today |
|---|---|---|
| Net price, average and 5 brackets | AcadYr 2023-24, reported in IPEDS DCY2024-25 | 2022-23 |
| Median earnings 10 years after entry | Treasury AY2009-10, AY2010-11 pooled cohort measured in CY2020, CY2021, inflation adjusted to 2022 dollars | "2022-23", and "in 2022-23 dollars" |
| Graduation rate (150%) | Fall 2018 or AcadYr 2018-19 cohort (differs by institutional calendar), reported in IPEDS DCY2024-25 | 2022-23 |
| Median debt, completers | NSLDS FY2020, FY2021 pooled cohorts | 2022-23 |
| Retention, full-time | Fall 2023 bachelor's-seeking cohort, reported in IPEDS DCY2024-25 | 2022-23 |
| 90th-percentile cumulative debt | NSLDS FY2016, FY2017 pooled cohorts | 2022-23 |

These periods come from the dictionary. Check 4 below also matches every value against the raw
merged file the dictionary names, on the June 2026 archive; all are explained.

**Population and dollars, from the federal documentation** (*Technical Documentation: College
Scorecard Institution-Level Data*, June 2024): net price covers full-time, first-time Title IV
recipients, in-state only at public colleges (p. 14, body text; footnote 15 adds that the derivation
differs from College Navigator; see PRD 044 rev 2.1). Earnings
"included in the XXXX_YY data file are adjusted to XXXX+2 dollars" (earnings section). The income
bracket boundaries are in nominal dollars (p. 14, footnote 16). The documentation states no
inflation adjustment for net price itself.

**Already wrong today, independent of the redesign:**

- `components/OutcomesSection.tsx:175`, "Ten years after enrollment, in {year} dollars" (to be fixed
  in the net price captions PR, which drops the year).
- `lib/school-insights.ts:155` (`TRENDS_NOTE`, sent through the API and MCP): "Dollars are nominal",
  but Scorecard earnings are inflation-adjusted.
- `lib/public-data.ts:1107-1111`, where `scorecardYear()` sends `data_year: 2022` (an integer) on
  every Scorecard fact to agents.
- `web/src/lib/discovery/content/policy.v1.json:655-673`, whose `{data_year}` is filled with
  "2022-23" by `lib/discovery/reasons.ts:127-129`: "/discover" reasons print earnings, debt and
  graduation "in 2022-23".
- `lib/browse-schools.ts:356`, which attaches `scorecard_data_year` even when retention or Pell fell
  back to IPEDS.
- `lib/comparison-insights.ts:390-394`, which labels retention "§B22" although the browser-row value
  comes from Scorecard `retention_rate_ft`.
- `tools/insights/writer.ts:266-274`, which uses one release label for both net price and earnings:
  "College Scorecard's {release} release shows ...".

**Reach into published summaries.** As of 2026-12-12, 258 summary paragraphs are public (256
approved, 2 edited). 257 of their fact sheets include a Scorecard fact labeled "2022–23", and 237
rank a Scorecard signal (`avg_net_price` or `earnings_10yr`). 52 public paragraphs mention
Scorecard, and 49 of them (48 approved, 1 edited) contain the phrase "College Scorecard's 2022–23
release". The fact's year is part
of `inputHash` (`tools/insights/fact_sheet.ts:559-574`), and `school_insights` keeps one row per
school.

## Goals and non-goals

**Goals**

1. Every served Scorecard value can answer six questions, in data, not prose:

   | Attribute | Example (net price, June 2026 release) |
   |---|---|
   | Source | U.S. Department of Education, College Scorecard |
   | Release | Most-Recent-Cohorts-Institution, file dated 2026-06-10 |
   | Measurement period | Academic year 2023–24 |
   | Cohort | First-time, full-time undergraduates |
   | Population | Title IV federal-aid recipients; in-state tuition payers at public colleges |
   | Dollar basis | Nominal dollars |

2. Every displayed period comes from stored metadata. No surface prints `scorecard_data_year`.
3. A release cannot load unless the loader has established each loaded field's period from that
   release's own dictionary. A missing or unverified mapping fails the load, or is stored as an
   explicit `unverified` state that surfaces show as "period not verified" and never as a year.
4. Families see one plain label per number ("2023–24 school year", "students who started in
   2009–10 or 2010–11, earnings in 2020 and 2021 (2022 dollars)"). The full record sits behind the source link and
   in the API.

**Non-goals**

- Loading the November 2026 release (next step, after this ships).
- IPEDS, FSA and CDS provenance. They have their own period columns; the same pattern can follow
  later.
- Redesigning the pages that show these numbers.

## Design

### Data model

```sql
-- One row per Scorecard release Quadfile has loaded.
create table public.scorecard_releases (
  release_id          text primary key,          -- '2026-06-10' (the file's date stamp)
  csv_zip_file        text not null,             -- 'Most-Recent-Cohorts-Institution_06102026.zip'
  csv_zip_sha256      text not null,             -- of the zip as downloaded
  csv_sha256          text not null,             -- of the CSV inside it
  dictionary_sha256   text not null,
  dictionary_released date not null,             -- README "Released" date (2026-06-10)
  errata_reason       text,                      -- set only when loaded with --errata-dictionary
  baseline_release_id text references public.scorecard_releases,  -- release check 2 compared with; null on the first load
  restated_columns    jsonb,                     -- {column: reason} from --restated-period, normally null
  dictionary_archive  text not null,             -- storage path of the archived dictionary
  csv_zip_archive     text not null,             -- storage path of the archived CSV zip
  csv_zip_url         text,                      -- where the CSV zip was downloaded from
  merged_zip_file     text,                      -- 'College_Scorecard_Raw_Data_06102026.zip'
  merged_zip_sha256   text,
  merged_zip_url      text,                      -- too large to archive: URL and hash instead
  historical_registration text,                  -- null for a validated load (see Retained rows)
  loaded_at           timestamptz not null default now(),
  is_current          boolean not null default false,
  check (historical_registration is not null
         or (merged_zip_file is not null and merged_zip_sha256 is not null and merged_zip_url is not null)),
  check (historical_registration is null or not is_current)
);
create unique index on public.scorecard_releases (is_current) where is_current;

-- One row per (release, Quadfile column): 39 columns (36 numeric, 3 flags) from 45 source variables today.
create table public.scorecard_field_provenance (
  release_id          text not null references public.scorecard_releases,
  column_name         text not null,             -- 'avg_net_price'
  source_variables    text[] not null,           -- {NPT4_PUB,NPT4_PRIV}
  merged_file         text,                      -- '2024_25' (cohort map column 3)
  cohort_map_text     text not null,             -- verbatim dictionary text
  period_kind         text not null check (period_kind in
                        ('academic_year','fall_snapshot','fall_cohort','aid_cohort','entry_cohort_measured',
                         'measured_cohort','fiscal_year','mixed','as_of','unverified')),
  period_label        text not null,             -- '2023–24 school year' ('' when unverified)
  cohort_label        text,                      -- 'first-time, full-time undergraduates'
  population_label    text,                      -- 'Title IV federal-aid recipients; in-state only at public colleges'
  dollar_basis        text check (dollar_basis in ('nominal','real','not_dollars')),
  dollar_year         int,                       -- 2022 for real dollars
  verified_by         text not null check (verified_by in ('dictionary','dictionary+values','unverified')),
  primary key (release_id, column_name),
  -- unverified only through the reviewed override, and then with no period at all
  check ((verified_by = 'unverified') = (period_kind = 'unverified')),
  check (verified_by <> 'unverified' or period_label = '')
);

alter table public.scorecard_summary add column release_id text references public.scorecard_releases;
alter table public.scorecard_summary add column is_current_release boolean not null default false;
alter table public.scorecard_summary add constraint scorecard_summary_current_has_release
  check (not is_current_release or release_id is not null);
```

`scorecard_data_year` stays during migration for compatibility, then is dropped. There is no
"current release" view: readers join provenance on the `release_id` stored with each value (see
Reading and display). `is_current` only tells the loader and the cutover which release is live.

### Retained rows and the historical registration

Owner decision, 2026-12-12: keep all 140 schools that the March 23, 2026 release has and the June
10, 2026 release dropped, and leave none of them without provenance. After the June load:

| Category | Rows |
|---|---|
| In both releases (June values) | 6,182 |
| Added in June | 91 |
| Retained from March | 140 |
| Total stored | 6,413 |
| Current June records | 6,273 |
| Null `release_id` | 0 |

- **One marker.** `scorecard_summary.is_current_release` says whether the row came from the current
  release; `release_id` says which release it came from. A retained row is `false` with a non-null
  `release_id`. Before the first load every row is `false` with a null `release_id`, so a reader
  shows "from an earlier release" only when both say so. A school a later release drops becomes
  retained the same way, and one that returns becomes current again.
- **March is registered after the fact.** The first load takes `--retained-release`, a directory
  with the March CSV zip and the March dictionary, and registers March in the same transaction.
  `historical_registration` is set, which means it is **not a validated load**: checks 1-4 did not
  gate it. It can never be current. It has no merged-file hashes.
- **March periods come from March's own dictionary**, the Wayback `id_` capture of 2026-05-05
  (`https://web.archive.org/web/20260505033859id_/https://collegescorecard.ed.gov/files/CollegeScorecardDataDictionary.xlsx`,
  SHA-256 `e24c19479917bcf28101271db25d20bb524d481a1b58a1e3b73de91aa36f592c`). The loader refuses
  it unless its README date equals the CSV's date stamp. 36 columns have a period, marked
  `verified_by = 'dictionary'`, never `dictionary+values`. `school_name`, `locale` and
  `carnegie_basic` use wording the loader has no parser for, so they are `unverified` with no
  period; the verbatim text is kept and the reason is on the release row. Nothing is copied from
  June. (A one-off run of check 4 on March against `College_Scorecard_Raw_Data_03232026.zip`,
  SHA-256 `08ea04edaf483f1622e67490c1db7f2b8ec152a0db5fa6fab1ba30b80460ffb2`, compared 39
  variables with 0 unexplained. That zip is a local copy dated 2026-04-11 whose download URL was not
  recorded. The loader does not repeat the check or record it.)
- **Retained rows are rewritten from the March file** with the same column conversion as June and
  read back by check 5, so they can be reproduced from the archived zip. Against production's
  truncating loader this moves `median_family_income` on 22 rows and `cumulative_debt_p90` on 1,
  each by +1. `scorecard_data_year` and `refreshed_at` on those rows are left as they were.
- **The inventory is asserted inside the `--apply` transaction**, after the write and check 5:
  total = the release's rows + retained rows; current = the release's rows, and exactly those are
  marked; no null `release_id`; every retained row names a registered release; the retained count
  matches the files. Any mismatch rolls back both releases. With `--retained-release`, the rows
  already stored must be exactly that release's UNITIDs (or the table empty).
- `--only-cds` is removed: a partial load would mark schools that are in the release as retained.

**Gate for the production load.** The 140 must not be mistakable for current records, so the June
`--apply` against production waits for, or ships with, the school-page and site-stats changes below.

**Readers of `scorecard_summary`.** No surface is changed in step 1. All 140 retained schools have
no live CDS document, so readers that start from CDS documents hold no retained row today.

| Reader | Sees retained rows today | Change needed |
|---|---|---|
| School page and year page (`lib/queries.ts` `fetchScorecardByIpedsId`, `select *`) | Yes (11 pages) | Say "from the March 2026 release" |
| API, compare, MCP (`fetchScorecardByIpedsIds` via `lib/public-data.ts`) | Yes | Return the release and current flag per school |
| Site stats: `lib/queries.ts` (two copies) and `site_stats_cache` | Yes: the count becomes 6,413, and "latest refresh" can pick a retained row | Count and date current rows only |
| `/api` docs page (`app/api/page.tsx`) and public PostgREST `scorecard_summary` | Yes | Document `is_current_release`; fix the institution count |
| Browse fallback rows (`lib/browse-schools-server.ts`) | Only if a retained school is listed | Carry the marker |
| Browser projection (`tools/browser_backend/project_browser_data.py`) | No (CDS documents) | Carry the marker into `school_browser_rows` |
| `cds_scorecard` view | No (CDS documents) | Expose the column |
| `school_merit_profile` view and cache | No (CDS documents) | Expose the column |
| Trend builder (`tools/trends/trend-builder.ts`) | Only for a school with trend rows | Don't plot a retained row as the current release |
| Recipe builders (`build_alignment_gap_recipe.py`, `ipeds/build_pricing_power_recipe.py`) | Yes, if joined rows include one | Filter to current rows at the next regeneration |
| Waitlist recipe builder | No (CDS counts) | None |
| Match context (`lib/queries.ts`, `carnegie_basic`) | No (CDS schools) | None |
| `tools/insights/run_insights.ts` (`carnegie_basic` for peer groups) | No (CDS schools) | None |
| Recipe pages' example `curl` commands | Yes | None; the column is documented on `/api` |
| Spikes (`tools/insights/spike`, `tools/discovery/data_spike.py`), one-time repair migration `20260810140000` | Not in use | None |
| `lib/database.types.ts`, `lib/types.ts` | Types only | Add the columns with the surface change |

### Parsing the dictionary

The loader maps each Quadfile column to its source variables (it already has this map,
`refresh_summary.py:47-99`) and reads `Most_Recent_Inst_Cohort_Map` for them. A small table of
parsers turns the verbatim text into `period_kind` and `period_label`. The June 10, 2026 dictionary
uses 18 distinct strings for the loader's 45 variables, in the 14 patterns below; each needs a parser and a test before step 1:

| Pattern in cohort map (June 2026, verbatim) | Variables | period_kind | Label |
|---|---|---|---|
| `AcadYr 2023-24, reported in IPEDS DCY2024-25` | `NPT4*`, `PCTPELL`, `PCTFLOAN` | academic_year | 2023–24 school year |
| `AcadYr 2025-26, reported in IPEDS DCY2025-26` | `INSTNM`, `LOCALE`, `CCBASIC`, `HBCU` | as_of | not shown (identity and classification) |
| `OPE FY2025` | `PBI`, `HSI` | as_of | not shown |
| `Fall 2024, reported in IPEDS DCY2024-25` | `UGDS` | fall_snapshot | fall 2024 |
| `Fall 2018 or AcadYr 2018-19 cohort (differs by institutional calendar), ...` | `C150_4`, `C100_4`, `TRANS_4`, `C150_4_PELL` (and `C200_4`, fall 2016) | fall_cohort | students who started in fall 2018 or the 2018–19 year |
| `Fall 2023 bachelor's-seeking cohort, ...` | `RET_FT4` | fall_cohort | students who started in fall 2023 |
| `NSLDS FY2020, FY2021 pooled cohorts` | `GRAD_DEBT_MDN`, `WDRAW_DEBT_MDN`, `PELL_DEBT_MDN`, `GRAD_DEBT_MDN10YR` (and `CUML_DEBT_P90`, FY2016–17) | aid_cohort | borrowers who left school in federal fiscal years 2020 and 2021 |
| `NSLDS AY2015-16, AY2016-17 pooled cohorts` | `PAR_ED_PCT_1STGEN`, `FEMALE`, `MD_FAMINC` | aid_cohort | federal-aid students in 2015–16 and 2016–17 |
| `Treasury AY2009-10, AY2010-11 pooled cohort measured in CY2020, CY2021, inflation adjusted to 2022 dollars` | `MD_EARN_WNE_P10`, `PCT25_…`, `PCT75_…` (`P6`, `P8`: later entry years) | entry_cohort_measured | students who started in 2009–10 or 2010–11, earnings in 2020 and 2021 (2022 dollars) |
| `FSA FY2022 cohort measured in FY2024` | `CDR3` | measured_cohort | borrowers entering repayment in fiscal 2022, measured in fiscal 2024 |
| `NSLDS pooled FY2013, FY2014 cohorts measured in FY2016, FY2017` | `RPY_3YR_RT` | measured_cohort | borrowers entering repayment in fiscal 2013 and 2014, measured in 2016 and 2017 |
| `FY2024, reported in IPEDS DCY2024-25` | `ENDOWEND` | fiscal_year | fiscal year 2024 |
| `FY2024 (numerator) and AY2023-24 (denominator), ...` | `INEXPFTE` | mixed | fiscal 2024 spending per 2023–24 student |
| `AcadYr 2024-25 salaries of Fall 2024 faculty, ...` | `AVGFACSAL` | academic_year | 2024–25 salaries |
| anything else, or `NA` with non-null values | | **load fails** | |

Unknown text fails the load with the variable and the text, so a new federal phrasing gets a parser
and a test before it reaches a page.

### Release validation: no silent inheritance

`refresh_summary.py --apply` requires `--release-date`, `--csv` and `--dictionary`. It refuses to
write unless all of these hold. Dates alone can't prove a dictionary belongs to a file: the
November 2, 2026 file ships with a dictionary that reads "Released October 15, 2026", so one
dictionary can serve two data files. Checks 2 and 4 therefore look at the values. Every
comparison counts only rows where both sides are non-null, and a column with fewer than 100 such
rows fails rather than passing on too little evidence.

1. **Every loaded column has a parsed mapping** from this dictionary. Provenance rows are keyed by
   `release_id`. There is no code path that copies or falls back to an earlier release's rows. A
   reader that finds no provenance row for its row's `release_id` shows "period not verified",
   never the previous label. Two more rules close gaps in the parser:
   - Each source variable has an expected `period_kind` in a reviewed per-column config, so an
     identity field's "AcadYr 2025-26" (`as_of`) can't be read as a metric's academic year.
   - All source variables of one column must parse to the same period (`NPT4_PUB` and
     `NPT4_PRIV`; the five brackets), or the column fails.
2. **Values and labels must move together.** `--release-date` must equal the CSV file name's date
   stamp. The dictionary's README "Released" date must be on or before it and no older than the
   previous load's dictionary; a federal errata dictionary dated after the CSV loads only with
   `--errata-dictionary <reason>`, recorded on the release row. Then, for each column, compare the
   new CSV with the previous load, per metric column:
   - **Values changed on more than half the rows, cohort-map text unchanged:** the load fails
     naming the column (a new period under an old label: the inherited mapping this PRD exists to
     stop). Check 4 does not waive this, because check 4 reads the merged-file pointer, not the
     period text. If the Department ever restates the same period in place, the column loads only
     with `--restated-period <column> <reason>`, recorded on the release row and reviewed like code.
   - **Cohort-map text changed, 99% or more of values unchanged:** the load fails unless the
     map's merged file also changed from the previous release and check 4 confirms the values
     match that new merged file (a slow-moving metric whose period really did advance). `as_of` identity columns (`INSTNM`, `LOCALE`,
   `CCBASIC`, `HBCU`, `PBI`, `HSI`) are exempt: their label moves every year while most values
   don't. The first load through the new loader has no previous release to compare with (the
   retained March registration is not a baseline), so check 2 records `baseline_release_id = null` on the release row and check 4 carries the load alone. The release row stores four SHA-256 hashes:
   `csv_zip_sha256` (the CSV zip as downloaded), `csv_sha256` (the CSV inside it),
   `dictionary_sha256` and `merged_zip_sha256` (the raw data zip as downloaded). The dictionary and the CSV zip are archived to the private
   `scorecard-archive` bucket, because federal files are replaced in place. The merged zip is
   over the 50 MB limit, so its exact download URL and SHA-256 are recorded instead.
3. **Population check:** for every school with all five brackets and counts, `NPT4_*` equals
   `Σ NPT4i·NUM4i / Σ NUM4i` within $1 for at least 99% of schools. On the June 2026 file it holds
   for all 3,025 schools that report all five brackets and counts (of 5,035 with an average), and
   reproduces Bowdoin ($14,398.18), Purdue ($14,600.13) and Rice ($13,370.10). On the November
   file it holds for 99.83%. If a future release redefines the average, the load stops. Schools
   without all five brackets are not tested by this check.
4. **Value check (`--merged-zip`, required): zero unexplained differences, no percentage
   threshold.** Given the raw-data archive the Scorecard publishes with each release, every
   non-missing Most-Recent value in a metric column must be explained by one of these, in order:
   1. **exact:** it equals the same UNITID's value in the merged file the map names;
   2. **OPEID roll-up:** for NSLDS, FSA and Treasury measures (earnings, debt, repayment, cohort
      default rate, family income, first-generation and gender shares), it equals the value of another row in that
      merged file with the same 6-digit OPEID. The technical documentation (p. 3) says these
      measures are "rolled up to the institution level (6-digit OPE ID)" and that "IPEDS
      institutions sharing a common 6-digit OPEID are all assigned the same ... outcome"; p. 41
      says the same for the cohort default rate. Other columns don't get this rule;
   3. **suppressed:** both hold the privacy token, matched by the same two rules. The files write
      it `PS`; the documentation (p. 3) and today's loader (`refresh_summary.py:134,192`) spell it
      `PrivacySuppressed`. The loader stores `PS` as null only because the number cast fails;
      step 1 names both tokens explicitly.

   4. **missing in Most-Recent, present in the merged file:** checked too, so a blanked value
      can't hide. For the roll-up columns of rule 2 only, it is explained when the school's current
      6-digit OPEID has no row in that
      merged file: the campus took its own OPEID after that year, and its outcome was reported
      under the former parent. On June data this covers all 6 cases (5 per `2016_17` column, such
      as Compton College and Los Angeles Pacific University; 1 per `2020_21` column, Southeast New
      Mexico College).

   Any value left over fails the load, naming the column, the count, and a breakdown by control
   and predominant degree with examples. One unexplained value is enough. Numbers compare
   exactly, with no rounding tolerance: they are copied, not computed. It runs on every load, not
   only when check 2 flags a column; `as_of` identity columns are exempt. Passing sets
   `verified_by = 'dictionary+values'`. Check 2 remains as a fast first failure that needs no
   archive.

   **Run on the June 2026 release** (downloaded as `College_Scorecard_Raw_Data_06102026.zip`; the
   folder inside is dated `06032026`, so a date check must read the download name, not the folder.
   Production was loaded from the March 23, 2026 release. Its values equal this file on every row
   both have, apart from 81 school names; the June file drops 140 of March's 6,322 schools and
   adds 91), all 45 loader
   columns against the merged file the June map names:

   | Columns | Numeric exact | Numeric roll-up | `PS` (exact / roll-up) | Unexplained |
   |---|---|---|---|---|
   | 24 IPEDS columns from `2024_25` (net price and all ten brackets, graduation, retention, transfer, `UGDS`, `PCTPELL`, `PCTFLOAN`, faculty salary, spending, endowment) | 100% | 0 | 0 | 0 |
   | `CDR3` (default rate, FSA) from `2024_25` | 99.08% | 51 | 0 | 0 |
   | 5 earnings columns from `2020_21` | 95.32–95.47% | 232–248 per column | 0 | 0 |
   | 4 debt columns from `2020_21` | 94.75–94.93% | 231–242 per column | 1,199–1,568 / 29–40 | 0 |
   | 5 family, gender and repayment columns from `2016_17` | 91.18–91.91% | 397–451 per column | 101–1,269 / 8–73 | 0 |
   | 6 `as_of` columns from `2025_26` | 100% | 0 | 0 | 0 |

   (Columns here count source variables: net price is 12 of the 45, stored in 39 columns.) So the
   real data meets the zero-unexplained rule with no tolerance. A 99% exact-match rule would have
   failed 14 correct columns, because the roll-ups are documented, not errors. There are 4,277
   numeric roll-ups and 315 suppressed ones; 63% of them are at for-profit schools.

   **What it catches** (fixtures for the step 1 PR):
   - *Wrong merged file.* Comparing June net price with `2022_23`, the period production labels it
     today, leaves 100% of values unexplained (1,796 public, 3,239 private); earnings and debt
     against `2022_23` also 100%; graduation and retention 98.4–98.7%.
   - *Blanked values.* Emptying `NPT4_PUB` for the 15 public colleges in Alaska and Hawaii
     passes a rule that reads only non-missing values; rule 4 fails all 15.
   - *A small systematic error.* Adding $1,000 to the net price of one small group, against the
     right file:

     | Group altered | Rows | Match rate | A 99% rule | Zero unexplained |
     |---|---|---|---|---|
     | Alaska and Hawaii, public | 15 | 99.16% | passes | fails |
     | Alaska and Hawaii, private | 13 | 99.60% | passes | fails |
     | Vermont, private | 9 | 99.72% | passes | fails |
     | Tribal colleges, private | 5 | 99.85% | passes | fails |

     A 99% rule would let 17 wrong net prices through at 1,796 public colleges, or 32 at 3,239
     private ones; that is why it is not used.

   Not yet run: the November 2, 2026 archive. The step 1 PR runs it there before November is
   loaded, and any new kind of difference needs a documented rule here first, never a tolerance.

5. **Stored-value check:** after the load, every stored value in all 39 columns is read back and
   compared with the source CSV at zero tolerance (missing equals missing; both suppression tokens
   count as missing). One conversion per column type turns the CSV number into the expected
   stored value, because the June file carries more places than the columns hold (20,503 values):

   | Column | DB type | Expected value from the CSV |
   |---|---|---|
   | `school_name` | `text` | the string |
   | `earnings_6yr_median` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `earnings_8yr_median` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `earnings_10yr_median` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `earnings_10yr_p25` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `earnings_10yr_p75` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `median_debt_completers` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `median_debt_noncompleters` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `median_debt_monthly_payment` | `numeric(8,2)` | Decimal `ROUND_HALF_UP` to 2 places |
   | `cumulative_debt_p90` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `median_debt_pell` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `avg_net_price` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `net_price_0_30k` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `net_price_30k_48k` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `net_price_48k_75k` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `net_price_75k_110k` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `net_price_110k_plus` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `graduation_rate_4yr` | `numeric(5,4)` | Decimal `ROUND_HALF_UP` to 4 places |
   | `graduation_rate_6yr` | `numeric(5,4)` | Decimal `ROUND_HALF_UP` to 4 places |
   | `graduation_rate_8yr` | `numeric(5,4)` | Decimal `ROUND_HALF_UP` to 4 places |
   | `grad_rate_pell` | `numeric(5,4)` | Decimal `ROUND_HALF_UP` to 4 places |
   | `transfer_out_rate` | `numeric(5,4)` | Decimal `ROUND_HALF_UP` to 4 places |
   | `repayment_rate_3yr` | `numeric(5,4)` | Decimal `ROUND_HALF_UP` to 4 places |
   | `default_rate_3yr` | `numeric(5,4)` | Decimal `ROUND_HALF_UP` to 4 places |
   | `enrollment` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `pell_grant_rate` | `numeric(5,4)` | Decimal `ROUND_HALF_UP` to 4 places |
   | `federal_loan_rate` | `numeric(5,4)` | Decimal `ROUND_HALF_UP` to 4 places |
   | `first_generation_share` | `numeric(5,4)` | Decimal `ROUND_HALF_UP` to 4 places |
   | `median_family_income` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `female_share` | `numeric(5,4)` | Decimal `ROUND_HALF_UP` to 4 places |
   | `retention_rate_ft` | `numeric(5,4)` | Decimal `ROUND_HALF_UP` to 4 places |
   | `carnegie_basic` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `locale` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `endowment_end` | `bigint` | Decimal `ROUND_HALF_UP` to 0 places |
   | `instructional_expenditure_fte` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `faculty_salary_avg` | `int` | Decimal `ROUND_HALF_UP` to 0 places |
   | `historically_black` | `boolean` | 1 is true, 0 is false |
   | `predominantly_black` | `boolean` | 1 is true, 0 is false |
   | `hispanic_serving` | `boolean` | 1 is true, 0 is false |

   `ROUND_HALF_UP`, not Python `round()`, which rounds half to even.

   A CSV value too large for its column fails the check before the database sees it. The loader
   converts the same way. Before this it truncated `int` columns, so after the June reload a
   `.5` value in median family income or 90th-percentile debt shows one dollar higher.
   Check 4 compares two federal files with each other, so it can't see a loader
   bug; this check does. Example: today's loader turns `PS` into null only because the number cast
   fails, and a change to that path would show up here. A single difference fails the load and
   rolls back the release.

**Check 2 against real data.** Run on the June 10 and November 2, 2026 files for all 45 loader
variables, comparing only rows non-null in both:

| Dictionary used for November | Metric columns that fail | Metric columns that pass | Identity columns |
|---|---|---|---|
| June 10, 2026 (stale) | 28: every column whose values moved (net price and all ten brackets 99.8–100% changed; earnings 100%; graduation 95–99%; debt 79–100%; `PCTPELL` 99%; `PCTFLOAN` 90%; `TRANS_4` 72%) | 11, all with 0% of values changed (`RET_FT4`, `UGDS`, `CDR3`, `RPY_3YR_RT`, `MD_FAMINC`, `FEMALE`, `PAR_ED_PCT_1STGEN`, `CUML_DEBT_P90`, `ENDOWEND`, `INEXPFTE`, `AVGFACSAL`) | 6 exempt |
| October 15, 2026 (correct) | 0 | all 39: every column that moved also has new map text and a new merged file | 6 exempt |

So the rule catches the stale dictionary on every moved column and passes the right one with no
false failures. (June to November, not October to November: the October file isn't on hand.)

**Where the other attributes come from.** `period_kind`, `period_label` and `dollar_year` are parsed
from the cohort map. `cohort_label`, `population_label` and `dollar_basis` come from the same
reviewed per-column config, versioned in the repo and cited to the documentation (net price: p. 14
body text and footnote 15; bracket boundaries: footnote 16). A field can be stored `unverified` only through an entry in that config with
a reason, reviewed like code; database checks tie `verified_by = 'unverified'` to
`period_kind = 'unverified'` (both ways) and require an empty `period_label` for it.

**Failing example (test fixture):** load the November CSV (`_11022026`) with the June 10, 2026
dictionary, the one that labels production today. Dates pass check 2 (June 10 is before November
2 and is the previous load's dictionary). But net price differs from the previous load on 4,930 of
4,936 rows and earnings on 5,035 of 5,035, while the June map's text for both is unchanged, so
check 2 fails both columns. Check 4 should fail them too, since the June map names the `2024_25`
merged file and November's values differ from the June values on almost every row; the fixture
must show it. Under the right (October 15) dictionary,
the map text moves (net price "AcadYr 2024-25", earnings "AY2011-12, AY2012-13 ... 2024 dollars"),
and the columns pass. Run against the November archive, check 4 must pass every column with zero
unexplained values; the step 1 PR shows it. Further fixtures, each of which must exit non-zero naming the variable: a
map with `MD_EARN_WNE_P10` removed; values moved under unchanged text (no override); an unknown phrasing; `NA` text over non-null values;
`NPT4_PUB` and `NPT4_PRIV` mapped to different years; a column with under 100 comparable rows; and
map text that moved while the values did not.

### Reading and display

- **One formatter.** A shared module (`web/src/lib/scorecard-provenance.ts`) formats a provenance
  row into the short label, the long label and the API object. No surface builds a Scorecard period
  string by hand. A test fails CI if `scorecard_data_year` appears in a rendering path under
  `web/src` outside the compatibility layer.
- **API and MCP.** Every Scorecard fact gains
  `provenance: { source, release, period, cohort, population, dollar_basis, verified_by }` in place
  of `source.data_year`. `TRENDS_NOTE` and the OpenAPI, `llms.txt` and MCP manifest wording are
  rewritten from the same module.
- **Trend rows.** `school_trend_years` stores Scorecard level rows with the field's own
  `period_label`, and `year_start` comes from the period. Today `trend-gates.ts:648-654` gives net
  price and earnings one shared `release`, and `academicYearStart` silently drops any label that is
  not `YYYY-YY`. Each metric gets its own period, and an unparseable period fails loudly.
- **Unverified state.** Where `verified_by = 'unverified'` (only reachable through a reviewed
  override), surfaces show the source with "period not verified" and no year.
- **Join on the row's release.** Readers join provenance on the `release_id` stored with the value
  (in `scorecard_summary`, `school_browser_rows` and each cache), never on "the current release",
  so a cache built before a refresh can't pick up the new release's labels.
- **Fallback values keep their own source.** Where Browse falls back to IPEDS for retention or Pell
  (`browse-schools.ts:356`), the cell carries IPEDS provenance, never Scorecard's.

### Consumer audit

A read-only sweep on 2026-12-12 found 69 consumers: 63 code files and 6 database objects. The full
list, with how each was found, is in [Appendix: consumer list](#appendix-consumer-list). Grouped
here by the change each needs:

| Group | Consumers (file:line) | Change |
|---|---|---|
| SQL views and matviews exposing the year | `cds_scorecard` (`20260420180000_scorecard_pell_remap.sql:30-76`), `school_merit_profile(_cache)` (`20261108200000_…:164-182`), `site_stats_cache` (`20260627133000_…:260-298`, sorts the text as "latest vintage") | Add `release_id`; join provenance on it; drop and recreate the matview; replace the vintage sort with the row's `release_id` |
| Denormalized browser rows | `school_browser_rows.scorecard_data_year` via `replace_browser_projection_for_document` (`20261113042100_…`), `tools/browser_backend/project_browser_data.py:2250-2262`, Edge `browser-search/browser_search.ts:32-36` | One shared year covers four fields from three periods: replace it with `scorecard_release_id` and per-field periods from `scorecard_field_provenance`, joined on it |
| School page | `ScorecardVintageNote.tsx:27`, `OutcomesSection.tsx:82, 175`, `NetPriceByIncome.tsx:66`, `SchoolFactRibbon.tsx:576`, `lib/metric-band.ts:470-869` | Per-field labels from the formatter |
| Browse and compare | `SchoolBrowser.tsx:1509-1511, 1633`, `lib/comparison-insights.ts:216-260, 353-439`, `lib/compare/compact.ts:121-383` (`column.vintage` already supports per-column) | Per-field labels; the compare vintage note lists periods per column |
| Public API and MCP | `lib/public-data.ts:945-951, 1107-1111`, `lib/school-insights.ts:155`, `app/openapi.json`, `lib/llms-txt.ts:42`, `lib/mcp/manifest.ts:70, 85`, `app/api/page.tsx:62, 1397, 1449` | `provenance` object; rewritten notes |
| /discover evidence | `tools/discovery/build_evidence_bundle.py:28-39, 78` → `public/discovery/evidence-v1.json` (895 rows, all "2022-23"), `lib/discovery/content/policy.v1.json:655-673` | Carry per-field period in the bundle; templates use it |
| Trends and insights | `tools/trends/trend-builder.ts:322-348`, `web/src/lib/trend-gates.ts:378-409, 648-654`, `tools/insights/fact_sheet.ts:253-262, 301-313`, `writer.ts:266-274`, `checks.ts:378-384` | Per-metric periods; writer names each fact's own period; checks verify each |
| Recipes and static data | `lib/pricing-power-recipe-data.ts`, `lib/alignment-gap-recipe-data.ts` (`scorecardYears: ["2022-23"]`), builders in `tools/ipeds/` and `tools/scorecard/` | Regenerate with per-field periods |
| Directory | `institution_directory.scorecard_data_year` from `load_directory.py --data-year` | Same hand-typed pattern: point it at `scorecard_releases` |
| Exports | Browse "Download CSV" (`SchoolBrowser.tsx:163-204`) writes a `scorecard_data_year` column (`browser-search.ts:161`); the /discover CSV (`lib/discovery-csv.ts:60` and nearby) writes `net_price_avg_usd`, debt and earnings with no period column; Match CSV (`lib/list-builder.ts`) has no Scorecard fields | Browse CSV: per-field period columns in place of `scorecard_data_year`; /discover CSV: add period columns from the dataset's release |
| Shortlist Briefings | `components/discovery/ShortlistBriefing.tsx` (table, notes, AI prompt via `lib/discovery-prompt.ts`) reads the /discover dataset: net price, debt and earnings with no period | Print each figure's period from the dataset's release |
| /match and /discover dataset | `tools/discovery_v2/build_discovery_dataset.py` (raw Scorecard CSV, no period at all) | Record the release it was built from, and carry per-field periods for the two rows above |

### Summary paragraphs: migration without disappearance

**How it fails if nothing changes.** Changing the Scorecard label in `school_trend_years` changes
the input hash of 257 of the 258 public summaries. The daily job (`ops-page-refresh.yml`) reruns
only schools with new CDS documents, so they would be rewritten over weeks. Each rewrite replaces
the row in place (`school_insights` primary key `school_id`). In steady state a draft auto-publishes
only when the judge passes it at high confidence with no flags; otherwise it is stored with
`public_visible = false`, and the school's published paragraph disappears until someone reviews it.
The November refresh would then change every Scorecard value and repeat the whole cycle.

**Count.** 257 of the 258 public rows also store a `source_summary` that says "College Scorecard
2022–23", and 49 paragraphs say "College Scorecard's 2022–23 release" (52 mention Scorecard).

**Proposed sequence** (one regeneration, not two; each step separately verifiable):

1. **Display and API layer first, on June data.** Before anything else, diff all 39 loaded columns
   between production and the June 10, 2026 file, and list every column that moves. Ship the tables
   and loader validation, then reload the June 10 file through the new loader with the 2026-08-30
   capture of its dictionary ("Released June 10, 2026"). The new loader also reads `NPCURL`, the
   school's net price calculator link (present for 5,034 of the 5,035 schools with a June net
   price), which the net price info control (#700) then links, per the owner's 9A mockup. It is
   untrusted text: stored and linked only if it parses as an `https:` or `http:` URL. A value with no
   scheme whose first segment is a bare hostname (letters, digits, hyphens and dots, at least
   one dot) gets `https://` first. The result must have a dotted host, no userinfo and no
   whitespace or control characters; the normalized URL is stored. Then ship
   the formatter and every non-insight consumer. `school_trend_years` and the insight pipeline stay untouched, so no hash
   moves. Verify on the live site.
2. **Keep the old text while a new one waits.** Change the write path so a draft that is not
   auto-published goes to a pending slot (`school_insight_drafts`, per decision 3) and the last approved paragraph
   stays public until the new one is approved. This ships before any check or text changes, so the
   daily job can't hide a paragraph from here on. Drafts are keyed by school and target release,
   so a daily-job draft against live data can't overwrite a staged November draft (step 5).
3. **Interim text patch.** Change `checks.ts:378-381` first: until step 4 it requires the source and
   the federal-aid caveat and forbids a Scorecard year. Then make one reviewed mechanical edit,
   through `review.py edit` with the checks on: drop the wrong year from the 49 paragraphs
   ("College Scorecard shows ..."), plus any other year in a sentence that cites a Scorecard fact
   (8 of the 49 have a second one, such as Bowdoin's "for 2022–23"), and from the 257 `source_summary` lines, stored as
   `review_status = 'edited'` with the diff listed for the owner. The 3 other paragraphs that
   mention Scorecard word the year differently (San Jose State: "in the 2022–23 College Scorecard
   release") and are edited by hand, under the same checks. No regeneration, and nothing disappears.
4. **Writer and checks name each period.** Code only, no regeneration: each Scorecard fact carries
   its own period (net price "2023–24 school year" on June data, "2024–25" once November loads; earnings with entry years and dollar year),
   checks verify each fact's period, and public colleges' net price carries the in-state qualifier
   from PRD 044 rev 2.1. Until step 5 the live trend rows still carry one shared label, so the
   writer and checks accept both forms: a fact with its own period names it, and a fact without one
   gets the step 3 rule (source and caveat, no year). The daily job keeps running on that rule.
5. **November refresh and the one regeneration, staged.** Load November through the validated
   loader into staging copies: `scorecard_summary_staging` and the Scorecard rows of
   `school_trend_years_staging`, with per-metric periods, under a release row with
   `is_current = false`. Nothing live changes. If PRD 041 Amendment A's derived facts ship in the
   same regeneration, every school's `inputHash` moves, so drafts cover all 258 public summaries and
   every paragraph changes, not only the 52 that mention Scorecard; the review order below still
   starts with those 52. Generate the drafts against staging, in a
   one-time manual run: the
   daily job's defaults (`INSIGHT_MAX_USD` $1.50 and `INSIGHT_MAX_CALLS` 120,
   `ops-page-refresh.yml:115-116`) are too small for about 258 writer calls plus judges. The owner
   reviews drafts in batches with `tools/insights/review.py`; the 52 that mention Scorecard come
   first. When those 52 are approved, one transaction swaps `scorecard_summary` and the Scorecard
   trend rows for their staging copies, flips `is_current`, and publishes every approved draft.
   Then the caches rebuild (browser rows, `school_merit_profile_cache`, `site_stats_cache`, the
   /discover bundle) and pages revalidate (`tools/ops/revalidate_pages.py --all`). A school whose
   draft is still waiting keeps its old paragraph, which by then has no Scorecard year in it and
   no figure that the switch changes. During the review window the daily job writes only to
   `school_insight_drafts` for schools with new CDS documents, against live data, as today.

## Acceptance criteria

- Loader tests: every failing fixture above exits non-zero with a message naming the variable or
  dictionary. The June 2026 reload passes checks 2, 4 and 5, and the population check (3) at ≥99%.
- `select count(*) from scorecard_summary where release_id is null` = 0, and every column the loader
  writes has a provenance row for every release a row names. The June load's inventory is the table
  under Retained rows.
- Follow-up, not step 1: every surface that shows a row with `is_current_release = false` says which
  release it came from.
- `grep -rn scorecard_data_year web/src` matches only the compatibility layer and tests.
- The school page for Purdue shows net price with "2023–24 school year" (June data) and earnings
  with "students who started in 2009–10 or 2010–11, earnings in 2020 and 2021 (2022 dollars)". The API
  `/api/schools/purdue/facts` returns the same in `provenance`.
- Other consumers: Browse and compare show per-field periods; /discover reasons and the Shortlist
  Briefing print each figure's period; the Browse CSV has per-field period columns; MCP and
  `llms.txt` carry `provenance`. An IPEDS fallback cell in Browse shows IPEDS, not Scorecard.
  A field stored `unverified` renders "period not verified" with no year (fixture page).
- Summaries, step 2: a fixture school with a draft that is not auto-published keeps its public
  paragraph.
- Summaries, step 3: in public rows, no sentence whose tagged copy cites a Scorecard fact contains an
  academic year (`20\d\d[–-]\d\d`), checked per sentence from the tagged copy, not by a text
  pattern over the whole paragraph: 44 of the 52 paragraphs correctly use "2022–23" for IPEDS and
  CDS figures. `source_summary ~ 'Scorecard 2022[–-]23'` counts 0, and the set of public `school_id`s is
  unchanged (compared as a set, not a count).
- Summaries, step 5: every school public before the switch is still public after it, and each of
  the 52 that mention Scorecard shows an approved draft naming each Scorecard fact's own period.

## Owner decisions

1. **Sequence.** (a) Display layer on June data, pending-draft slot, interim text patch, writer
   periods, then November plus one staged summary regeneration [recommended]; (b) load November first, then build provenance on November
   data only (one less backfill, but a week or more of November values under the wrong label).
2. **Interim patch for the 49 paragraphs.** (a) Mechanical edit that drops the wrong year, listed
   for review [recommended]; (b) hide Scorecard sentences until regeneration; (c) leave them until
   regeneration.
3. **Storage for pending summaries.** (a) Separate `school_insight_drafts` table [recommended,
   smallest change to the serving path]; (b) a version column on `school_insights`.

## Risks

- **Dictionary replaced in place.** Federal files are overwritten without version numbers. The loader
  archives the dictionary and records hashes; the archived copies used here are Wayback Machine
  `id_` captures from 2026-05-05 and 2026-08-30.
- **Directory loader.** `load_directory.py` reads its own copy of the CSV; before it links
  `institution_directory` to a `release_id`, it checks the file's SHA-256 against
  `scorecard_releases.csv_sha256`.
- **Correction releases trip check 2.** Two data files can share one dictionary (the October 15
  and November 2, 2026 files both ship the "Released October 15, 2026" dictionary). If the later
  file changes most values of a column under the same text, check 2 stops the load until someone
  records `--restated-period` with a reason. That is deliberate: a person decides whether it is a
  correction or a new period. Whether October to November does this hasn't been measured yet.
- **New cohort-map phrasing.** Unknown text fails the load. That is a safe failure, but it can delay
  a refresh until a parser is added.
- **Plain labels lose detail.** "Students who started in 2009–10 or 2010–11" hides that the cohort
  counts only federally aided students, employed and not enrolled. The API and source link carry the verbatim cohort text.

## Appendix: consumer list

Found 2026-12-12 on this branch (based on `main`). Tests, fixtures and generated types are excluded.

**Database objects (6):**

- `cds_scorecard` view (`20260420180000_scorecard_pell_remap.sql`)
- `school_merit_profile` view and `school_merit_profile_cache` (`20261108200000_merit_profile_split_academic_criteria.sql`)
- `site_stats_cache` (`20260627133000_materialize_public_serving_paths.sql`)
- `school_browser_rows.scorecard_data_year` and RPC `replace_browser_projection_for_document` (`20261113042100_school_browser_rows_overlay_producer_version.sql`)
- `school_trend_years` (Scorecard level rows; `year_start` from the label)
- `institution_directory.scorecard_data_year` (from `load_directory.py --data-year`)

**Code files found by search (49).** Each file names `scorecard_data_year`, `scorecard_summary`, `cds_scorecard`, `scorecardYear(s)`, a `SCORECARD_` constant, or a `scorecard.<metric>` path. Two of them are one-off spike tools (`tools/discovery/data_spike.py`, `tools/insights/spike/*`):

- `supabase/functions/_shared/archive.ts`
- `supabase/functions/_shared/schools.ts`
- `supabase/functions/browser-search/browser_search.ts`
- `tools/browser_backend/project_browser_data.py`
- `tools/discovery_v2/build_discovery_dataset.py`
- `tools/discovery/build_evidence_bundle.py`
- `tools/discovery/data_spike.py`
- `tools/insights/run_insights.ts`
- `tools/insights/spike/corpus.ts`
- `tools/insights/spike/factsheet.ts`
- `tools/ipeds/build_pricing_power_recipe.py`
- `tools/ipeds/build_pricing_power_starter_xlsx.py`
- `tools/scorecard/build_alignment_gap_recipe.py`
- `tools/scorecard/build_waitlist_recipe.py`
- `tools/scorecard/load_directory.py`
- `tools/scorecard/refresh_summary.py`
- `tools/trends/trend-builder.ts`
- `web/src/app/api/page.tsx`
- `web/src/app/recipes/acceptance-vs-yield/page.tsx`
- `web/src/app/recipes/alignment-gap/page.tsx`
- `web/src/components/EarningsDistribution.tsx`
- `web/src/components/NetPriceByIncome.tsx`
- `web/src/components/OutcomesBand.tsx`
- `web/src/components/OutcomesSection.tsx`
- `web/src/components/SchoolBrowser.tsx`
- `web/src/components/SchoolFactRibbon.tsx`
- `web/src/components/ScorecardVintageNote.tsx`
- `web/src/components/YieldDebtBurdenChart.tsx`
- `web/src/lib/alignment-gap-recipe-data.ts`
- `web/src/lib/browse-schools-server.ts`
- `web/src/lib/browse-schools.ts`
- `web/src/lib/browser-search.ts`
- `web/src/lib/compare/batch.ts`
- `web/src/lib/comparison-insights.ts`
- `web/src/lib/discovery/content/cards.v1.json`
- `web/src/lib/discovery/content/policy.v1.json`
- `web/src/lib/discovery/matchers.ts`
- `web/src/lib/discovery/reasons.ts`
- `web/src/lib/discovery/round-session.ts`
- `web/src/lib/discovery/rounds.ts`
- `web/src/lib/discovery/types.ts`
- `web/src/lib/metric-band.ts`
- `web/src/lib/pricing-power-recipe-analysis.ts`
- `web/src/lib/pricing-power-recipe-data.ts`
- `web/src/lib/public-data.ts`
- `web/src/lib/queries.ts`
- `web/src/lib/trend-gates.ts`
- `web/src/lib/types.ts`
- `web/src/lib/waitlist-recipe-data.ts`

**Code files found by reading (14).** These carry Scorecard figures or their wording without any of those names: the insight writer and checks, the API and agent documentation, compare payloads, and the /discover dataset, CSV and Shortlist Briefing:

- `web/src/lib/compare/compact.ts`
- `web/src/lib/school-insights.ts`
- `web/src/lib/llms-txt.ts`
- `web/src/lib/mcp/manifest.ts`
- `web/src/app/openapi.json/route.ts`
- `tools/insights/fact_sheet.ts`
- `tools/insights/writer.ts`
- `tools/insights/checks.ts`
- `web/src/lib/discovery-csv.ts`
- `web/src/components/discovery/ShortlistBriefing.tsx`
- `web/src/lib/discovery-prompt.ts`
- `web/src/components/MeritProfileCard.tsx`
- `web/src/components/discover/RoundsStep.tsx`
- `web/public/discovery/evidence-v1.json`
