-- The extraction drain runs every 4 hours (#574). Apply from main after merge;
-- do not push from a branch.
--
-- Only the board's cadence label changes. The lamp's window (down after 11
-- hours with no scheduled ok run) lives in web/src/lib/pipeline-lamps.ts.

update public.pipeline_stations
   set cadence_label = 'every 4h · pending drain'
 where station_id = 'extraction_worker'
   and cadence_label = 'daily · pending drain';

do $$
begin
  if not exists (
    select 1 from public.pipeline_stations
     where station_id = 'extraction_worker'
       and cadence_label = 'every 4h · pending drain'
  ) then
    raise exception 'extraction_worker cadence label not updated';
  end if;
end;
$$;
