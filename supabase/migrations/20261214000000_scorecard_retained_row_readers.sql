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
--
-- Lock-safe: both caches are built under temporary names first, which locks
-- none of the relations the site reads. Only the swap at the end takes
-- ACCESS EXCLUSIVE locks. It waits at most 5 s for them; if a reader is in the
-- way, the whole file rolls back and can simply be run again. Apply after
-- 20261213000000. Backward-compatible with code that predates PRD 050 readers:
-- columns are only appended.

begin;

drop materialized view if exists public.site_stats_cache_new;

create materialized view public.site_stats_cache_new as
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

comment on materialized view public.site_stats_cache_new is
  'One-row public serving cache for homepage/API/browse stats. Refreshed by refresh_site_stats_cache(). Scorecard figures count current-release rows only.';

create unique index site_stats_cache_new_id_uidx
  on public.site_stats_cache_new (id);

-- A new relation picks up Supabase's default grants, writes included.
revoke all on table public.site_stats_cache_new from public, anon, authenticated;
grant select on public.site_stats_cache_new to anon, authenticated;

-- The merit cache keeps CDS fields only. The view reads the Scorecard values and
-- their release marker together from the live summary, so a load can't leave a
-- cached value beside a newer marker. The view keeps its columns and their
-- order. The cache definition is 20261108200000's without the Scorecard join.
drop materialized view if exists public.school_merit_profile_cache_new;

