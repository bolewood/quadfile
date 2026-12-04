-- PRD 041 Rollout step 2: the shared, materialized trend projection.
--
-- One row per school, metric, source and year. Written in batch by
-- tools/trends/build_school_trend_years.ts, a Node script that imports the
-- site's own TypeScript gates (web/src/lib/c1-hub-gate.ts, acceptance-history.ts,
-- campus-filings.ts, trend-gates.ts), so the hub, /acceptance-rate, year pages
-- and the PRD 041 fact sheets read one gated number. A live view over
-- ipeds_facts + cds_artifacts would exceed PostgREST's 8-second timeout, and
-- the C1 gate is TypeScript, not SQL.
--
-- Contract pinned by web/src/lib/trend-years.test.ts (columns, CHECK lists,
-- policy, indexes, RPCs) against web/src/lib/trend-years.ts.

create table public.school_trend_years (
  school_id           text not null,
  ipeds_id            text,
  metric_key          text not null,
  -- "2024-25" for CDS and IPEDS; the Scorecard release label for Scorecard.
  academic_year       text not null,
  year_start          integer not null,
  -- Null only for suppressed rows: a suppressed value is never stored.
  value_numeric       numeric,
  unit                text not null,
  source              text not null,
  -- Printed with the number: "2025-26 CDS", "2024-25 IPEDS", "Scorecard 2022-23".
  source_year_label   text not null,
  gate_status         text not null,
  -- c1-hub-gate.ts GateReason for C1 rows; a TREND_GATE_REASONS code otherwise.
  gate_reason         text not null,
  is_level_only       boolean not null default false,
  -- campus-filings.ts `combined`: one CDS covers several campuses. The hub
  -- shows these numbers with a note; peer-bucket aggregation excludes them.
  combined_filing     boolean not null default false,
  -- The CDS document a row was read from. ON DELETE CASCADE rather than SET
  -- NULL: a CDS number whose document is gone must not keep showing as if it
  -- were still sourced.
  source_document_id  uuid references public.cds_documents(id) on delete cascade,
  refreshed_at        timestamptz not null default now(),

  -- source is in the key so a metric that switches source (CDS B22 to IPEDS
  -- retention) keeps both rows and the chart breaks the line between them.
  primary key (school_id, metric_key, source, year_start),

  constraint school_trend_years_metric_key_valid check (metric_key in (
    'admit_rate',
    'enrolled_share',
    'applicants',
    'admitted',
    'enrolled',
    'sat_25',
    'sat_75',
    'sat_submit_rate',
    'act_25',
    'act_75',
    'act_submit_rate',
    'retention_rate',
    'sticker_price_in_state',
    'sticker_price_out_of_state',
    'avg_need_grant',
    'avg_net_price',
    'earnings_10yr_median'
  )),
  constraint school_trend_years_unit_valid check (unit in ('rate', 'count', 'usd', 'score')),
  constraint school_trend_years_source_valid check (source in ('cds', 'ipeds', 'scorecard')),
  constraint school_trend_years_gate_status_valid check (gate_status in ('passed', 'suppressed')),
  constraint school_trend_years_passed_has_value check (gate_status <> 'passed' or value_numeric is not null),
  constraint school_trend_years_suppressed_has_no_value check (gate_status <> 'suppressed' or value_numeric is null),
  -- Rates are fractions on [0, 1] (0.24 = 24%), never percents.
  constraint school_trend_years_rate_is_fraction check (unit <> 'rate' or value_numeric is null or value_numeric between 0 and 1),
  constraint school_trend_years_nonnegative check (value_numeric is null or value_numeric >= 0),
  -- Scorecard is one snapshot per school: a level, never a trend line.
  constraint school_trend_years_level_only_metrics check (
    is_level_only = (metric_key in ('avg_net_price', 'earnings_10yr_median'))
  ),
  constraint school_trend_years_cds_has_document check (source <> 'cds' or source_document_id is not null),
  constraint school_trend_years_reason_present check (length(gate_reason) > 0)
);

comment on table public.school_trend_years is
  'PRD 041 materialized trend projection: one gated value per school, metric, source and year. Refreshed by tools/trends/build_school_trend_years.ts; never edited by hand.';
comment on column public.school_trend_years.gate_reason is
  'Audit trail: c1-hub-gate.ts GateReason for C1 metrics, else a TREND_GATE_REASONS code from web/src/lib/trend-gates.ts.';
comment on column public.school_trend_years.is_level_only is
  'True for Scorecard average net price and earnings: one snapshot per school, never drawn as a trend.';

-- Hub reads: one school, passing rows, by metric, newest first.
create index school_trend_years_school_idx
  on public.school_trend_years (school_id, gate_status, metric_key, year_start desc);

-- Peer buckets (PRD 041 signal ranking): every school's value for a metric and year.
create index school_trend_years_metric_year_idx
  on public.school_trend_years (metric_key, gate_status, year_start);

-- Takedown cleanup and the cascade from cds_documents.
create index school_trend_years_document_idx
  on public.school_trend_years (source_document_id)
  where source_document_id is not null;

