-- #715 staged publication: approved content stays live until its replacement is approved.
--
-- Until now replace_school_insight_bundle upserted one row per school, so a redraft that did not auto-publish
-- overwrote the public paragraph with a hidden draft, and a run whose writer failed deleted it.
--
-- public.school_insights stays the live row that pages and the API read. A result that is not public, for a school
-- whose live row is public, now goes to public.school_insight_drafts with its own fact sheet; the live row and the
-- live fact sheet are not touched. tools/insights/review.py promotes a draft (promote_school_insight_draft) or
-- rejects it. Suppression and takedown stay immediate and also deal with the draft.
--
-- This migration changes no existing row.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table public.school_insight_drafts (
  school_id              text primary key references public.school_insights (school_id) on delete cascade,
  input_hash             text not null,
  status                 text not null default 'pending',
  -- Null when the run produced no paragraph at all (status 'failed'): the row then records input_hash, so the
  -- next run does not pay for the same failure again.
  paragraph_text         text,
  tagged_text            text,
  writer_kind            text,
  writer_model           text,
  judge_kind             text,
  judge_model            text,
  judge_verdict          text,
  judge_confidence       numeric(5, 4),
  judge_details          jsonb not null default '{}'::jsonb,
  code_check_violations  jsonb not null default '[]'::jsonb,
  flag_reasons           text[] not null default '{}',
  source_summary         text,
  updated_with_cds_year  text,
  fact_sheet_json        jsonb not null,
  ranked_signals_json    jsonb not null,
  generated_at           timestamptz not null default now(),
  updated_at             timestamptz not null default now(),

  constraint school_insight_drafts_hash_is_sha256 check (input_hash ~ '^[0-9a-f]{64}$'),
  constraint school_insight_drafts_status_valid check (status in ('pending', 'failed', 'rejected')),
  constraint school_insight_drafts_pending_has_text check (status <> 'pending' or paragraph_text is not null),
  constraint school_insight_drafts_text_complete check (
    paragraph_text is null
    or (tagged_text is not null and writer_kind is not null and writer_model is not null and judge_kind is not null
        and judge_verdict is not null and source_summary is not null)),
  constraint school_insight_drafts_sheet_is_object check (jsonb_typeof(fact_sheet_json) = 'object'),
  constraint school_insight_drafts_signals_is_array check (jsonb_typeof(ranked_signals_json) = 'array')
);

comment on table public.school_insight_drafts is
  '#715: the unpublished replacement for a school''s live paragraph, at most one per school, with the fact sheet it was written from. Service role only.';

create index school_insight_drafts_document_ids_idx
  on public.school_insight_drafts using gin ((fact_sheet_json -> 'source_document_ids'));

-- No policy and no grant: drafts and their fact sheets are never public.
alter table public.school_insight_drafts enable row level security;
revoke all on table public.school_insight_drafts from public, anon, authenticated;
grant all on table public.school_insight_drafts to service_role;

-- Same name and signature as 20261204130000's, so the worker runs against either.
-- p_fact_sheet may carry no_paragraph_reason when p_insight is null; it is kept on the draft's flags.
-- Returns 'published' or 'hidden' (live row written), 'fact_sheet_only', 'draft' (stored beside a public row),
-- 'held_draft' (stored beside a hidden row an operator holds) or 'blocked' (nothing written).
--
-- A public result for a suppressed or held row was built before the operator acted (pipeline.ts never publishes
-- over either): it becomes a non-public draft. After a takedown it is dropped, as it may quote the document.
create or replace function public.replace_school_insight_bundle(
  p_school_id text,
  p_fact_sheet jsonb,
  p_insight jsonb default null
)
returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_hash text;
  v_insight jsonb := nullif(p_insight, 'null'::jsonb);
  v_public boolean;
  v_live public.school_insights%rowtype;
  v_keep_live boolean;
  v_overtaken boolean := false;
  v_added text[] := '{}';
