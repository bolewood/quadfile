-- Optional for old writers. Preserve the station clocks and existing function grants.
update public.pipeline_stations as s
set allowed_keys = s.allowed_keys || array['held_count']
where s.station_id = 'extraction_worker' and not ('held_count' = any(s.allowed_keys));

-- Count only documents the worker can pick up.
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
  with live as (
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
    h.last_scheduled_summary,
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
