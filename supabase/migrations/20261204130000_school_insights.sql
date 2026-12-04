-- PRD 041 Rollout step 4: hidden insight pipeline storage.
--
-- school_fact_sheets: the deterministic fact sheet and ranked signals the
-- writers saw, keyed by school, with the input hash that lets the worker
-- skip unchanged schools without calling a model.
--
-- school_insights: one generated multi-year summary paragraph per school,
-- with the writer, judge and code-check record behind it. Every row is
-- written hidden (public_visible = false, review_status = 'pending'); only
-- an operator approval (tools/insights/review.py) or, after the launch
-- review, the worker's steady-state mode makes a row public.
--
-- Written by tools/insights/run_insights.ts through
-- replace_school_insight_bundle(); reviewed with tools/insights/review.py.
-- Contract pinned by web/src/lib/school-insights.test.ts against
-- web/src/lib/school-insights.ts.

create table public.school_fact_sheets (
  school_id            text primary key,
  input_hash           text not null,
  fact_sheet_json      jsonb not null,
  ranked_signals_json  jsonb not null,
  built_at             timestamptz not null default now(),

  constraint school_fact_sheets_hash_is_sha256 check (input_hash ~ '^[0-9a-f]{64}$'),
  constraint school_fact_sheets_sheet_is_object check (jsonb_typeof(fact_sheet_json) = 'object'),
  constraint school_fact_sheets_signals_is_array check (jsonb_typeof(ranked_signals_json) = 'array')
);

comment on table public.school_fact_sheets is
  'PRD 041 fact sheet (facts, series, changes, flags, peer stats) and ranked signals per school. Built from school_trend_years passing rows by tools/insights/run_insights.ts; never edited by hand.';
comment on column public.school_fact_sheets.input_hash is
  'SHA-256 of the canonical writer input (pipeline version, school identity, facts without peer stats, signal order). Same hash: no new model calls.';

create table public.school_insights (
  school_id              text primary key,
  input_hash             text not null,
  -- Fact-id tags stripped: the text a reader sees.
  paragraph_text         text not null,
  -- Fact-id tags kept ("24%{admit_rate}"): the audit trail behind every number.
  tagged_text            text not null,
  writer_kind            text not null,
  writer_model           text not null,
  judge_kind             text not null,
  judge_model            text,
  judge_verdict          text not null,
  judge_confidence       numeric(5, 4),
  judge_details          jsonb not null default '{}'::jsonb,
  code_check_violations  jsonb not null default '[]'::jsonb,
  flag_reasons           text[] not null default '{}',
  review_status          text not null default 'pending',
  public_visible         boolean not null default false,
  -- "Based on CDS 2022–23 to 2025–26, IPEDS 2022–23 to 2024–25, and College Scorecard 2022–23".
  source_summary         text not null,
  updated_with_cds_year  text,
  generated_at           timestamptz not null default now(),
  published_at           timestamptz,
  updated_at             timestamptz not null default now(),

  constraint school_insights_hash_is_sha256 check (input_hash ~ '^[0-9a-f]{64}$'),
  constraint school_insights_writer_kind_valid check (writer_kind in ('llm', 'clause_composer')),
  constraint school_insights_judge_kind_valid check (judge_kind in ('jev_decisions', 'openrouter_chat', 'code_only')),
  constraint school_insights_judge_verdict_valid check (judge_verdict in ('pass', 'fail', 'flagged', 'skipped')),
  constraint school_insights_review_status_valid check (review_status in ('pending', 'approved', 'edited', 'suppressed', 'failed')),
  constraint school_insights_confidence_range check (judge_confidence is null or judge_confidence between 0 and 1),
  -- A paragraph is public only after an approval or an operator edit.
  constraint school_insights_public_needs_review check (not public_visible or review_status in ('approved', 'edited')),
  constraint school_insights_public_has_published_at check (not public_visible or published_at is not null),
  -- No judge ran (code checks only): the verdict says so.
  constraint school_insights_code_only_is_skipped check ((judge_kind = 'code_only') = (judge_verdict = 'skipped')),
  constraint school_insights_text_present check (length(btrim(paragraph_text)) > 0 and length(btrim(tagged_text)) > 0),
  constraint school_insights_details_is_object check (jsonb_typeof(judge_details) = 'object'),
  constraint school_insights_violations_is_array check (jsonb_typeof(code_check_violations) = 'array')
);

comment on table public.school_insights is
  'PRD 041 generated multi-year summary paragraph per school (CC BY 4.0, DATA_LICENSE.md). Hidden until reviewed: public_visible requires review_status approved or edited.';
comment on column public.school_insights.flag_reasons is
  'Why a draft waits for an operator: first_paragraph, large_change_review, writer_fallback, judge_low_confidence, not_distinct, takedown, ...';

-- Review queue: newest first within a status.
create index school_insights_review_idx
  on public.school_insights (review_status, generated_at desc);

-- Public reads touch visible rows only.
create index school_insights_public_idx
  on public.school_insights (school_id)
  where public_visible;

