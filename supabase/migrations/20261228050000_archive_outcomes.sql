-- Deploy before the enqueue and processor code. Existing writers and readers
-- remain compatible. No new grants or public access to filing records.
begin;
set local lock_timeout = '5s';

alter table public.archive_queue
  drop constraint archive_queue_last_outcome_valid,
  add constraint archive_queue_last_outcome_valid check (last_outcome in (
    'inserted', 'refreshed', 'unchanged_verified', 'unchanged_repaired', 'marked_removed',
    'dead_url', 'auth_walled_microsoft', 'auth_walled_okta', 'auth_walled_google',
    'no_pdfs_found', 'wrong_content_type', 'file_too_large', 'blocked_url',
    'transient', 'permanent_other', 'bot_challenge',
    'http_403', 'held', 'partial', 'checked_unchanged'
  ));

alter table public.school_hosting_observations
  drop constraint school_hosting_observations_outcome_check,
  add constraint school_hosting_observations_outcome_check check (outcome in (
    'inserted', 'refreshed', 'unchanged_verified', 'unchanged_repaired', 'marked_removed',
    'dead_url', 'auth_walled_microsoft', 'auth_walled_okta', 'auth_walled_google',
    'no_pdfs_found', 'wrong_content_type', 'file_too_large', 'blocked_url',
    'transient', 'permanent_other', 'bot_challenge',
    'http_403', 'held', 'partial', 'checked_unchanged'
  ));

-- Same caller contract. Only the cooldown reader needs a repeat category.
-- Compare consecutive terminal probes of the same seed within the lookback.
create or replace function public.latest_archive_terminal_rows(
  p_since timestamptz,
  p_school_ids text[]
)
returns table (
  school_id text,
  processed_at timestamptz,
  last_outcome text,
  cds_url_hint text,
  status text,
  active_work boolean
)
language sql
stable
security invoker
set search_path = public
as $$
  with ranked as (
    select school_id, processed_at, last_outcome, cds_url_hint, status,
           row_number() over w as n, lead(last_outcome) over w as previous,
           lead(cds_url_hint) over w as previous_hint
    from public.archive_queue
    where status in ('done', 'failed_permanent') and last_outcome is not null
      and processed_at >= p_since and school_id = any(p_school_ids)
    window w as (partition by school_id order by processed_at desc, id desc)
  )
  select q.school_id, q.processed_at,
         case when q.last_outcome = 'http_403' and q.previous = 'http_403'
                   and q.cds_url_hint = q.previous_hint then 'http_403_repeat'
              else q.last_outcome end,
         q.cds_url_hint, q.status,
         exists (select from public.archive_queue a where a.school_id = q.school_id
                 and a.status in ('ready', 'processing'))
  from ranked q where n = 1;
$$;

-- Keep the existing coverage rules. A refusal is an access issue. A partial
-- check or review does not certify freshness or hide a prior report.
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
    when p_last_outcome in ('inserted', 'refreshed', 'checked_unchanged', 'unchanged_verified', 'unchanged_repaired') then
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
    when p_last_outcome in ('held', 'partial', 'marked_removed', 'no_pdfs_found', 'dead_url',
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
    when p_last_outcome in ('http_403', 'auth_walled_microsoft', 'auth_walled_okta', 'auth_walled_google') then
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

-- Latest non-empty school batch, independent of the last processor tick.
-- Only aggregate school outcomes. No joins to protected filing holds.
create or replace function public.pipeline_station_facts()
returns table (
  station_id text,
  display_name text,
  cadence_label text,
  class text,
  on_board boolean,
  sort_order integer,
  last_started_at timestamptz,
  last_finished_at timestamptz,
  last_status text,
  last_trigger text,
  last_summary jsonb,
  last_scheduled_finished_at timestamptz,
  last_scheduled_status text,
  last_scheduled_summary jsonb,
  last_scheduled_error_code text,
  last_error_code text,
  source_url text,
  queue_unfinished bigint,
  extraction_pending bigint
)
language sql
stable
security definer
set search_path = public
as $$
  with recent as (
    select distinct enqueued_run_id from public.archive_queue
    where source = 'schools_yaml' and enqueued_at >= now() - interval '7 days'
  ), latest as (
    -- Retries move enqueued_at to the tail, so include the first claim.
    select q.enqueued_run_id, min(least(q.enqueued_at, a.claimed_at)) as started_at
    from recent r join public.archive_queue q using (enqueued_run_id)
    left join public.archive_queue_attempts a on a.queue_id = q.id and a.attempt_number = 1
    where q.source = 'schools_yaml'
    group by q.enqueued_run_id order by started_at desc, q.enqueued_run_id limit 1
  ), schools as (
    select q.id, q.status, case when q.status in ('done','failed_permanent')
      then q.last_outcome end as last_outcome
    from latest join public.archive_queue q using (enqueued_run_id)
    where q.source = 'schools_yaml'
  ), attempts as (
    select count(*) as claims,
           count(*) filter (where terminal_state = 'retryable_failure') as retryable,
           count(*) filter (where terminal_state = 'timed_out') as timed_out
    from schools s join public.archive_queue_attempts a on a.queue_id = s.id
  ), batch as (
    select jsonb_build_object(
      'started_at', (select started_at from latest),
      'schools', count(*),
      'done', count(*) filter (where status = 'done'),
      'failed', count(*) filter (where status = 'failed_permanent'),
      'unfinished', count(*) filter (where status in ('ready', 'processing')),
      'refused', count(*) filter (where last_outcome = 'http_403'),
      'partial', count(*) filter (where status = 'done' and last_outcome in ('partial','http_403')),
      'review', count(*) filter (where status = 'done' and last_outcome = 'held'),
      'with_insert', count(*) filter (where status = 'done' and last_outcome in ('inserted','refreshed')),
      'source_gone', count(*) filter (where status = 'done' and last_outcome = 'marked_removed'),
      -- Old processors could repair an object. Current writers hold missing objects.
      'legacy', count(*) filter (where status = 'done' and last_outcome in ('unchanged_verified','unchanged_repaired')),
      -- Pre-transition unchanged_verified could also mean a hold.
      'verified', count(*) filter (where status = 'done' and last_outcome = 'checked_unchanged')
    ) || (select to_jsonb(a) from attempts a) as counts
    from schools having count(*) > 0
  ), live as (
    select
      (select count(*) from public.archive_queue q where q.status in ('ready', 'processing')) as queue_unfinished,
      (select count(*) from public.cds_documents d where d.extraction_status = 'extraction_pending' and d.removed_at is null) as extraction_pending
  )
  select
    s.station_id,
    s.display_name,
    s.cadence_label,
    s.class,
    s.on_board,
    s.sort_order,
    h.last_started_at,
    h.last_finished_at,
    h.last_status,
    h.last_trigger,
    h.last_summary,
    h.last_scheduled_finished_at,
    h.last_scheduled_status,
    case when s.station_id = 'archive_process' and exists (select from batch)
      then coalesce(h.last_scheduled_summary, '{}'::jsonb)
           || jsonb_build_object('archive_batch', (select counts from batch))
      else h.last_scheduled_summary end,
    h.last_scheduled_error_code,
    h.last_error_code,
    h.source_url,
    case when s.station_id = 'archive_process' then live.queue_unfinished else null end,
    case when s.station_id = 'extraction_worker' then live.extraction_pending else null end
  from public.pipeline_stations s
  join public.pipeline_heartbeats h using (station_id)
  cross join live
  order by s.sort_order;
$$;

commit;
