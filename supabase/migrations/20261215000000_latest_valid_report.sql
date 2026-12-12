-- One definition of a school's latest valid report (issue #709).
-- Spec and evidence: docs/latest-valid-report.md. Mirrors, held together by
-- tests/fixtures/latest_report_cases.json: web/src/lib/latest-report.ts (the
-- school page) and tools/common/latest_report.py (pipeline tools).
--
-- Apply from main after merge. No data is written by the views; the coverage
-- table changes at its next refresh.

begin;

-- Reviewed retired slugs. SQL cannot read web/src/data/school-redirects.json,
-- so the list is repeated here; tools/common/test_latest_report.py fails when
-- the two differ. A new retired slug needs a migration replacing this function.
create or replace function public.cds_retired_school_aliases()
returns table (alias text)
language sql
immutable
set search_path = public
as $$
  values
    ('california-institute-of-technology'),
    ('georgia-institute-of-technology-main-campus'),
    ('rutgers-university-new-brunswick'),
    ('texas-a-and-m-university-college-station'),
    ('tufts-university'),
    ('tulane-university-of-louisiana'),
    ('university-of-chicago'),
    ('university-of-virginia-main-campus'),
    ('university-of-washington-seattle-campus'),
    ('virginia-polytechnic-institute-and-state-university')
$$;

-- Every public document, filed under the school that serves it, merged the way
-- the school page merges alias slugs (web/src/lib/school-alias.ts).
create or replace view public.cds_report_documents
with (security_invoker = true) as
with
  resolved_alias as (
    -- resolveCanonicalSchoolId: one primary target wins; with no primary, the
    -- only target; otherwise the alias is ambiguous and is not merged.
    select
      x.alias,
      case
        when count(distinct x.school_id) filter (where x.is_primary) = 1
          then min(x.school_id) filter (where x.is_primary)
        when count(distinct x.school_id) filter (where x.is_primary) = 0
             and count(distinct x.school_id) = 1
          then min(x.school_id)
      end as canonical
    from public.institution_slug_crosswalk x
    group by x.alias
  ),
  school_ipeds as (
    select
      x.school_id,
      coalesce(
        min(nullif(x.ipeds_id, '')) filter (where x.is_primary),
        min(nullif(x.ipeds_id, ''))
      ) as ipeds_id
    from public.institution_slug_crosswalk x
    group by x.school_id
  ),
  public_docs as (
    select
      d.*,
      coalesce(r.canonical, d.school_id) as served_school_id,
      coalesce(d.detected_year, d.cds_year) as canonical_year
    from public.cds_documents d
    left join resolved_alias r on r.alias = d.school_id
    where d.removed_at is null
      and coalesce(d.participation_status, '') not in ('withdrawn', 'verified_absent')
      and d.school_id not in (select t.alias from public.cds_retired_school_aliases() t)
  ),
  with_ipeds as (
    select
      p.*,
      p.school_id = p.served_school_id as is_own,
      coalesce(
        s.ipeds_id,
        min(nullif(p.ipeds_id, '')) filter (where p.school_id = p.served_school_id)
          over (partition by p.served_school_id)
      ) as served_ipeds_id
    from public_docs p
    left join school_ipeds s on s.school_id = p.served_school_id
  ),
  slotted as (
    -- An alias with a different IPEDS id is a different institution.
    select
      w.*,
      bool_or(w.is_own) over slot as slot_has_own,
      bool_or(w.is_own and (w.extraction_status = 'extracted') is true) over slot as own_extracted,
      bool_or(not w.is_own and (w.extraction_status = 'extracted') is true) over slot as alias_extracted,
      row_number() over (
        partition by w.served_school_id, w.canonical_year, coalesce(w.sub_institutional, ''), w.is_own
        order by (w.extraction_status = 'extracted') is true desc, w.school_id, w.id
      ) as side_rank
    from with_ipeds w
    where w.is_own
       or nullif(w.ipeds_id, '') is null
       or w.served_ipeds_id is null
       or w.ipeds_id = w.served_ipeds_id
    window slot as (partition by w.served_school_id, w.canonical_year, coalesce(w.sub_institutional, ''))
  )
select
  s.served_school_id as school_id,
  s.school_id as source_school_id,
  s.id as document_id,
  s.school_name,
  s.ipeds_id,
  s.sub_institutional,
  s.cds_year,
  s.detected_year,
  s.canonical_year,
  case when s.canonical_year ~ '^[0-9]{4}-[0-9]{2}$' then s.canonical_year end as report_year,
  s.extraction_status,
  s.participation_status,
  s.source_url,
  s.source_format,
  s.data_quality_flag,
  s.discovered_at,
  -- No flag, or one the site lists (PUBLIC_LISTED_QUALITY_FLAGS). A flag
  -- added later excludes the document until it is named here.
  coalesce(s.data_quality_flag, '') in ('', 'low_coverage') as is_valid