-- Public read: passing rows only. Suppressed rows hold no value (CHECK above)
-- and stay visible to the service role for audit. ADR 0008 is enforced on
-- write instead of per read: the builder drops withdrawn, verified-absent and
-- removed documents (and every row for a school left with none), and the
-- trigger below deletes a document's rows the moment it is taken down. A
-- per-row EXISTS against cds_documents in this policy would slow every
-- peer-bucket aggregation for a guarantee the writes already give.
alter table public.school_trend_years enable row level security;

create policy school_trend_years_public_read on public.school_trend_years
  for select to anon, authenticated
  using (gate_status = 'passed');

-- Read-only for the public (Supabase's default privileges would also grant
-- writes, which RLS already blocks; revoke them so intent is explicit). The
-- refresh RPCs are security invoker, so the service role writes the table
-- with its own privileges: grant them explicitly rather than rely on defaults.
revoke all on table public.school_trend_years from public;
revoke all on table public.school_trend_years from anon, authenticated;
grant select on public.school_trend_years to anon, authenticated;
grant all on table public.school_trend_years to service_role;

-- Atomic per-school refresh: the builder computes a school's rows, then hands
-- them to this RPC; delete + insert run in one transaction, so a failure
-- mid-refresh never leaves a school half-written. An empty array deletes the
-- school's rows (every filing withdrawn, or no public document left).
create or replace function public.replace_school_trend_years(
  p_school_id text,
  p_rows jsonb default '[]'::jsonb
)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  inserted_count integer;
begin
  if p_school_id is null or length(p_school_id) = 0 then
    raise exception 'p_school_id is required';
  end if;

  if p_rows is null then
    p_rows := '[]'::jsonb;
  end if;

  if jsonb_typeof(p_rows) <> 'array' then
    raise exception 'p_rows must be a JSON array';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_rows) as r(value)
    where r.value ->> 'school_id' is distinct from p_school_id
  ) then
    raise exception 'all rows must match p_school_id';
  end if;

  delete from public.school_trend_years
  where school_id = p_school_id;

  insert into public.school_trend_years (
    school_id,
    ipeds_id,
    metric_key,
    academic_year,
    year_start,
    value_numeric,
    unit,
    source,
    source_year_label,
    gate_status,
    gate_reason,
    is_level_only,
    combined_filing,
    source_document_id
  )
  select
    school_id,
    ipeds_id,
    metric_key,
    academic_year,
    year_start,
    value_numeric,
    unit,
    source,
    source_year_label,
    gate_status,
    gate_reason,
    is_level_only,
    combined_filing,
    source_document_id
  from jsonb_to_recordset(p_rows) as r(
    school_id text,
    ipeds_id text,
    metric_key text,
    academic_year text,
    year_start integer,
    value_numeric numeric,
    unit text,
    source text,
    source_year_label text,
    gate_status text,
    gate_reason text,
    is_level_only boolean,
    combined_filing boolean,
    source_document_id uuid
  );

  get diagnostics inserted_count = row_count;
  return inserted_count;
end;
$$;

comment on function public.replace_school_trend_years(text, jsonb) is
  'Atomically replaces every school_trend_years row for one school. Service role only (tools/trends/build_school_trend_years.ts --apply).';

revoke all on function public.replace_school_trend_years(text, jsonb) from public;
grant execute on function public.replace_school_trend_years(text, jsonb) to service_role;

-- Full-catalog refresh: drop schools the build no longer produced (no public
-- document left, or the slug became an alias of another school).
create or replace function public.prune_school_trend_years(p_keep_school_ids text[])
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  deleted_count integer;
begin
  if p_keep_school_ids is null or cardinality(p_keep_school_ids) = 0 then
    raise exception 'refusing to prune with an empty keep list';
  end if;

  delete from public.school_trend_years
  where not (school_id = any (p_keep_school_ids));

  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

comment on function public.prune_school_trend_years(text[]) is
  'Deletes school_trend_years rows for schools missing from a full-catalog build. Service role only.';

revoke all on function public.prune_school_trend_years(text[]) from public;
grant execute on function public.prune_school_trend_years(text[]) to service_role;

-- ADR 0008: a takedown (participation_status 'withdrawn' or 'verified_absent',
-- or removed_at set) removes that document's numbers at once, without waiting
-- for the next batch refresh. Federal rows for the school go at its next
-- refresh, when the builder finds no public document left.
create or replace function public.delete_trend_years_for_hidden_document()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.participation_status in ('withdrawn', 'verified_absent') or new.removed_at is not null then
    delete from public.school_trend_years
    where source_document_id = new.id;
  end if;
  return new;
end;
$$;

revoke all on function public.delete_trend_years_for_hidden_document() from public;

create trigger cds_documents_takedown_clears_trend_years
  after update of participation_status, removed_at on public.cds_documents
  for each row
  when (
    (new.participation_status in ('withdrawn', 'verified_absent') or new.removed_at is not null)
    and (
      old.participation_status is distinct from new.participation_status
      or old.removed_at is distinct from new.removed_at
    )
  )
  execute function public.delete_trend_years_for_hidden_document();