create materialized view public.school_merit_profile_cache_new as
with latest_primary as (
  select distinct on (sbr.school_id)
    sbr.*
  from public.school_browser_rows sbr
  where sbr.year_start >= 2024
    and sbr.sub_institutional is null
  order by
    sbr.school_id,
    sbr.year_start desc,
    sbr.document_id
),
section_h as (
  select
    f.document_id,

    max(f.value_num) filter (where f.field_id = 'H.201' and f.value_status = 'reported') as first_year_ft_students,
    max(f.value_num) filter (where f.field_id = 'H.214' and f.value_status = 'reported') as all_ft_undergrads,

    max(f.value_num) filter (where f.field_id = 'H.109' and f.value_status = 'reported') as need_grants_total,
    max(f.value_num) filter (where f.field_id = 'H.121' and f.value_status = 'reported') as non_need_grants_total,

    max(f.value_num) filter (where f.field_id = 'H.204' and f.value_status = 'reported') as aid_recipients_first_year_ft,
    max(f.value_num) filter (where f.field_id = 'H.217' and f.value_status = 'reported') as aid_recipients_all_ft,
    max(f.value_num) filter (where f.field_id = 'H.210' and f.value_status = 'reported') as avg_aid_package_first_year_ft,
    max(f.value_num) filter (where f.field_id = 'H.223' and f.value_status = 'reported') as avg_aid_package_all_ft,
    max(f.value_num) filter (where f.field_id = 'H.211' and f.value_status = 'reported') as avg_need_grant_first_year_ft,
    max(f.value_num) filter (where f.field_id = 'H.224' and f.value_status = 'reported') as avg_need_grant_all_ft,
    max(f.value_num) filter (where f.field_id = 'H.212' and f.value_status = 'reported') as avg_need_self_help_first_year_ft,
    max(f.value_num) filter (where f.field_id = 'H.225' and f.value_status = 'reported') as avg_need_self_help_all_ft,

    max(f.value_num) filter (where f.field_id = 'H.2A01' and f.value_status = 'reported') as non_need_aid_recipients_first_year_ft,
    max(f.value_num) filter (where f.field_id = 'H.2A02' and f.value_status = 'reported') as avg_non_need_grant_first_year_ft,
    max(f.value_num) filter (where f.field_id = 'H.2A05' and f.value_status = 'reported') as non_need_aid_recipients_all_ft,
    max(f.value_num) filter (where f.field_id = 'H.2A06' and f.value_status = 'reported') as avg_non_need_grant_all_ft,

    bool_or(
      coalesce(f.value_bool, false)
      or lower(coalesce(f.value_text, '')) in ('x', 'yes', 'true', 'checked')
      or coalesce(f.value_num, 0) <> 0
    ) filter (where f.field_id = 'H.601' and f.value_status = 'reported') as institutional_need_aid_nonresident,
    bool_or(
      coalesce(f.value_bool, false)
      or lower(coalesce(f.value_text, '')) in ('x', 'yes', 'true', 'checked')
      or coalesce(f.value_num, 0) <> 0
    ) filter (where f.field_id = 'H.602' and f.value_status = 'reported') as institutional_non_need_aid_nonresident,
    max(f.value_num) filter (where f.field_id = 'H.605' and f.value_status = 'reported') as avg_international_aid,
    bool_or(
      coalesce(f.value_bool, false)
      or lower(coalesce(f.value_text, '')) in ('x', 'yes', 'true', 'checked')
      or coalesce(f.value_num, 0) <> 0
    ) filter (where f.field_id in ('H.1401', 'H.1411') and f.value_status = 'reported') as institutional_aid_academics,
    bool_or(
      coalesce(f.value_bool, false)
      or lower(coalesce(f.value_text, '')) in ('x', 'yes', 'true', 'checked')
      or coalesce(f.value_num, 0) <> 0
    ) filter (where f.field_id in ('H.1401') and f.value_status = 'reported') as merit_criteria_academics,
    bool_or(
      coalesce(f.value_bool, false)
      or lower(coalesce(f.value_text, '')) in ('x', 'yes', 'true', 'checked')
      or coalesce(f.value_num, 0) <> 0
    ) filter (where f.field_id in ('H.1411') and f.value_status = 'reported') as need_criteria_academics,

    count(distinct f.field_id) filter (
      where f.field_id in ('H.204', 'H.210', 'H.211', 'H.2A01', 'H.2A02')
        and f.value_status = 'reported'
        and (f.value_num is not null or f.value_bool is not null or nullif(f.value_text, '') is not null)
    )::integer as cds_merit_core_count,
    count(distinct f.field_id) filter (
      where f.field_id in (
        'H.201', 'H.214', 'H.109', 'H.121', 'H.204', 'H.217',
        'H.210', 'H.223', 'H.211', 'H.224', 'H.212', 'H.225',
        'H.2A01', 'H.2A02', 'H.2A05', 'H.2A06',
        'H.601', 'H.602', 'H.605', 'H.1401', 'H.1411'
      )
        and f.value_status = 'reported'
        and (f.value_num is not null or f.value_bool is not null or nullif(f.value_text, '') is not null)
    )::integer as cds_merit_field_count
  from public.cds_fields f
  inner join latest_primary lp
    on lp.document_id = f.document_id
  where f.field_id in (
    'H.201', 'H.214', 'H.109', 'H.121', 'H.204', 'H.217',
    'H.210', 'H.223', 'H.211', 'H.224', 'H.212', 'H.225',
    'H.2A01', 'H.2A02', 'H.2A05', 'H.2A06',
    'H.601', 'H.602', 'H.605', 'H.1401', 'H.1411'
  )
  group by f.document_id
)
select
  lp.document_id,
  lp.school_id,
  lp.school_name,
  lp.sub_institutional,
  lp.ipeds_id,
  lp.canonical_year,
  lp.year_start,
  lp.schema_version,
  lp.source_format,
  lp.producer,
  lp.producer_version,
  lp.data_quality_flag,
  lp.archive_url,

  h.first_year_ft_students,
  h.all_ft_undergrads,
  h.need_grants_total,
  h.non_need_grants_total,
  h.aid_recipients_first_year_ft,
  h.aid_recipients_all_ft,
  h.avg_aid_package_first_year_ft,
  h.avg_aid_package_all_ft,
  h.avg_need_grant_first_year_ft,
  h.avg_need_grant_all_ft,
  h.avg_need_self_help_first_year_ft,
  h.avg_need_self_help_all_ft,
  h.non_need_aid_recipients_first_year_ft,
  h.avg_non_need_grant_first_year_ft,
  h.non_need_aid_recipients_all_ft,
  h.avg_non_need_grant_all_ft,
  case
    when h.first_year_ft_students > 0 and h.non_need_aid_recipients_first_year_ft is not null
      then h.non_need_aid_recipients_first_year_ft / h.first_year_ft_students
    else null
  end as non_need_aid_share_first_year_ft,
  case
    when h.all_ft_undergrads > 0 and h.non_need_aid_recipients_all_ft is not null
      then h.non_need_aid_recipients_all_ft / h.all_ft_undergrads
    else null
  end as non_need_aid_share_all_ft,
  h.institutional_need_aid_nonresident,
  h.institutional_non_need_aid_nonresident,
  h.avg_international_aid,
  h.institutional_aid_academics,
  h.merit_criteria_academics,
  h.need_criteria_academics,
  coalesce(h.cds_merit_core_count, 0) as cds_merit_core_count,
  coalesce(h.cds_merit_field_count, 0) as cds_merit_field_count,
  case
    when coalesce(h.cds_merit_core_count, 0) >= 4 and h.avg_non_need_grant_first_year_ft is not null then 'strong'
    when coalesce(h.cds_merit_core_count, 0) >= 3 then 'partial'
    when coalesce(h.cds_merit_field_count, 0) > 0 then 'limited'
    else 'missing'
  end as merit_profile_quality
