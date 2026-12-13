-- A routine source refresh must not take a published summary down (#715 staged publication).
--
-- 20261214130100 hid the school's paragraph and deleted its fact sheet whenever a document's file hash
-- changed. Some schools serve files whose bytes change on every fetch (MIT: new hashes on 2026-12-09 and
-- 2026-12-13 for the same reports), so each archive pass hid the paragraph again. The trigger now passes
-- 'flag': the document's derived rows are still cleared, so no value from the old file is served, but the
-- paragraph stays as it is and is only marked source_file_changed. The operator call keeps 'pending'
-- (hold) and 'suppressed' (known wrong), which hide the paragraph and drop the fact sheet as before.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

create or replace function public.invalidate_document_derived_data(
  p_document_id uuid,
  p_review_status text default 'pending'
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_school_ids text[];
begin
  if p_review_status not in ('pending', 'suppressed', 'flag') then
    raise exception 'p_review_status must be pending, suppressed or flag';
  end if;

  delete from public.cds_fields where document_id = p_document_id;
  delete from public.school_browser_rows where document_id = p_document_id;
  delete from public.school_trend_years
  where source_document_id = p_document_id
    and coalesce(gate_reason, '') not like 'held\_source\_check%';

  -- the school that files the document, and any whose fact sheet quoted it (alias merges)
  select coalesce(array_agg(distinct s.school_id), '{}'::text[])
    into v_school_ids
  from (
    select d.school_id from public.cds_documents d where d.id = p_document_id
    union all
    select f.school_id from public.school_fact_sheets f
    where f.fact_sheet_json -> 'source_document_ids' ? p_document_id::text
  ) s
  where s.school_id is not null;

  -- 'flag' marks the paragraph and leaves it, and its fact sheet, as they are.
  -- 'pending' and 'suppressed' hide it (not deleted); an already suppressed paragraph stays suppressed.
  update public.school_insights
  set public_visible = case when p_review_status = 'flag' then public_visible else false end,
      review_status = case
        when p_review_status = 'flag' or review_status in ('suppressed', 'failed') then review_status
        else p_review_status
      end,
      flag_reasons = case
        when 'source_file_changed' = any (flag_reasons) then flag_reasons
        else flag_reasons || array['source_file_changed']
      end,
      updated_at = now()
  where school_id = any (v_school_ids);

  if p_review_status <> 'flag' then
    delete from public.school_fact_sheets where school_id = any (v_school_ids);
  end if;
end;
$$;

revoke all on function public.invalidate_document_derived_data(uuid, text) from public, anon, authenticated;
grant execute on function public.invalidate_document_derived_data(uuid, text) to service_role;

create or replace function public.invalidate_on_source_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.invalidate_document_derived_data(new.id, 'flag');
  return new;
end;
$$;

revoke all on function public.invalidate_on_source_change() from public;

commit;
