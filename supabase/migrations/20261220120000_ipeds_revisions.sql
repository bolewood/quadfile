-- Append-only evidence log of IPEDS table sources the loader has observed.
--
-- ipeds_releases is keyed by (collection_year, release_type, metadata_sha256),
-- so NCES can republish table CSVs under an unchanged Tablesdoc and a load
-- would replace data in the same release. Each row here records one observed
-- input (release + table + source sha256) together with the committed source
-- it was planned against (baseline), a compact per-UNITID digest map and the
-- diff. It is written BEFORE data writes and is independent of committed
-- state: ipeds_tables.source_sha256 is only set after raw rows, facts and
-- pruning finish, so "observation newer than committed sha" means an
-- interrupted load that may be retried with the same file only.
--
-- Facts are not copied: digests are 16 hex chars per UNITID per table.
-- Rows are immutable (UPDATE/DELETE/TRUNCATE rejected); retries insert with
-- ON CONFLICT DO NOTHING on the natural key, which does not fire the trigger.

create table if not exists public.ipeds_source_revisions (
  seq                     bigint generated always as identity unique,
  id                      uuid primary key default gen_random_uuid(),
  release_id              uuid not null references public.ipeds_releases(id) on delete restrict,
  table_name              text not null check (table_name = upper(table_name)),
  source_sha256           text not null check (source_sha256 ~ '^[0-9a-f]{64}$'),
  baseline_source_sha256  text check (baseline_source_sha256 is null or baseline_source_sha256 ~ '^[0-9a-f]{64}$'),
  baseline_key            text generated always as (coalesce(baseline_source_sha256, '')) stored,
  observation_kind        text not null check (observation_kind in ('initial', 'unchanged', 'revised', 'legacy_verified')),
  metadata_sha256         text not null,
  release_type            text not null check (release_type in ('preliminary', 'provisional', 'final')),
  data_url                text,
  row_count               integer check (row_count is null or row_count >= 0),
  row_digest_algo         text not null,
  row_digests             jsonb not null check (jsonb_typeof(row_digests) = 'object'),
  change_summary          jsonb not null default '{}'::jsonb,
  recorded_at             timestamptz not null default now(),
  constraint ipeds_source_revisions_observation_key
    unique (release_id, table_name, source_sha256, baseline_key)
);

comment on table public.ipeds_source_revisions is
  'Append-only evidence of IPEDS table sources observed by tools/ipeds/load_release.py. '
  'seq gives deterministic order. row_digests maps UNITID -> truncated sha256 of the raw row '
  'that ipeds_raw_rows stores for it. legacy_verified = a pre-tracking table whose live raw '
  'rows matched the observed file exactly.';

create or replace function public.ipeds_source_revisions_immutable()
returns trigger
language plpgsql
as $$
begin
  raise exception 'ipeds_source_revisions is append-only (% rejected)', tg_op
    using errcode = 'insufficient_privilege';
end;
$$;

drop trigger if exists ipeds_source_revisions_no_update on public.ipeds_source_revisions;
create trigger ipeds_source_revisions_no_update
  before update or delete on public.ipeds_source_revisions
  for each row execute function public.ipeds_source_revisions_immutable();

drop trigger if exists ipeds_source_revisions_no_truncate on public.ipeds_source_revisions;
create trigger ipeds_source_revisions_no_truncate
  before truncate on public.ipeds_source_revisions
  for each statement execute function public.ipeds_source_revisions_immutable();

-- Service role writes; no public policies (evidence is operational, not served).
alter table public.ipeds_source_revisions enable row level security;
revoke all on public.ipeds_source_revisions from anon, authenticated;
revoke all on public.ipeds_source_revisions from public, service_role;
grant select, insert on public.ipeds_source_revisions to service_role;