begin
  if p_school_id is null or length(p_school_id) = 0 then
    raise exception 'p_school_id is required';
  end if;
  if p_fact_sheet is null or jsonb_typeof(p_fact_sheet) <> 'object' then
    raise exception 'p_fact_sheet must be a JSON object';
  end if;
  if p_fact_sheet ->> 'school_id' is distinct from p_school_id then
    raise exception 'p_fact_sheet.school_id must match p_school_id';
  end if;
  v_hash := p_fact_sheet ->> 'input_hash';

  if v_insight is not null then
    if jsonb_typeof(v_insight) <> 'object' then
      raise exception 'p_insight must be a JSON object or null';
    end if;
    if v_insight ->> 'school_id' is distinct from p_school_id then
      raise exception 'p_insight.school_id must match p_school_id';
    end if;
    if v_insight ->> 'input_hash' is distinct from v_hash then
      raise exception 'p_insight.input_hash must match the fact sheet input_hash';
    end if;
  end if;
  v_public := coalesce((v_insight ->> 'public_visible')::boolean, false);

  -- Locked, so a suppression cannot land between this read and the write below.
  select * into v_live from public.school_insights where school_id = p_school_id for update;
  if v_public and (
    v_live.review_status = 'suppressed'
    or (not v_live.public_visible and 'source_file_changed' = any (v_live.flag_reasons))
  ) then
    if 'takedown' = any (v_live.flag_reasons) then
      return 'blocked';
    end if;
    if v_live.review_status = 'suppressed' then
      v_added := v_added || 'previously_suppressed'::text;
    end if;
    if 'source_file_changed' = any (v_live.flag_reasons) then
      v_added := v_added || 'source_file_changed'::text;
    end if;
    v_overtaken := true;
    v_public := false;
    -- Held: the text may predate the new source file, so approving it takes --force.
    v_insight := v_insight || jsonb_build_object(
      'public_visible', false,
      'review_status', case when 'source_file_changed' = any (v_added) then 'failed' else 'pending' end,
      'flag_reasons', coalesce(v_insight -> 'flag_reasons', '[]'::jsonb) || to_jsonb(v_added)
    );
  end if;
  -- Keep the live row when it is public and this result is not. A run with no paragraph would delete the row, so it
  -- also keeps a hidden row that an operator holds (source_file_changed) or has suppressed.
  v_keep_live := v_live.school_id is not null and not v_public and (
    v_live.public_visible
    or v_overtaken
    or (v_insight is null and (v_live.review_status = 'suppressed' or 'source_file_changed' = any (v_live.flag_reasons)))
  );

  if v_keep_live then
    insert into public.school_insight_drafts (
      school_id, input_hash, status, paragraph_text, tagged_text,
      writer_kind, writer_model, judge_kind, judge_model, judge_verdict, judge_confidence,
      judge_details, code_check_violations, flag_reasons, source_summary, updated_with_cds_year,
      fact_sheet_json, ranked_signals_json, generated_at, updated_at
    )
    values (
      p_school_id,
      v_hash,
      case when v_insight is null or v_insight ->> 'review_status' = 'failed' then 'failed' else 'pending' end,
      v_insight ->> 'paragraph_text',
      v_insight ->> 'tagged_text',
      v_insight ->> 'writer_kind',
      v_insight ->> 'writer_model',
      v_insight ->> 'judge_kind',
      v_insight ->> 'judge_model',
      v_insight ->> 'judge_verdict',
      (v_insight ->> 'judge_confidence')::numeric(5, 4),
      coalesce(v_insight -> 'judge_details', '{}'::jsonb),
      coalesce(v_insight -> 'code_check_violations', '[]'::jsonb),
      case
        when v_insight is null then array[coalesce(p_fact_sheet ->> 'no_paragraph_reason', 'no_paragraph')]
        else coalesce(array(select jsonb_array_elements_text(v_insight -> 'flag_reasons')), '{}'::text[])
      end,
      v_insight ->> 'source_summary',
      v_insight ->> 'updated_with_cds_year',
      p_fact_sheet -> 'fact_sheet_json',
      p_fact_sheet -> 'ranked_signals_json',
      now(),
      now()
    )
    on conflict (school_id) do update set
      input_hash = excluded.input_hash,
      status = excluded.status,
      paragraph_text = excluded.paragraph_text,
      tagged_text = excluded.tagged_text,
      writer_kind = excluded.writer_kind,
      writer_model = excluded.writer_model,
      judge_kind = excluded.judge_kind,
      judge_model = excluded.judge_model,
      judge_verdict = excluded.judge_verdict,
      judge_confidence = excluded.judge_confidence,
      judge_details = excluded.judge_details,
      code_check_violations = excluded.code_check_violations,
      flag_reasons = excluded.flag_reasons,
      source_summary = excluded.source_summary,
      updated_with_cds_year = excluded.updated_with_cds_year,
      fact_sheet_json = excluded.fact_sheet_json,
      ranked_signals_json = excluded.ranked_signals_json,
      generated_at = excluded.generated_at,
      updated_at = excluded.updated_at;
    return case when v_live.public_visible then 'draft' else 'held_draft' end;
  end if;

  -- The live row is written (or removed) below, so any earlier draft is out of date.
  delete from public.school_insight_drafts where school_id = p_school_id;

  insert into public.school_fact_sheets (school_id, input_hash, fact_sheet_json, ranked_signals_json, built_at)
  values (
    p_school_id,
    v_hash,
    p_fact_sheet -> 'fact_sheet_json',
    p_fact_sheet -> 'ranked_signals_json',
    now()
  )
  on conflict (school_id) do update set
    input_hash = excluded.input_hash,
    fact_sheet_json = excluded.fact_sheet_json,
    ranked_signals_json = excluded.ranked_signals_json,
    built_at = excluded.built_at;

  if v_insight is null then
    delete from public.school_insights where school_id = p_school_id;
    return 'fact_sheet_only';
  end if;

  insert into public.school_insights (
    school_id, input_hash, paragraph_text, tagged_text,
    writer_kind, writer_model, judge_kind, judge_model, judge_verdict, judge_confidence,
    judge_details, code_check_violations, flag_reasons,
    review_status, public_visible, source_summary, updated_with_cds_year,
    generated_at, published_at, updated_at
  )
  values (
    p_school_id,
    v_hash,
    v_insight ->> 'paragraph_text',
    v_insight ->> 'tagged_text',
    v_insight ->> 'writer_kind',
    v_insight ->> 'writer_model',
    v_insight ->> 'judge_kind',
    v_insight ->> 'judge_model',
    v_insight ->> 'judge_verdict',
    (v_insight ->> 'judge_confidence')::numeric(5, 4),
    coalesce(v_insight -> 'judge_details', '{}'::jsonb),
    coalesce(v_insight -> 'code_check_violations', '[]'::jsonb),
    coalesce(array(select jsonb_array_elements_text(v_insight -> 'flag_reasons')), '{}'::text[]),
    coalesce(v_insight ->> 'review_status', 'pending'),
    v_public,
    v_insight ->> 'source_summary',
    v_insight ->> 'updated_with_cds_year',
    now(),
    case when v_public then now() else null end,
    now()
  )
  on conflict (school_id) do update set
    input_hash = excluded.input_hash,
    paragraph_text = excluded.paragraph_text,
    tagged_text = excluded.tagged_text,
    writer_kind = excluded.writer_kind,
    writer_model = excluded.writer_model,
    judge_kind = excluded.judge_kind,
    judge_model = excluded.judge_model,
    judge_verdict = excluded.judge_verdict,
    judge_confidence = excluded.judge_confidence,
    judge_details = excluded.judge_details,
    code_check_violations = excluded.code_check_violations,
    flag_reasons = excluded.flag_reasons,
    review_status = excluded.review_status,
    public_visible = excluded.public_visible,
    source_summary = excluded.source_summary,
    updated_with_cds_year = excluded.updated_with_cds_year,
    generated_at = excluded.generated_at,
    published_at = excluded.published_at,
    updated_at = excluded.updated_at;

  return case when v_public then 'published' else 'hidden' end;
