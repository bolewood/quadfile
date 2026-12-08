-- Prevent derive_coverage_status() from returning cds_available_current when
-- p_latest_extracted_year IS NULL, and add legacy/macro Excel MIME types to
-- the sources bucket allowlist.
--
-- Why: 29 institutions (including Wagner College, Rowan University, and
-- Sonoma State) had only a non-canonical cds_year='unknown' document while
-- archive_queue held a 'found' outcome ('inserted', etc.). With
-- p_latest_extracted_year IS NULL and p_latest_found_year IS NULL, the final
-- `else 'cds_available_current'` branch fired even though has_cds
-- (latest_available_cds_year IS NOT NULL) was false.

begin;

create or replace function public.derive_coverage_status(
  p_in_scope boolean,
  p_latest_extracted_year text,
  p_latest_found_year text,
  p_latest_found_extraction_status text,
  p_last_outcome text
)
returns public.coverage_status_t
language sql
immutable
set search_path = public
as $$
  select case
    when p_in_scope = false then 'out_of_scope'::public.coverage_status_t

    -- Latest discovery FOUND a source (or re-confirmed one).
    -- Never return cds_available_current without a non-null extracted year.
    when p_last_outcome in ('inserted', 'refreshed', 'unchanged_verified', 'unchanged_repaired') then
      case
        when p_latest_extracted_year is not null
             and (p_latest_found_year is null
                  or p_latest_extracted_year >= p_latest_found_year)
          then 'cds_available_current'::public.coverage_status_t
        when p_latest_found_extraction_status = 'failed'
             and p_latest_extracted_year is not null
             and p_latest_found_year > p_latest_extracted_year
          then 'latest_found_extract_failed_with_prior_available'::public.coverage_status_t
        when p_latest_found_extraction_status = 'failed'
          then 'extract_failed'::public.coverage_status_t
        when p_latest_found_extraction_status in ('discovered', 'extraction_pending')
          then 'cds_found_processing'::public.coverage_status_t
        when p_latest_extracted_year is not null
          then 'cds_available_current'::public.coverage_status_t
        else 'no_public_cds_found'::public.coverage_status_t
      end

    -- Latest discovery FOUND NOTHING / SOURCE GONE.
    when p_last_outcome in ('marked_removed', 'no_pdfs_found', 'dead_url',
                            'wrong_content_type', 'transient',
                            'permanent_other', 'blocked_url',
                            'file_too_large') then
      case
        when p_latest_extracted_year is not null
          then 'cds_available_stale'::public.coverage_status_t
        when p_latest_found_year is not null
             and p_latest_found_extraction_status = 'failed'
          then 'extract_failed'::public.coverage_status_t
        when p_latest_found_year is not null
             and p_latest_found_extraction_status in ('discovered', 'extraction_pending')
          then 'cds_found_processing'::public.coverage_status_t
        else 'no_public_cds_found'::public.coverage_status_t
      end

    -- Latest discovery BLOCKED by auth wall.
    when p_last_outcome in ('auth_walled_microsoft', 'auth_walled_okta', 'auth_walled_google') then
      case
        when p_latest_extracted_year is not null
          then 'cds_available_stale'::public.coverage_status_t
        when p_latest_found_year is not null
             and p_latest_found_extraction_status = 'failed'
          then 'extract_failed'::public.coverage_status_t
        when p_latest_found_year is not null
             and p_latest_found_extraction_status in ('discovered', 'extraction_pending')
          then 'cds_found_processing'::public.coverage_status_t
        else 'source_not_automatically_accessible'::public.coverage_status_t
      end

    -- No queue history (legacy data, manual uploads, etc.).
    when p_latest_extracted_year is not null
         and (p_latest_found_year is null
              or p_latest_extracted_year >= p_latest_found_year)
      then 'cds_available_current'::public.coverage_status_t
    when p_latest_found_extraction_status in ('discovered', 'extraction_pending')
         and p_latest_extracted_year is null
      then 'cds_found_processing'::public.coverage_status_t
    when p_latest_found_extraction_status = 'failed'
         and p_latest_extracted_year is not null
         and p_latest_found_year > p_latest_extracted_year
      then 'latest_found_extract_failed_with_prior_available'::public.coverage_status_t
    when p_latest_found_extraction_status = 'failed'
      then 'extract_failed'::public.coverage_status_t

    else 'not_checked'::public.coverage_status_t
  end;
$$;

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
    cds_extracted as (
      select distinct on (school_id)
        school_id,
        cds_year             as latest_extracted_year,
        id                   as latest_document_id,
        source_url           as latest_extracted_source_url
      from public.cds_documents
      where extraction_status = 'extracted'
        and removed_at is null
        and cds_year ~ '^[0-9]{4}-[0-9]{2}$'
      order by school_id, cds_year desc
    ),
    cds_found as (
      select distinct on (school_id)
        school_id,
        cds_year             as latest_found_year,
        extraction_status    as latest_found_extraction_status
      from public.cds_documents
      where source_url is not null
        and removed_at is null
        and cds_year ~ '^[0-9]{4}-[0-9]{2}$'
      order by school_id, cds_year desc
    ),
    -- Schools with at least one visible canonical-year document.
    visible_docs as (
      select distinct school_id
      from public.cds_documents
      where removed_at is null
        and cds_year ~ '^[0-9]{4}-[0-9]{2}$'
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
        coalesce(ca.aliases, '{}'::text[])              as aliases,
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

-- Allow legacy .xls and macro-enabled .xlsm Excel workbooks in the sources bucket.
update storage.buckets
set allowed_mime_types = array[
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'application/vnd.ms-excel.sheet.macroEnabled.12',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/html',
  'text/plain'
]
where id = 'sources';

do $$
declare
  s public.coverage_status_t;
begin
  -- Wagner shape: queue says 'inserted', but no canonical extracted year exists.
  select public.derive_coverage_status(true, null, null, null, 'inserted')
    into s;
  if s is distinct from 'no_public_cds_found' then
    raise exception 'coverage migration FAIL: null extracted year with inserted returned %, expected no_public_cds_found', s;
  end if;

  select public.derive_coverage_status(true, null, '2025-26', 'not_applicable', 'unchanged_verified')
    into s;
  if s is distinct from 'no_public_cds_found' then
    raise exception 'coverage migration FAIL: null extracted year with not_applicable returned %, expected no_public_cds_found', s;
  end if;

  select public.derive_coverage_status(true, '2025-26', '2025-26', 'extracted', 'inserted')
    into s;
  if s is distinct from 'cds_available_current' then
    raise exception 'coverage migration FAIL: valid 2025-26 extracted doc returned %, expected cds_available_current', s;
  end if;

  select public.derive_coverage_status(true, null, null, null, 'marked_removed')
    into s;
  if s is distinct from 'no_public_cds_found' then
    raise exception 'coverage migration FAIL: marked_removed returned %, expected no_public_cds_found', s;
  end if;
end $$;

commit;