from slotted s
where case
  when s.slot_has_own and (s.own_extracted or not s.alias_extracted) then s.is_own
  else not s.is_own and s.side_rank = 1
end;

comment on view public.cds_report_documents is
  'Public CDS documents keyed by the school that serves them, alias slugs merged as the school page merges them. report_year is null for undated documents; is_valid is true only with no flag or low_coverage. See docs/latest-valid-report.md.';

-- One row per school: its latest valid report. The newest year; within a year
-- the whole-institution filing wins over a sub-institution's.
create or replace view public.cds_latest_valid_report
with (security_invoker = true) as
select distinct on (r.school_id) r.*
from public.cds_report_documents r
where r.is_valid and r.report_year is not null
order by
  r.school_id,
  r.report_year desc,
  (r.sub_institutional is not null),
  (r.extraction_status = 'extracted') is true desc,
  r.document_id;

comment on view public.cds_latest_valid_report is
  'The one definition of a school''s latest valid report. See docs/latest-valid-report.md.';

-- PRD 029's daily-escalation clock: the timestamp of the school's latest valid
-- whole-institution report. Replaces 20260818120000, which took the highest
-- year text of any row, so an "unknown", hidden or blank row set the clock.
create or replace function public.publish_alert_freshness_anchors(p_school_ids text[])
returns table(school_id text, freshness_at timestamptz)
language sql
stable
security invoker
set search_path = public
as $$
  select distinct on (r.school_id)
    r.school_id,
    coalesce(
      d.source_modification_date,
      d.source_creation_date,
      d.source_http_last_modified,
      d.discovered_at
    ) as freshness_at
  from public.cds_report_documents r
  join public.cds_documents d on d.id = r.document_id
  where r.school_id = any(p_school_ids)
    and r.is_valid
    and r.report_year is not null
    and r.sub_institutional is null
  order by
    r.school_id,
    r.report_year desc,
    (r.extraction_status = 'extracted') is true desc,
    r.document_id;
$$;

revoke all on function public.publish_alert_freshness_anchors(text[]) from public;
grant execute on function public.publish_alert_freshness_anchors(text[]) to service_role;

revoke all on function public.cds_retired_school_aliases() from public;
grant execute on function public.cds_retired_school_aliases() to anon, authenticated, service_role;
grant select on public.cds_report_documents to anon, authenticated, service_role;
grant select on public.cds_latest_valid_report to anon, authenticated, service_role;

-- institution_cds_coverage reads the definition. Body otherwise as 20261210120000.
create or replace function public.refresh_institution_cds_coverage()
returns table (rows_written int, duration_ms int)
language plpgsql
security invoker
set search_path = public
as $$
declare
  started timestamptz := clock_timestamp();
  written int;