end;
$$;

comment on function public.replace_school_insight_bundle(text, jsonb, jsonb) is
  'Writes one school''s worker result. A result that is not public goes to school_insight_drafts while the live paragraph is public (#715). Service role only.';

revoke all on function public.replace_school_insight_bundle(text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.replace_school_insight_bundle(text, jsonb, jsonb) to service_role;

-- Approve or edit: the draft becomes the live paragraph and its fact sheet becomes the live one, together.
-- p_input_hash and p_updated_at are the draft the operator read; a newer write is never published unseen.
-- p_patch: review_status ('approved' or 'edited'), flag_reasons, and for an edit paragraph_text, tagged_text and
-- code_check_violations.
create or replace function public.promote_school_insight_draft(
  p_school_id text,
  p_input_hash text,
  p_updated_at timestamptz,
  p_patch jsonb
)
returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  d public.school_insight_drafts%rowtype;
begin
  if coalesce(p_patch ->> 'review_status', '') not in ('approved', 'edited') then
    raise exception 'p_patch.review_status must be approved or edited';
  end if;

  -- Lock order matches replace_school_insight_bundle: live row, then draft.
  perform 1 from public.school_insights where school_id = p_school_id for update;
  if not found then
    raise exception 'no live paragraph for %', p_school_id;
  end if;
  select * into d from public.school_insight_drafts
  where school_id = p_school_id and input_hash = p_input_hash and updated_at = p_updated_at
  for update;
  if not found then
    raise exception 'the draft for % changed since it was read', p_school_id;
  end if;
  if d.status = 'rejected' then
    raise exception 'the draft for % was rejected', p_school_id;
  end if;
  -- Never pair the old paragraph with the new fact sheet.
  if coalesce(p_patch ->> 'paragraph_text', d.paragraph_text) is null then
    raise exception 'the draft for % has no paragraph; write one with edit', p_school_id;
  end if;

  insert into public.school_fact_sheets (school_id, input_hash, fact_sheet_json, ranked_signals_json, built_at)
  values (p_school_id, d.input_hash, d.fact_sheet_json, d.ranked_signals_json, now())
  on conflict (school_id) do update set
    input_hash = excluded.input_hash,
    fact_sheet_json = excluded.fact_sheet_json,
    ranked_signals_json = excluded.ranked_signals_json,
    built_at = excluded.built_at;

  -- A draft with no paragraph has no writer or judge record; an operator's edit of it keeps the live row's.
  update public.school_insights i set
    input_hash = d.input_hash,
    paragraph_text = coalesce(p_patch ->> 'paragraph_text', d.paragraph_text),
    tagged_text = coalesce(p_patch ->> 'tagged_text', d.tagged_text),
    writer_kind = coalesce(d.writer_kind, i.writer_kind),
    writer_model = coalesce(d.writer_model, i.writer_model),
    judge_kind = case when d.paragraph_text is null then i.judge_kind else d.judge_kind end,
    judge_model = case when d.paragraph_text is null then i.judge_model else d.judge_model end,
    judge_verdict = case when d.paragraph_text is null then i.judge_verdict else d.judge_verdict end,
    judge_confidence = case when d.paragraph_text is null then i.judge_confidence else d.judge_confidence end,
    judge_details = case when d.paragraph_text is null then i.judge_details else d.judge_details end,
    code_check_violations = coalesce(p_patch -> 'code_check_violations', d.code_check_violations),
    flag_reasons = coalesce(array(select jsonb_array_elements_text(p_patch -> 'flag_reasons')), '{}'::text[]),
    review_status = p_patch ->> 'review_status',
    public_visible = true,
    source_summary = coalesce(d.source_summary, d.fact_sheet_json ->> 'source_summary', i.source_summary),
    updated_with_cds_year = case
      when d.paragraph_text is null then d.fact_sheet_json ->> 'updated_with_cds_year'
      else d.updated_with_cds_year
    end,
    generated_at = d.generated_at,
    published_at = now(),
    updated_at = now()
  where i.school_id = p_school_id;

  delete from public.school_insight_drafts where school_id = p_school_id;
  return 'published';
end;
$$;

revoke all on function public.promote_school_insight_draft(text, text, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.promote_school_insight_draft(text, text, timestamptz, jsonb) to service_role;

-- The data went back to what the live fact sheet holds: a draft written from other data must not be approvable.
-- p_draft_hash and p_draft_updated_at are the draft the caller read; a newer one from another run is left alone.
create or replace function public.drop_stale_school_insight_draft(
  p_school_id text,
  p_current_hash text,
  p_draft_hash text,
  p_draft_updated_at timestamptz
)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_count integer;
begin
  delete from public.school_insight_drafts d
  where d.school_id = p_school_id
    and d.input_hash = p_draft_hash
    and d.updated_at = p_draft_updated_at
    and d.input_hash <> p_current_hash
    and exists (select 1 from public.school_fact_sheets f
                where f.school_id = p_school_id and f.input_hash = p_current_hash);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.drop_stale_school_insight_draft(text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.drop_stale_school_insight_draft(text, text, text, timestamptz) to service_role;

-- A suppression (review.py suppress, or the operator's invalidation) also rejects the waiting draft, in the same
-- transaction, so approving cannot bring the paragraph back by accident.
create or replace function public.reject_draft_of_suppressed_insight()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.school_insight_drafts set status = 'rejected', updated_at = now() where school_id = new.school_id;
  return new;
end;
$$;

revoke all on function public.reject_draft_of_suppressed_insight() from public;

create trigger school_insights_suppression_rejects_draft
  after update of review_status on public.school_insights
  for each row
  when (new.review_status = 'suppressed')
  execute function public.reject_draft_of_suppressed_insight();

-- ADR 0008 takedown (20261204130000): as before, and it also deletes drafts written from the school's data or
-- quoting the document.
create or replace function public.hide_insights_for_hidden_document()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_school_ids text[];
begin
  select coalesce(array_agg(distinct s.school_id), '{}'::text[])
    into v_school_ids
  from (
    select new.school_id as school_id
    union all
    select f.school_id
    from public.school_fact_sheets f
    where f.fact_sheet_json -> 'source_document_ids' ? new.id::text
  ) s
  where s.school_id is not null;

  update public.school_insights
  set public_visible = false,
      review_status = 'suppressed',
      flag_reasons = case when 'takedown' = any (flag_reasons) then flag_reasons else flag_reasons || array['takedown'] end,
      updated_at = now()
  where school_id = any (v_school_ids);

  delete from public.school_fact_sheets
  where school_id = any (v_school_ids);

  delete from public.school_insight_drafts
  where school_id = any (v_school_ids)
     or fact_sheet_json -> 'source_document_ids' ? new.id::text;

  return new;
end;
$$;

-- 20261216000000's, plus: the operator's hold or suppression also deletes the affected drafts. A routine refresh
-- ('flag') leaves them for the next insights run.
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
  if p_review_status is null or p_review_status not in ('pending', 'suppressed', 'flag') then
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

  if p_review_status = 'flag' then
    -- Mark it once; a repeat refresh changes nothing (no updated_at churn).
    update public.school_insights
    set flag_reasons = flag_reasons || array['source_refreshed'],
        updated_at = now()
    where school_id = any (v_school_ids)
      and not ('source_refreshed' = any (flag_reasons));
    return;
  end if;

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

  delete from public.school_insight_drafts
  where school_id = any (v_school_ids)
     or fact_sheet_json -> 'source_document_ids' ? p_document_id::text;
end;
$$;

commit;
