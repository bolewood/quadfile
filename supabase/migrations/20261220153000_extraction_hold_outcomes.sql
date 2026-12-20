-- Keep the immutable ledger and its balanced run totals. Only the worker
-- knows whether a failed replacement actually retained a prior reading.
begin;

alter table public.pipeline_extraction_run_items
  drop constraint pipeline_extraction_run_items_failure_code_check,
  add constraint pipeline_extraction_run_items_failure_code_check check (
    failure_code in ('none', 'source_missing', 'source_download_failed',
      'unsupported_format', 'schema_failed', 'extraction_failed', 'low_coverage',
      'guard_held', 'artifact_write_failed', 'worker_failed', 'unknown_failure')
  );

-- Extend only the typed allowlist in the existing transactional writer.
-- Fail closed if its definition has drifted. Preserve signature and grants.
do $$
declare
  writer text := pg_get_functiondef(
    'public.record_pipeline_extraction_run(uuid,text,text,timestamptz,timestamptz,boolean,text,integer,text,jsonb)'::regprocedure
  );
begin
  if array_length(string_to_array(writer, '''low_coverage'''), 1) is distinct from 2 then
    raise exception 'Unexpected extraction writer allowlist';
  end if;
  execute replace(writer, '''low_coverage''', '''low_coverage'', ''guard_held''');
end $$;

create or replace function public.pipeline_recent_extraction_activity()
returns table (
  activity_at timestamptz,
  school_id text,
  school_name text,
  canonical_year text,
  source_format text,
  extraction_tier text,
  field_count integer,
  outcome text,
  trigger text,
  run_url text
)
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select
    i.occurred_at as activity_at,
    i.school_id,
    i.school_name,
    i.canonical_year,
    i.source_format,
    i.extraction_tier,
    i.field_count,
    case
      when i.failure_code = 'guard_held' then 'held'
      when i.failure_code = 'low_coverage' then 'failed_or_held'
      when i.outcome = 'failed' then 'hard_failed'
      else i.outcome
    end,
    r.trigger,
    r.run_url
  from public.pipeline_extraction_run_items i
  join public.pipeline_extraction_runs r using (run_id)
  where r.dry_run = false
    and i.occurred_at >= statement_timestamp() - interval '14 days'
  order by i.occurred_at desc, i.id desc
  limit 50;
$$;
commit;