-- Takedown lookup: which fact sheets quoted a document (see trigger below).
create index school_fact_sheets_document_ids_idx
  on public.school_fact_sheets using gin ((fact_sheet_json -> 'source_document_ids'));

-- RLS. The public reads published paragraphs only, and a fact sheet only when
-- its school's paragraph is published (the sheet then explains public text).
-- Drafts, failures and suppressed rows are visible to the service role alone.
alter table public.school_insights enable row level security;
alter table public.school_fact_sheets enable row level security;

create policy school_insights_public_read on public.school_insights
  for select to anon, authenticated
  using (public_visible = true);

create policy school_fact_sheets_public_read on public.school_fact_sheets
  for select to anon, authenticated
  using (exists (
    select 1
    from public.school_insights i
    where i.school_id = school_fact_sheets.school_id
      and i.public_visible = true
  ));

-- Read-only for the public; the worker and review CLI write with the service
-- role, through security-invoker RPCs and PostgREST PATCH, so grant it
-- explicitly rather than rely on Supabase defaults.
revoke all on table public.school_insights from public;
revoke all on table public.school_insights from anon, authenticated;
grant select on public.school_insights to anon, authenticated;
grant all on table public.school_insights to service_role;

revoke all on table public.school_fact_sheets from public;
revoke all on table public.school_fact_sheets from anon, authenticated;
grant select on public.school_fact_sheets to anon, authenticated;
grant all on table public.school_fact_sheets to service_role;

-- Atomic per-school write: the fact sheet and its paragraph land together, so
-- a failure never leaves a paragraph next to a sheet it was not written from.
-- p_insight null: the school has nothing to say (no trend fact), so its
-- paragraph is removed and only the sheet is kept.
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

  if p_insight is null or p_insight = 'null'::jsonb then
    delete from public.school_insights where school_id = p_school_id;
    return 'fact_sheet_only';
  end if;

  if jsonb_typeof(p_insight) <> 'object' then
    raise exception 'p_insight must be a JSON object or null';
  end if;
  if p_insight ->> 'school_id' is distinct from p_school_id then
    raise exception 'p_insight.school_id must match p_school_id';
  end if;
  if p_insight ->> 'input_hash' is distinct from v_hash then
    raise exception 'p_insight.input_hash must match the fact sheet input_hash';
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
    p_insight ->> 'paragraph_text',
    p_insight ->> 'tagged_text',
    p_insight ->> 'writer_kind',
    p_insight ->> 'writer_model',
    p_insight ->> 'judge_kind',
    p_insight ->> 'judge_model',
    p_insight ->> 'judge_verdict',
    (p_insight ->> 'judge_confidence')::numeric(5, 4),
    coalesce(p_insight -> 'judge_details', '{}'::jsonb),
    coalesce(p_insight -> 'code_check_violations', '[]'::jsonb),
    coalesce(array(select jsonb_array_elements_text(p_insight -> 'flag_reasons')), '{}'::text[]),
    coalesce(p_insight ->> 'review_status', 'pending'),
    coalesce((p_insight ->> 'public_visible')::boolean, false),
    p_insight ->> 'source_summary',
    p_insight ->> 'updated_with_cds_year',
    now(),
    case when coalesce((p_insight ->> 'public_visible')::boolean, false) then now() else null end,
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

  return case when coalesce((p_insight ->> 'public_visible')::boolean, false) then 'published' else 'hidden' end;
end;
$$;

comment on function public.replace_school_insight_bundle(text, jsonb, jsonb) is
  'Atomically upserts one school''s fact sheet and paragraph (or removes the paragraph when p_insight is null). Service role only (tools/insights/run_insights.ts --apply).';

revoke all on function public.replace_school_insight_bundle(text, jsonb, jsonb) from public;
grant execute on function public.replace_school_insight_bundle(text, jsonb, jsonb) to service_role;

-- ADR 0008: a takedown (participation_status 'withdrawn' or 'verified_absent',
-- or removed_at set) hides the school's paragraph and deletes its fact sheet at
-- once, without waiting for the next worker run.
--
-- Scope is wider than "the school has no public document left": a paragraph
-- can quote the withdrawn year while other years remain, so any takedown of a
-- document the school files, or that its fact sheet quoted (alias merges can
-- put another slug's document on the sheet), hides the paragraph. The next
-- worker run rebuilds the sheet from what is left; its new hash produces a new
-- hidden draft for review. The row is kept (not deleted) so the review CLI
-- shows why the paragraph went away.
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

  return new;
end;
$$;

revoke all on function public.hide_insights_for_hidden_document() from public;

create trigger cds_documents_takedown_hides_insights
  after update of participation_status, removed_at on public.cds_documents
  for each row
  when (
    (new.participation_status in ('withdrawn', 'verified_absent') or new.removed_at is not null)
    and (
      old.participation_status is distinct from new.participation_status
      or old.removed_at is distinct from new.removed_at
    )
  )
  execute function public.hide_insights_for_hidden_document();