from latest_primary lp
left join section_h h
  on h.document_id = lp.document_id;

comment on materialized view public.school_merit_profile_cache_new is
  'Materialized latest primary 2024-25+ CDS Section H merit/need-aid facts per school. CDS fields only; read Scorecard fields from school_merit_profile.';

create unique index school_merit_profile_cache_new_school_uidx
  on public.school_merit_profile_cache_new (school_id);

create unique index school_merit_profile_cache_new_document_uidx
  on public.school_merit_profile_cache_new (document_id);

revoke all on table public.school_merit_profile_cache_new from public, anon, authenticated;
grant select on public.school_merit_profile_cache_new to anon, authenticated;

-- The swap. Nothing above locks a relation that is being served.
set local lock_timeout = '5s';

drop materialized view public.site_stats_cache;
alter materialized view public.site_stats_cache_new rename to site_stats_cache;
alter index public.site_stats_cache_new_id_uidx rename to site_stats_cache_id_uidx;

drop view if exists public.school_merit_profile;
drop materialized view if exists public.school_merit_profile_cache;
alter materialized view public.school_merit_profile_cache_new rename to school_merit_profile_cache;
alter index public.school_merit_profile_cache_new_school_uidx rename to school_merit_profile_cache_school_uidx;
alter index public.school_merit_profile_cache_new_document_uidx rename to school_merit_profile_cache_document_uidx;

create view public.school_merit_profile
with (security_invoker = true) as
  select
    c.document_id,
    c.school_id,
    c.school_name,
    c.sub_institutional,
    c.ipeds_id,
    c.canonical_year,
    c.year_start,
    c.schema_version,
    c.source_format,
    c.producer,
    c.producer_version,
    c.data_quality_flag,
    c.archive_url,
    c.first_year_ft_students,
    c.all_ft_undergrads,
    c.need_grants_total,
    c.non_need_grants_total,
    c.aid_recipients_first_year_ft,
    c.aid_recipients_all_ft,
    c.avg_aid_package_first_year_ft,
    c.avg_aid_package_all_ft,
    c.avg_need_grant_first_year_ft,
    c.avg_need_grant_all_ft,
    c.avg_need_self_help_first_year_ft,
    c.avg_need_self_help_all_ft,
    c.non_need_aid_recipients_first_year_ft,
    c.avg_non_need_grant_first_year_ft,
    c.non_need_aid_recipients_all_ft,
    c.avg_non_need_grant_all_ft,
    c.non_need_aid_share_first_year_ft,
    c.non_need_aid_share_all_ft,
    c.institutional_need_aid_nonresident,
    c.institutional_non_need_aid_nonresident,
    c.avg_international_aid,
    c.institutional_aid_academics,
    c.merit_criteria_academics,
    c.need_criteria_academics,
    c.cds_merit_core_count,
    c.cds_merit_field_count,
    c.merit_profile_quality,
    sc.scorecard_data_year,
    sc.earnings_6yr_median,
    sc.earnings_8yr_median,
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
    sc.pell_grant_rate,
    sc.federal_loan_rate,
    sc.retention_rate_ft,
    sc.release_id,
    sc.is_current_release,
    (select r.release_id from public.scorecard_releases r where r.is_current) as current_release_id
  from public.school_merit_profile_cache c
  left join public.scorecard_summary sc
    on sc.ipeds_id = c.ipeds_id;

comment on view public.school_merit_profile is
  'Latest primary 2024-25+ CDS Section H merit/need-aid facts per school, with College Scorecard affordability and outcomes fields and the release they came from.';

revoke all on table public.school_merit_profile from public, anon, authenticated;
grant select on public.school_merit_profile to anon, authenticated;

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

commit;
