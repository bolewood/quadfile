-- PRD 050: readers of scorecard_summary honour retained rows (schools the
-- current Scorecard release dropped: release_id set, is_current_release false).
--
--  * site_stats_cache counts only current rows, and takes the vintage and
--    refresh date from them. Before the first load every row has a null
--    release_id and all of them count.
--  * cds_scorecard and school_merit_profile carry the marker, so API users can
--    tell an older release's values apart.
--
-- Depends on 20261213000000. Changes no data.
begin;
set local lock_timeout = '5s';

drop materialized view if exists public.site_stats_cache;

create materialized view public.site_stats_cache as
with manifest as (
  select *
  from public.cds_manifest
  where participation_status not in ('withdrawn', 'verified_absent')
    and removed_at is null
),
manifest_stats as (
  select
    count(distinct school_id)::integer as total_schools,
    count(*)::integer as total_documents,
    min(canonical_year) filter (where canonical_year ~ '^[0-9]{4}') as earliest_year,
    max(canonical_year) filter (where canonical_year ~ '^[0-9]{4}') as latest_year,
    count(*) filter (where extraction_status = 'extracted')::integer as extracted_count
  from manifest
),
queryable_stats as (
  select
    count(*)::integer as queryable_field_count,
    max(updated_at) as queryable_field_updated_at
  from public.cds_fields
  where year_start >= 2024
),
browser_stats as (
  select
    count(*)::integer as browser_row_count,
    count(*) filter (where sub_institutional is null)::integer as browser_primary_row_count,
    count(distinct school_id) filter (where sub_institutional is null)::integer as browser_school_count,
    max(updated_at) as browser_updated_at
  from public.school_browser_rows
  where year_start >= 2024
),
current_scorecard as (
  select scorecard_data_year, refreshed_at
  from public.scorecard_summary
  where is_current_release or release_id is null
),
scorecard_latest as (
  select
    scorecard_data_year,
    refreshed_at
  from current_scorecard
  order by scorecard_data_year desc nulls last, refreshed_at desc
  limit 1
),
scorecard_stats as (
  select count(*)::integer as scorecard_institution_count
  from current_scorecard
),
schema_stats as (
  select count(*)::integer as schema_field_count
  from public.cds_field_definitions
)
select
  1::integer as id,
  manifest_stats.total_schools,
  manifest_stats.total_documents,
  manifest_stats.earliest_year,
  manifest_stats.latest_year,
  manifest_stats.extracted_count,
  case
    when manifest_stats.total_documents > 0
      then round((manifest_stats.extracted_count::numeric / manifest_stats.total_documents) * 100)::integer
    else 0
  end as extraction_pct,
  schema_stats.schema_field_count,
  queryable_stats.queryable_field_count,
  queryable_stats.queryable_field_updated_at,
  browser_stats.browser_row_count,
  browser_stats.browser_primary_row_count,
  browser_stats.browser_school_count,
  browser_stats.browser_updated_at,
  scorecard_stats.scorecard_institution_count,
  scorecard_latest.scorecard_data_year,
  scorecard_latest.refreshed_at as scorecard_refreshed_at,
  now() as refreshed_at
from manifest_stats
cross join schema_stats
cross join queryable_stats
cross join browser_stats
cross join scorecard_stats
left join scorecard_latest on true;

comment on materialized view public.site_stats_cache is
  'One-row public serving cache for homepage/API/browse stats. Refreshed by refresh_site_stats_cache(). Scorecard figures count current-release rows only.';

create unique index site_stats_cache_id_uidx
  on public.site_stats_cache (id);

-- A new relation picks up Supabase's default grants, writes included.
revoke all on table public.site_stats_cache from public, anon, authenticated;
grant select on public.site_stats_cache to anon, authenticated;

-- Columns are only appended, so create or replace keeps the existing grants.
create or replace view public.cds_scorecard
with (security_invoker = true) as
  select
    m.document_id,
    m.school_id,
    m.school_name,
    m.ipeds_id,
    m.canonical_year                    as cds_year,
    m.source_format,
    m.extraction_status,
    m.data_quality_flag,
    m.latest_canonical_artifact_id,
    m.source_storage_path,
    sc.scorecard_data_year,
    sc.earnings_10yr_median,
    sc.earnings_10yr_p25,
    sc.earnings_10yr_p75,
    sc.median_debt_completers,
    sc.median_debt_monthly_payment,
    sc.avg_net_price,
    sc.net_price_0_30k,
    sc.net_price_30k_48k,
    sc.net_price_48k_75k,
    sc.net_price_75k_110k,
    sc.net_price_110k_plus,
    sc.graduation_rate_6yr,
    sc.grad_rate_pell,
    sc.repayment_rate_3yr,
    sc.default_rate_3yr,
    sc.pell_grant_rate,
    sc.federal_loan_rate,
    sc.first_generation_share,
    sc.median_family_income,
    sc.retention_rate_ft,
    sc.endowment_end,
    sc.instructional_expenditure_fte,
    sc.release_id,
    sc.is_current_release,
    (select r.release_id from public.scorecard_releases r where r.is_current) as current_release_id
  from public.cds_manifest m
  left join public.scorecard_summary sc
    on sc.ipeds_id = m.ipeds_id;

-- The cache is not rebuilt: the marker is joined as the view is read.
create or replace view public.school_merit_profile
with (security_invoker = true) as
  select
    c.*,
    sc.release_id,
    sc.is_current_release,
    (select r.release_id from public.scorecard_releases r where r.is_current) as current_release_id
  from public.school_merit_profile_cache c
  left join public.scorecard_summary sc
    on sc.ipeds_id = c.ipeds_id;

commit;
