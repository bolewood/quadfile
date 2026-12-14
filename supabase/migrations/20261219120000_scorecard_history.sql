-- One typed observation per institution and release. The raw ZIP and
-- dictionary are content-addressed in the private Scorecard archive.
create table public.scorecard_history (like public.scorecard_summary);
alter table public.scorecard_history
  drop column refreshed_at, drop column is_current_release, drop column scorecard_data_year,
  add primary key (ipeds_id, release_id),
  add foreign key (release_id) references public.scorecard_releases;
create index scorecard_history_release on public.scorecard_history(release_id);

create function public.reject_scorecard_history_mutation() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'Published Scorecard observations are immutable. Register a new release.';
end;
$$;
revoke all on function public.reject_scorecard_history_mutation() from public, anon, authenticated;
create trigger protect_scorecard_history before update or delete or truncate
  on public.scorecard_history for each statement
  execute function public.reject_scorecard_history_mutation();

alter table public.scorecard_history enable row level security;
create policy scorecard_history_read on public.scorecard_history
  for select to anon, authenticated using (true);
revoke all on public.scorecard_history from public, anon, authenticated, service_role;
grant select on public.scorecard_history to anon, authenticated, service_role;

-- Only the reviewed pair of releases qualifies. Never search arbitrarily far
-- back or fill a suppressed value. Keep the CSV-faithful summary unchanged.
create view public.scorecard_designations with (security_invoker = true) as
select s.ipeds_id, s.release_id as current_release_id,
       h.release_id as designation_release_id,
       h.release_id <> s.release_id as is_historical,
       h.predominantly_black, h.hispanic_serving
from public.scorecard_summary s
left join public.scorecard_history h on h.ipeds_id = s.ipeds_id
 and h.release_id = case
   when s.release_id = '2026-11-02'
     and s.predominantly_black is null and s.hispanic_serving is null
     and exists (
       select 1 from public.scorecard_releases r where r.release_id = s.release_id
       and r.csv_sha256 = 'f6337c0038c0eee635d56d05ffb3e9a58105984af63c2e69b4230ced93a8c072'
       and r.baseline_release_id = '2026-06-10'
     ) then '2026-06-10'
   else s.release_id end
 and (h.predominantly_black is not null or h.hispanic_serving is not null)
where s.is_current_release;
comment on view public.scorecard_designations is
  'Always display designation_release_id with the flags. Null means unknown. Join field provenance on designation_release_id, never on current_release_id.';
revoke all on public.scorecard_designations from public, anon, authenticated, service_role;
grant select on public.scorecard_designations to anon, authenticated, service_role;
notify pgrst, 'reload schema';
