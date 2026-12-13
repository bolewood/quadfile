-- College Scorecard upstream release monitor station.
-- Apply from main after merge; do not push from a branch.
--
-- 1. Allow 'weekly_sla' in public.pipeline_stations.class and include it in
--    pipeline_heartbeat_history_capture().
-- 2. Register board station `scorecard_release_probe` (weekly, 10d SLA).
-- 3. Allow `release_id` in `scorecard_load` heartbeat summaries alongside
--    `vintage` and `rows`.

begin;

-- 1. Support weekly_sla class ------------------------------------------------

alter table public.pipeline_stations
  drop constraint if exists pipeline_stations_class_valid;

alter table public.pipeline_stations
  add constraint pipeline_stations_class_valid
    check (class in (
      'monthly_sla',
      'weekly_sla',
      'daily_sla',
      'hourly_sla',
      'continuous_sla',
      'yearly',
      'adhoc'
    ));

create or replace function public.pipeline_heartbeat_history_capture()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  station_class text;
begin
  -- Finishes only. 'running' updates and no-op maintenance updates are skipped.
  -- High-frequency stations (hourly_sla, continuous_sla) are not kept.
  select class into station_class
  from public.pipeline_stations where station_id = new.station_id;

  if station_class in ('monthly_sla', 'weekly_sla', 'daily_sla', 'yearly', 'adhoc')
     and new.last_finished_at is not null
     and new.last_status in ('ok', 'error')
     and (tg_op = 'INSERT' or new.last_finished_at is distinct from old.last_finished_at)
  then
    insert into public.pipeline_heartbeat_history (
      station_id, status, trigger, summary, error_code, recorded_at
    ) values (
      new.station_id,
      new.last_status,
      new.last_trigger,
      new.last_summary,
      new.last_error_code,
      new.last_finished_at
    );
    delete from public.pipeline_heartbeat_history
    where station_id = new.station_id
      and recorded_at < now() - interval '400 days';
  end if;
  return null;
end;
$$;

revoke all on function public.pipeline_heartbeat_history_capture() from public;
revoke all on function public.pipeline_heartbeat_history_capture() from anon, authenticated;

-- 2. Register scorecard_release_probe station --------------------------------

insert into public.pipeline_stations (
  station_id, display_name, cadence_label, class, source_kind, on_board, sort_order,
  required_keys, allowed_keys
) values (
  'scorecard_release_probe',
  'Scorecard probe',
  'weekly · scheduled SLA 10d',
  'weekly_sla',
  'gha',
  true,
  95,
  array['new_release', 'update_status', 'issue_opened'],
  array[
    'new_release',
    'update_status',
    'issue_opened',
    'latest_release_date',
    'latest_release_file',
    'loaded_release_date',
    'days_since_release',
    'issue_number',
    'pr_url',
    'run_url'
  ]
)
on conflict (station_id) do nothing;

insert into public.pipeline_heartbeats (station_id)
values ('scorecard_release_probe')
on conflict (station_id) do nothing;

-- 3. Extend scorecard_load allowed_keys with release_id ----------------------

update public.pipeline_stations s
set allowed_keys = (
  select array_agg(k order by first_pos)
  from (
    select k, min(pos) as first_pos
    from unnest(s.allowed_keys || array['release_id']) with ordinality as t(k, pos)
    group by k
  ) d
)
where s.station_id = 'scorecard_load';

-- 4. Verification (no production-data assumptions) ---------------------------

do $$
declare
  keys text[];
begin
  if not exists (
    select 1 from public.pipeline_stations
    where station_id = 'scorecard_release_probe'
      and on_board
      and sort_order = 95
      and class = 'weekly_sla'
      and source_kind = 'gha'
  ) then
    raise exception 'scorecard_release_probe station missing or wrong';
  end if;

  if not exists (
    select 1 from public.pipeline_heartbeats
    where station_id = 'scorecard_release_probe'
  ) then
    raise exception 'scorecard_release_probe heartbeat row missing';
  end if;

  select allowed_keys into keys from public.pipeline_stations
  where station_id = 'scorecard_release_probe';
  if not (keys @> array[
    'new_release', 'update_status', 'issue_opened',
    'latest_release_date', 'latest_release_file', 'loaded_release_date',
    'days_since_release', 'issue_number', 'run_url'
  ]) then
    raise exception 'scorecard_release_probe allowed_keys incomplete: %', keys;
  end if;
  if cardinality(keys) <> (select count(distinct k) from unnest(keys) k) then
    raise exception 'scorecard_release_probe allowed_keys has duplicates: %', keys;
  end if;

  select allowed_keys into keys from public.pipeline_stations
  where station_id = 'scorecard_load';
  if not (keys @> array['vintage', 'rows', 'release_id', 'run_url']) then
    raise exception 'scorecard_load allowed_keys missing release_id: %', keys;
  end if;
  if cardinality(keys) <> (select count(distinct k) from unnest(keys) k) then
    raise exception 'scorecard_load allowed_keys has duplicates: %', keys;
  end if;

  if has_function_privilege('anon', 'public.pipeline_heartbeat_history_capture()', 'execute') then
    raise exception 'anon must not execute pipeline_heartbeat_history_capture';
  end if;
end;
$$;

commit;
