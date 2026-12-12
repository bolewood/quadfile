-- PRD 050 step 1a: per-column provenance for College Scorecard values.
--
-- Schema only. No backfill and no data changes: scorecard_summary.release_id
-- stays null until tools/scorecard/refresh_summary.py loads a release.
--
-- A school that a later release drops keeps its row. release_id says which
-- release the values came from and is_current_release says whether that is the
-- current one, so a retained row is never read as a current record.

-- The ALTERs below need an exclusive lock on scorecard_summary, which the public
-- site reads. Waiting for it queues every later read behind this migration, so
-- give up after 5 seconds and run it again. The explicit transaction makes the
-- timeout apply and keeps the file all or nothing.
begin;
set local lock_timeout = '5s';

-- One row per Scorecard release Quadfile has loaded.
create table public.scorecard_releases (
  release_id          text primary key,          -- '2026-06-10' (the file's date stamp)
  csv_zip_file        text not null,             -- 'Most-Recent-Cohorts-Institution_06102026.zip'
  csv_zip_sha256      text not null,             -- of the zip as downloaded
  csv_sha256          text not null,             -- of the CSV inside it
  dictionary_sha256   text not null,
  dictionary_released date not null,             -- README "Released" date
  errata_reason       text,                      -- set only when loaded with --errata-dictionary
  baseline_release_id text references public.scorecard_releases,  -- release check 2 compared with; null on the first load
  restated_columns    jsonb,                     -- {column: reason} from --restated-period, normally null
  dictionary_archive  text not null,             -- storage path of the archived dictionary
  csv_zip_archive     text not null,             -- storage path of the archived CSV zip
  csv_zip_url         text,                      -- where the CSV zip was downloaded from
  merged_zip_file     text,                      -- 'College_Scorecard_Raw_Data_06102026.zip'
  merged_zip_sha256   text,
  merged_zip_url      text,                      -- too large to archive: URL and hash instead
  -- Null for a validated load. Set for a release registered after the fact,
  -- only to say where retained rows came from: checks 1-4 did not gate it and
  -- the load did not compare its values with merged files. The text says so, and
  -- names any column whose period is unknown.
  historical_registration text,
  loaded_at           timestamptz not null default now(),
  is_current          boolean not null default false,
  check (historical_registration is not null
         or (merged_zip_file is not null and merged_zip_sha256 is not null and merged_zip_url is not null)),
  check (historical_registration is null or not is_current)
);
create unique index on public.scorecard_releases (is_current) where is_current;

-- One row per (release, Quadfile column).
create table public.scorecard_field_provenance (
  release_id          text not null references public.scorecard_releases,
  column_name         text not null,             -- 'avg_net_price'
  source_variables    text[] not null,           -- {NPT4_PUB,NPT4_PRIV}
  merged_file         text,                      -- '2024_25' (cohort map column 3)
  cohort_map_text     text not null,             -- verbatim dictionary text
  period_kind         text not null check (period_kind in
                        ('academic_year','fall_snapshot','fall_cohort','aid_cohort','entry_cohort_measured',
                         'measured_cohort','fiscal_year','mixed','as_of','unverified')),
  period_label        text not null,             -- '2023–24 school year' ('' when unverified)
  cohort_label        text,                      -- 'first-time, full-time undergraduates'
  population_label    text,                      -- 'Title IV federal-aid recipients; in-state only at public colleges'
  dollar_basis        text check (dollar_basis in ('nominal','real','not_dollars')),
  dollar_year         int,                       -- 2022 for real dollars
  verified_by         text not null check (verified_by in ('dictionary','dictionary+values','unverified')),
  primary key (release_id, column_name),
  -- unverified only through the reviewed override, and then with no period at all
  check ((verified_by = 'unverified') = (period_kind = 'unverified')),
  check (verified_by <> 'unverified' or period_label = '')
);

alter table public.scorecard_summary add column release_id text references public.scorecard_releases;
alter table public.scorecard_summary add column npc_url text;
alter table public.scorecard_summary add column is_current_release boolean not null default false;
alter table public.scorecard_summary add constraint scorecard_summary_current_has_release
  check (not is_current_release or release_id is not null);

comment on column public.scorecard_summary.is_current_release is
  'True when the row came from the current Scorecard release. False with a release_id means the current release dropped the school and these are older values. All false with a null release_id until the first load.';

comment on column public.scorecard_summary.npc_url is
  'The school''s net price calculator link from NPCURL. Untrusted text: stored only if it parses as an http(s) URL.';

-- Public read, service-role write, the same pattern as scorecard_summary.
alter table public.scorecard_releases enable row level security;
alter table public.scorecard_field_provenance enable row level security;

create policy scorecard_releases_public_read on public.scorecard_releases
  for select to anon, authenticated using (true);
create policy scorecard_field_provenance_public_read on public.scorecard_field_provenance
  for select to anon, authenticated using (true);

revoke all on table public.scorecard_releases, public.scorecard_field_provenance
  from public, anon, authenticated;
grant select on table public.scorecard_releases, public.scorecard_field_provenance
  to anon, authenticated;
grant all on table public.scorecard_releases, public.scorecard_field_provenance to service_role;

-- The federal source files, kept for reproducibility: they are replaced in
-- place upstream. Private; the loader writes with the service-role key.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'scorecard-archive',
  'scorecard-archive',
  false,
  52428800,  -- 50 MB; the CSV zip is about 24 MB, the raw data zip does not fit
  array['application/zip', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']
)
on conflict (id) do nothing;

commit;