begin
  perform pg_advisory_xact_lock(hashtext('public.refresh_institution_cds_coverage'));

  drop table if exists pg_temp.coverage_refresh_staging;
  create temp table coverage_refresh_staging (
    like public.institution_cds_coverage including defaults
  ) on commit drop;

  with
    -- Years, documents and aliases come from the one definition (#709).
    cds_extracted as (
      select distinct on (school_id)
        school_id,
        report_year          as latest_extracted_year,
        document_id          as latest_document_id,
        source_url           as latest_extracted_source_url
      from public.cds_report_documents
      where is_valid
        and report_year is not null
        and extraction_status = 'extracted'
      order by school_id, report_year desc, (sub_institutional is not null), document_id
    ),
    cds_found as (
      select distinct on (school_id)
        school_id,
        report_year          as latest_found_year,
        extraction_status    as latest_found_extraction_status
      from public.cds_report_documents
      where is_valid
        and report_year is not null
        and source_url is not null
      order by school_id, report_year desc, (sub_institutional is not null),
        (extraction_status = 'extracted') is true desc, document_id
    ),
    -- Schools with at least one valid dated document.
    visible_docs as (
      select distinct school_id
      from public.cds_report_documents
      where is_valid
        and report_year is not null
    ),
    queue_latest as (
      select distinct on (school_id)
        school_id,
        last_outcome,
        processed_at
      from public.archive_queue
      where status in ('done', 'failed_permanent')
        and last_outcome is not null
        and processed_at is not null
      order by school_id, processed_at desc
    ),
    crosswalk_aliases as (
      select
        ipeds_id,
        array_agg(distinct alias) filter (where source <> 'redirect') as aliases
      from public.institution_slug_crosswalk
      group by ipeds_id
    ),
    -- Search-only aliases (issue #680). Search reads them; nothing resolves URLs with them.
    search_aliases as (
      select
        ipeds_id,
        array_agg(distinct alias) as aliases
      from public.institution_search_alias
      group by ipeds_id
    ),
    resolved_raw as (
      select
        d.ipeds_id,
        d.school_id,
        d.school_name,
        d.city,
        d.state,
        d.website_url,
        d.undergraduate_enrollment,
        d.scorecard_data_year,
        array(
          select distinct u.alias
          from unnest(
            coalesce(ca.aliases, '{}'::text[]) || coalesce(sa.aliases, '{}'::text[])
          ) as u(alias)
          where u.alias is not null
          order by u.alias
        )                                                 as aliases,
        ce.latest_extracted_year,
        ce.latest_document_id,
        ce.latest_extracted_source_url,
        cf.latest_found_year,
        cf.latest_found_extraction_status,
        q.last_outcome,
        q.processed_at                                    as last_checked_at,
        o.public_note                                     as override_note,
        coalesce(
          o.status,
          public.derive_coverage_status(
            d.in_scope,
            ce.latest_extracted_year,
            cf.latest_found_year,
            cf.latest_found_extraction_status,
            case
              when vd.school_id is null
                   and q.last_outcome in ('inserted', 'refreshed',
                                          'unchanged_verified', 'unchanged_repaired')
                then 'no_pdfs_found'
              else q.last_outcome
            end
          )
        )                                                 as derived_status
      from public.institution_directory d
      left join cds_extracted ce on ce.school_id = d.school_id
      left join cds_found cf on cf.school_id = d.school_id
      left join queue_latest q on q.school_id = d.school_id
      left join visible_docs vd on vd.school_id = d.school_id
      left join crosswalk_aliases ca on ca.ipeds_id = d.ipeds_id
      left join search_aliases sa on sa.ipeds_id = d.ipeds_id
      left join public.institution_cds_coverage_overrides o on o.ipeds_id = d.ipeds_id
    ),
    resolved as (
      select
        ipeds_id,
        school_id,
        school_name,
        city,
        state,
        website_url,
        undergraduate_enrollment,
        scorecard_data_year,
        aliases,
        latest_extracted_year,
        latest_document_id,
        latest_extracted_source_url,
        latest_found_year,
        latest_found_extraction_status,
        last_outcome,
        last_checked_at,
        override_note,
        case
          when derived_status = 'cds_available_current'
               and (latest_extracted_year is null
                    or latest_extracted_year < public.cds_freshness_floor())
            then case
              when latest_extracted_year is null
                then 'no_public_cds_found'::public.coverage_status_t
              else 'cds_available_stale'::public.coverage_status_t
            end
          when derived_status = 'cds_available_stale'
               and latest_extracted_year is not null
               and latest_extracted_year >= public.cds_freshness_floor()
            then 'cds_available_current'::public.coverage_status_t
          else derived_status
        end as coverage_status
      from resolved_raw
    )
  insert into coverage_refresh_staging (
    ipeds_id,
    school_id,
    school_name,
    aliases,
    city,
    state,
    website_url,
    undergraduate_enrollment,
    scorecard_data_year,
    coverage_status,
    coverage_label,
    coverage_summary,
    latest_available_cds_year,
    latest_found_cds_year,
    latest_attempted_year,
    latest_document_id,
    latest_public_source_url,
    latest_field_count,
    last_checked_at,
    can_submit_source,
    search_text,
    updated_at
  )
  select
    ipeds_id,
    school_id,
    school_name,
    aliases,
    city,
    state,
    website_url,
    undergraduate_enrollment,
    scorecard_data_year,
    coverage_status,
    public.coverage_status_label(coverage_status),
    public.coverage_status_summary(
      school_name,
      coverage_status,
      latest_extracted_year,
      latest_found_year,
      last_outcome,
      override_note
    ),
    latest_extracted_year                                          as latest_available_cds_year,
    latest_found_year                                              as latest_found_cds_year,
    latest_found_year                                              as latest_attempted_year,
    latest_document_id,
    case
      when coverage_status = 'cds_available_current'
        then latest_extracted_source_url
      else null
    end                                                            as latest_public_source_url,
    null::integer                                                  as latest_field_count,
    last_checked_at,
    coverage_status in (
      'no_public_cds_found',
      'source_not_automatically_accessible',
      'not_checked'
    )                                                              as can_submit_source,
    lower(
      school_name
      || ' ' || coalesce(array_to_string(aliases, ' '), '')
      || ' ' || coalesce(city, '')
      || ' ' || coalesce(state, '')
    )                                                              as search_text,
    now()                                                          as updated_at
  from resolved;

  delete from public.institution_cds_coverage where true;
  insert into public.institution_cds_coverage
  select * from coverage_refresh_staging;

  get diagnostics written = row_count;
  drop table if exists pg_temp.coverage_refresh_staging;

  return query select
    written,
    extract(milliseconds from clock_timestamp() - started)::int;
end;
$$;

revoke all on function public.refresh_institution_cds_coverage() from public;
revoke all on function public.refresh_institution_cds_coverage() from anon, authenticated;
grant execute on function public.refresh_institution_cds_coverage() to service_role;

commit;
