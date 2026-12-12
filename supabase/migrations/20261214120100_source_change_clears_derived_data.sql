-- #712: when a document's source file changes, everything derived from the old file stops being served.
--
-- invalidate_document_derived_data runs from a trigger on the hash change, and the operator runs it once for each
-- document that was already mismatched. refresh_document_source writes a refresh (document hash + source row) in one
-- transaction, so no failure leaves the two disagreeing.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Removes one document's CDS values from the derived tables and holds the school's summary paragraph.
-- p_review_status is 'pending' (the new file is unread: uncertain, so hold) or 'suppressed' (known to be wrong).
-- Federal trend rows have no source_document_id and stay. Rows the owner held by hand (gate_reason
-- 'held_source_check%') stay, so a rebuild does not lose the hold.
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
  if p_review_status not in ('pending', 'suppressed') then
    raise exception 'p_review_status must be pending or suppressed';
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

  -- Hidden, not deleted. An already suppressed paragraph stays suppressed.
  update public.school_insights
  set public_visible = false,
      review_status = case when review_status in ('suppressed', 'failed') then review_status else p_review_status end,
      flag_reasons = case
        when 'source_file_changed' = any (flag_reasons) then flag_reasons
        else flag_reasons || array['source_file_changed']
      end,
      updated_at = now()
  where school_id = any (v_school_ids);

  delete from public.school_fact_sheets where school_id = any (v_school_ids);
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
  perform public.invalidate_document_derived_data(new.id);
  return new;
end;
$$;

revoke all on function public.invalidate_on_source_change() from public;

-- The merit view serves a materialized cache that is only refreshed by the projection worker. It now shows a row
-- only while the Browse row it was built from exists, so clearing a document hides its merit values at once.
-- The definition is 20261214000000's, with the WHERE added.
create or replace view public.school_merit_profile
with (security_invoker = true) as
  select
    c.document_id,
    c.school_id,
    c.school_name,
    c.sub_institutional,
    c.ipeds_id,
    c.canonical_year,
    c.year_start,
    c.schema_version,
    c.source_format,
    c.producer,
    c.producer_version,
    c.data_quality_flag,
    c.archive_url,
    c.first_year_ft_students,
    c.all_ft_undergrads,
    c.need_grants_total,
    c.non_need_grants_total,
    c.aid_recipients_first_year_ft,
    c.aid_recipients_all_ft,
    c.avg_aid_package_first_year_ft,
    c.avg_aid_package_all_ft,
    c.avg_need_grant_first_year_ft,
    c.avg_need_grant_all_ft,
    c.avg_need_self_help_first_year_ft,
    c.avg_need_self_help_all_ft,
    c.non_need_aid_recipients_first_year_ft,
    c.avg_non_need_grant_first_year_ft,
    c.non_need_aid_recipients_all_ft,
    c.avg_non_need_grant_all_ft,
    c.non_need_aid_share_first_year_ft,
    c.non_need_aid_share_all_ft,
    c.institutional_need_aid_nonresident,
    c.institutional_non_need_aid_nonresident,
    c.avg_international_aid,
    c.institutional_aid_academics,
    c.merit_criteria_academics,
    c.need_criteria_academics,
    c.cds_merit_core_count,
    c.cds_merit_field_count,
    c.merit_profile_quality,
    sc.scorecard_data_year,
    sc.earnings_6yr_median,
    sc.earnings_8yr_median,
    sc.earnings_10yr_median,
    sc.earnings_10yr_p25,
    sc.earnings_10yr_p75,
    sc.median_debt_completers,
    sc.median_debt_monthly_payment,
    sc.avg_net_price,
    sc.net_price_0_30k,
    sc.net_price_30k_48k,
    sc.net_price_48k_75k,
    sc.net_price_75k_110k,
    sc.net_price_110k_plus,
    sc.graduation_rate_6yr,
    sc.pell_grant_rate,
    sc.federal_loan_rate,
    sc.retention_rate_ft,
    sc.release_id,
    sc.is_current_release,
    (select r.release_id from public.scorecard_releases r where r.is_current) as current_release_id
  from public.school_merit_profile_cache c
  left join public.scorecard_summary sc
    on sc.ipeds_id = c.ipeds_id
  where exists (select 1 from public.school_browser_rows b where b.document_id = c.document_id);

-- A first hash (NULL to a value, the #722 backfill) changes no file, so it clears nothing.
drop trigger if exists cds_documents_source_change_clears_derived on public.cds_documents;
create trigger cds_documents_source_change_clears_derived
  after update of source_sha256 on public.cds_documents
  for each row
  when (old.source_sha256 is not null and old.source_sha256 is distinct from new.source_sha256)
  execute function public.invalidate_on_source_change();

-- One transaction for new bytes: the document's hash and the source row that goes with it.
-- p_relist relists a removed row unless its flag keeps it hidden (#709) and clears the source-gone observation.
create or replace function public.refresh_document_source(
  p_document_id uuid,
  p_source_url text,
  p_sha256 text,
  p_storage_path text,
  p_producer text,
  p_producer_version text,
  p_notes jsonb default '{}'::jsonb,
  p_source_provenance text default 'school_direct',
  p_http_last_modified timestamptz default null,
  p_relist boolean default false
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if nullif(p_sha256, '') is null then
    raise exception 'refresh_document_source: empty sha256';
  end if;

  update public.cds_documents
  set source_url = p_source_url,
      source_sha256 = p_sha256,
      last_verified_at = now(),
      extraction_status = 'extraction_pending',
      participation_status = 'published',
      removed_at = case
        when p_relist and coalesce(data_quality_flag, '') not in ('wrong_file', 'blank_template') then null
        else removed_at
      end,
      source_gone_at = case when p_relist then null else source_gone_at end,
      source_provenance = coalesce(p_source_provenance, 'school_direct'),
      source_http_last_modified = case when p_relist then p_http_last_modified else source_http_last_modified end
  where id = p_document_id;
  if not found then
    raise exception 'refresh_document_source: no document %', p_document_id;
  end if;

  insert into public.cds_artifacts (document_id, kind, producer, producer_version, storage_path, sha256, notes)
  values (p_document_id, 'source', p_producer, p_producer_version, p_storage_path, p_sha256, coalesce(p_notes, '{}'::jsonb));
end;
$$;

revoke all on function public.refresh_document_source(uuid, text, text, text, text, text, jsonb, text, timestamptz, boolean)
  from public, anon, authenticated;
grant execute on function public.refresh_document_source(uuid, text, text, text, text, text, jsonb, text, timestamptz, boolean)
  to service_role;

commit;
