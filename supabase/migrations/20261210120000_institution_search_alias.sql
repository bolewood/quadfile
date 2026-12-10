-- Search-only school aliases: acronyms and short names (issue #680).
--
-- institution_search_alias holds tokens such as "nd", "bc", "uiuc" and "osu"
-- (on Oregon State and Oklahoma State). They come from data/college-acronyms.json,
-- built by tools/acronyms/build_acronyms.py from IPEDS IALIAS, unique-owner .edu
-- domains and data/search_acronyms.yaml, and loaded by
-- tools/acronyms/load_acronyms.py.
--
-- They are kept apart from institution_slug_crosswalk on purpose. Crosswalk
-- aliases also serve 308 redirects, alias pages and document merges, and an
-- alias that names two schools makes resolveCanonicalSchoolId return null.
-- Search aliases only feed institution_cds_coverage.aliases, which only
-- search_institutions() and search_text read. One token may name several
-- schools, and may equal another school's slug.
--
-- refresh_institution_cds_coverage() below is the body from
-- 20261209000000_coverage_no_current_without_extracted_year.sql with one
-- change: a search_aliases CTE unioned into `aliases`. search_institutions()
-- is unchanged.

begin;

create table if not exists public.institution_search_alias (
  ipeds_id    text not null references public.institution_directory(ipeds_id) on delete cascade,
  alias       text not null,
  source      text not null,
  created_at  timestamptz not null default now(),

  primary key (ipeds_id, alias),

  constraint institution_search_alias_source_valid
    check (source in ('ialias', 'edu', 'curated')),
  constraint institution_search_alias_alias_clean
    check (alias = lower(btrim(alias)) and length(alias) between 1 and 30)
);

comment on table public.institution_search_alias is
  'Search-only aliases (acronyms and short names) per institution. Unioned into institution_cds_coverage.aliases by refresh_institution_cds_coverage(). Never used for redirects or document merges. Sources: ialias (IPEDS HD IALIAS), edu (a .edu domain one in-scope school owns), curated (data/search_acronyms.yaml). Written only by tools/acronyms/load_acronyms.py.';

-- The primary key (ipeds_id, alias) serves lookups and the refresh join by
-- ipeds_id, so no separate index.

alter table public.institution_search_alias enable row level security;

drop policy if exists institution_search_alias_public_read on public.institution_search_alias;
create policy institution_search_alias_public_read
  on public.institution_search_alias
  for select
  to anon, authenticated
  using (true);

revoke all on public.institution_search_alias from public, anon, authenticated;
grant select on public.institution_search_alias to anon, authenticated;
grant select, insert, update, delete on public.institution_search_alias to service_role;

-- Replace every row in one transaction. PostgREST refuses a bare DELETE
-- (safeupdate), so the loader calls this instead. Returns the rows written.
create or replace function public.replace_institution_search_aliases(p_rows jsonb)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  written integer;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'replace_institution_search_aliases: p_rows must be a JSON array';
  end if;

  -- Two loaders at once would interleave delete and insert; take turns.
  perform pg_advisory_xact_lock(hashtext('public.replace_institution_search_aliases'));

  delete from public.institution_search_alias where true;

  insert into public.institution_search_alias (ipeds_id, alias, source)
  select r.ipeds_id, r.alias, r.source
  from jsonb_to_recordset(p_rows) as r(ipeds_id text, alias text, source text);

  get diagnostics written = row_count;
  return written;
end;
$$;

revoke all on function public.replace_institution_search_aliases(jsonb) from public, anon, authenticated;
grant execute on function public.replace_institution_search_aliases(jsonb) to service_role;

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
