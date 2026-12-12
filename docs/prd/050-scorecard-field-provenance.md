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
`--apply` against production waits for the reader changes below to be deployed and migration
`20261214000000_scorecard_retained_row_readers.sql` to be applied.

**Readers of `scorecard_summary`.** A retained row has a non-null `release_id` and
`is_current_release = false`. Before the first load no row does, so nothing changes until then.

| Reader | What it does with a retained row |
|---|---|
| School page, directory-only page, year page | Shows the values with "From the March 2026 Scorecard release; the June 2026 release no longer includes this school."; band cells, tiles and the lead name the March 2026 release |
| Stored Scorecard trend rows on the hub | Hidden for a retained school until the next trend rebuild |
| Merit profile card (net price) | Same sentence in the card |
| API facts, compare, MCP (`lib/public-data.ts`, `lib/compare/compact.ts`) | Sentence in the quality note; `release_id` and `is_current_release: false` on the source |
| Site stats (`lib/queries.ts`, `site_stats_cache`) | Not counted; vintage and refresh date come from current rows |
| `scorecard_summary`, `cds_scorecard`, `school_merit_profile` over PostgREST | `release_id`, `is_current_release` (and `current_release_id` on the two views); documented on `/api` |
| Browse fallback rows, browser projection (`school_browser_rows`) | Scorecard values left out: table cells, filters and sorts have no room for the sentence |
| Trend builder | No Scorecard trend rows |
| Recipe builders (alignment gap, pricing power, waitlist), discovery dataset input | Left out at the next regeneration |
| Match and insight peer grouping (`carnegie_basic` only) | Unchanged: a classification, not a shown figure, and only for schools with a CDS |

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
