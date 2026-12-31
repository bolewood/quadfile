-- Holds a new single HTML file privately until it is admitted, instead of filing it on arrival.
--
-- record_source_arrival keeps its name, grant and answers, and takes one more optional argument. Its body moves to a private schema, and a
-- wrapper holds only what that body would newly file: one HTML file from the archiver. Other formats, genuine
-- packages, existing documents and existing holds take the same path as before.
--
-- Off until the database owner runs html_admission.set_state('active'). From then on the gate only closes further:
-- 'paused' keeps retaining originals and publishes nothing, and there is no way back to 'off'. No RPC changes it.
-- The original bytes stay in private tables. Nothing here schedules work, and nothing deletes a retained original
-- or an unfinished one.
--
-- Storage is a second, separate switch. The owner sets limits once with html_admission.set_storage, and each pass of
-- the decision process has the upload handler measure the disk for a short lease. Without both, a new HTML file is
-- refused with 53400 before anything is kept, and the archiver retries it on a later visit. It is never filed the old
-- way instead.
--
-- service_role delivers originals. By itself it can never read one back, decide on it or file it: each such call must
-- also carry a proof made with a key that only the decision process and one private row hold. Neither is enough alone.
-- There is no key until the owner runs html_admission.issue_key(), and without one every such call is denied.

begin;

set local lock_timeout = '5s';

do $$
begin
  if not exists (select from pg_extension e join pg_namespace n on n.oid = e.extnamespace
                 where e.extname = 'pgcrypto' and n.nspname = 'extensions') then
    raise exception 'html_admission: pgcrypto is required in the extensions schema';
  end if;
end $$;

create schema html_admission;
comment on schema html_admission is
  'Owner only. Never add to the API schemas and never grant to service_role, anon or authenticated.';

create table html_admission.control (
  only_row         boolean primary key default true check (only_row),
  state            text not null default 'off' check (state in ('off', 'active', 'paused')),
  activated_at     timestamptz,  -- the first activation; a pause does not change it
  state_changed_at timestamptz not null default now(),
  check ((state = 'off') = (activated_at is null))
);
insert into html_admission.control default values;

-- What the owner lets this schema keep, on which disk, and the last reading of that disk. Files and bytes are for good,
-- since nothing is deleted. The lease is short, because PostgreSQL cannot see how much disk is free. All of it starts
-- empty.
create table html_admission.storage (
  only_row          boolean primary key default true check (only_row),
  -- Set by the owner.
  files             integer not null default 0 check (files between 0 and 64),
  file_bytes        bigint not null default 0 check (file_bytes between 0 and 52428800),
  total_bytes       bigint not null default 0 check (total_bytes between 0 and 67108864),
  reserve_bytes     bigint check (reserve_bytes >= 1073741824),  -- free space that must never be used
  mountpoint        text check (mountpoint ~ '^/[!-~]{0,254}$'),
  device            text check (device ~ '^[!-~]{1,255}$'),
  size_bytes        bigint check (size_bytes > reserve_bytes),
  -- Set by a measurement, and emptied when the next one starts.
  free_bytes        bigint check (free_bytes between 0 and size_bytes),
  measured_at       timestamptz,
  expires_at        timestamptz check (expires_at <= measured_at + interval '20 minutes'),
  database_bytes    bigint,       -- the starting points growth is counted from
  wal_position      pg_lsn,
  server_started_at timestamptz,
  last_measured_at  timestamptz,  -- kept when the lease ends: no reading is used twice
  check (num_nulls(reserve_bytes, mountpoint, device, size_bytes) in (0, 4)),
  check (num_nulls(free_bytes, measured_at, expires_at, database_bytes, wal_position, server_started_at) in (0, 6)),
  check (free_bytes is null or mountpoint is not null)
);
insert into html_admission.storage default values;

-- How large the database and its log were when each recent measurement began. The disk may be read a little before
-- that, so growth is counted from the last of these that is not later than the reading.
create table html_admission.meter_mark (
  at                timestamptz not null,
  database_bytes    bigint not null,
  wal_position      pg_lsn not null,
  server_started_at timestamptz not null
);

-- One row per file, address and provenance for a school year. These never change, so a decision covers exactly one.
create table html_admission.candidate (
  id                        uuid primary key default gen_random_uuid(),
  school_id                 text not null,
  school_name               text not null,
  ipeds_id                  text,
  identity_conflict         boolean not null default false,  -- a later delivery named another school or id
  cds_year                  text not null,
  source_url                text not null,
  sha256                    text not null,
  producer_version          text not null,
  source_provenance         text not null,
  source_format             text,
  source_http_last_modified timestamptz,
  notes                     jsonb not null,
  state                     text not null default 'receiving' check (state in
                              ('receiving', 'ready', 'approved', 'authorized', 'filed', 'held', 'rejected')),
  outcome                   text,         -- the last decision's reason, or what stopped it
  chunk_total               integer not null check (chunk_total between 1 and 200),  -- declared on arrival
  byte_count                bigint check (byte_count between 1 and 52428800),
  first_seen_at             timestamptz not null default now(),
  last_seen_at              timestamptz not null default now(),
  due_at                    timestamptz not null default now(),
  request_key               text,
  request_expires_at        timestamptz,
  decided_at                timestamptz,
  reservation_id            bigint,       -- the upload reservation this row made in source_arrival_holds
  exposed_at                timestamptz,  -- when a public object may first have existed
  document_id               uuid,
  filed_at                  timestamptz,
  check ((state = 'receiving') = (byte_count is null)),
  check ((state = 'filed') = (document_id is not null)),
  check (state not in ('approved', 'authorized', 'filed')
    or (request_key is not null and request_expires_at is not null and decided_at is not null))
);
create unique index candidate_identity on html_admission.candidate
  (sha256, school_id, cds_year, source_provenance, md5(source_url));
create unique index candidate_request on html_admission.candidate (request_key) where request_key is not null;
create index candidate_due on html_admission.candidate (due_at, id)
  where state in ('ready', 'approved', 'authorized', 'held');

create table html_admission.chunk (
  candidate_id uuid not null references html_admission.candidate (id),
  chunk_index  integer not null check (chunk_index >= 0),
  content      bytea not null check (octet_length(content) between 1 and 262144),
  primary key (candidate_id, chunk_index)
);
alter table html_admission.chunk alter column content set storage external;

-- Append only: every switch change, request, decision and stop. Codes and digests, never file text.
create table html_admission.log (
  id           bigint generated always as identity primary key,
  candidate_id uuid,
  at           timestamptz not null default clock_timestamp(),
  action       text not null,
  detail       jsonb not null default '{}'::jsonb check (octet_length(detail::text) <= 2048)
);
-- A request belongs to the first file that bound it, even after a hold clears it there. Two files with the same text
-- could otherwise share one, and cancelling the first would cancel the second.
create index log_candidate on html_admission.log (candidate_id);
create unique index log_request on html_admission.log ((detail ->> 'request_key')) where action = 'bind';

-- The key, and what has been used of it. A proof counts once: its tick must be later than every one before it.
create table html_admission.proof (
  only_row boolean primary key default true check (only_row),
  secret   bytea check (octet_length(secret) = 32),  -- null: nothing is accepted
  tick     bigint not null default 0,                -- the last one used, in Unix microseconds
  ticket   bytea,                                    -- digest of the publish that used it, while that is unfinished
  check (secret is not null or ticket is null)
);
insert into html_admission.proof default values;

-- The old filing path, unchanged. Only functions in this file can reach it now.
alter function public.record_source_arrival(
  text, text, text, text, text, text, text, text, text, boolean, text, text, timestamptz, jsonb, jsonb)
  set schema html_admission;
alter function html_admission.record_source_arrival(
  text, text, text, text, text, text, text, text, text, boolean, text, text, timestamptz, jsonb, jsonb)
  rename to file_arrival;

-- Rows in the log are limited too. Steps that lead to publication stop at the limit. A pause, a hold or a rejection
-- never does, and each can add only a few rows after it.
create function html_admission.log_room(p_id uuid) returns boolean
language sql stable set search_path = pg_catalog as $$
  select count(*) < case when p_id is null then 1000 else 200 end
  from html_admission.log l where l.candidate_id is not distinct from p_id
$$;

-- The most disk that new originals can take. Table and write-ahead log measured 2.1 times the bytes, and 3.3 with the
-- vacuum that later logs every page again.
create function html_admission.disk_cost(p_files bigint, p_bytes bigint) returns bigint
language sql immutable set search_path = pg_catalog as $$
  select p_files * 1048576 + p_bytes * 4
$$;

-- Bytes spoken for: a complete original at its size, an unfinished one at all it declared, however old it is.
create function html_admission.retained() returns bigint
language sql stable set search_path = pg_catalog as $$
  select coalesce(sum(coalesce(c.byte_count, c.chunk_total * 262144::bigint)), 0)::bigint
  from html_admission.candidate c
$$;

-- What unfinished uploads may still take. Their room was promised when they arrived and time does not end that.
create function html_admission.promised() returns bigint
language sql stable set search_path = pg_catalog as $$
  select html_admission.disk_cost(count(*), coalesce(sum(c.chunk_total
    - (select count(*) from html_admission.chunk k where k.candidate_id = c.id)), 0)::bigint * 262144)
  from html_admission.candidate c where c.state = 'receiving'
$$;

-- Why the lease does not leave p_needed bytes of disk, or null. Everything the database has grown by since the reading
-- counts against it, whoever wrote it, and so does all write-ahead log, as if none were ever recycled. A restart, a
-- restored copy or a clock set back ends the lease.
create function html_admission.headroom_fault(p_needed bigint default 0) returns text
language plpgsql volatile set search_path = pg_catalog as $$
declare
  s html_admission.storage;
  v_wal numeric;
  v_growth bigint;
begin
  select * into s from html_admission.storage;
  if s.expires_at is null then
    return 'no_lease';
  elsif clock_timestamp() < s.measured_at or clock_timestamp() >= s.expires_at then
    return 'lease_expired';
  elsif s.server_started_at <> pg_postmaster_start_time() then
    return 'server_restarted';
  end if;
  v_wal := pg_wal_lsn_diff(pg_current_wal_insert_lsn(), s.wal_position);
  -- A checkpoint followed by vacuum can log even the dead pages of a failed upload.
  -- A new sample resets growth but does not pay for vacuum on earlier failed writes.
  -- Keep the whole chunk relation (including TOAST) covered across renewals.
  v_growth := greatest(pg_database_size(current_database()) - s.database_bytes, 0);
  if (v_wal >= 0 and v_wal + v_growth + greatest(v_growth, pg_total_relation_size('html_admission.chunk'))
        + p_needed + 8388608
        <= s.free_bytes - s.reserve_bytes) is not true then
    return 'headroom_low';
  end if;
  return null;
end $$;

-- Why a new file of p_chunks cannot be kept now, or null. The caller holds the storage lock.
create function html_admission.storage_fault(p_chunks integer) returns text
language plpgsql volatile set search_path = pg_catalog as $$
declare
  s html_admission.storage;
  v_bytes constant bigint := p_chunks * 262144::bigint;
begin
  select * into s from html_admission.storage;
  if s.files is null or s.files = 0 then
    return 'no_allowance';
  elsif (select count(*) from html_admission.candidate) >= s.files then
    return 'files_full';
  elsif p_chunks is null then
    return 'size_missing';
  elsif v_bytes > s.file_bytes then
    return 'file_too_large';
  elsif html_admission.retained() + v_bytes > s.total_bytes then
    return 'space_full';
  end if;
  return html_admission.headroom_fault(html_admission.promised() + html_admission.disk_cost(1, v_bytes));
end $$;

create function html_admission.storage_lock() returns void
language sql volatile set search_path = pg_catalog as $$
  select pg_advisory_xact_lock(hashtextextended('html_admission', 0))
$$;

-- The owner's limits, set once and changed only here. A measurement never changes them. They open nothing by themselves:
-- this ends the lease, and only a measurement of this exact disk starts one. First confirm that the tables, the
-- write-ahead log and temporary files are all on it. The reserve must also cover what the write-ahead log may still
-- grow by. Uploads already begun keep their room under a lower limit.
create function html_admission.set_storage(
  p_files integer, p_file_bytes bigint, p_total_bytes bigint, p_reserve_bytes bigint,
  p_mountpoint text, p_device text, p_size_bytes bigint
) returns void
language plpgsql set search_path = pg_catalog as $$
declare
  s html_admission.storage;
begin
  if num_nulls(p_files, p_file_bytes, p_total_bytes, p_reserve_bytes, p_mountpoint, p_device, p_size_bytes) > 0 then
    raise exception 'set_storage: give every value';
  end if;
  update html_admission.proof set ticket = null where only_row;  -- a measurement in progress was for the old limits
  perform html_admission.storage_lock();
  select * into strict s from html_admission.storage for update;
  if (s.files, s.file_bytes, s.total_bytes, s.reserve_bytes, s.mountpoint, s.device, s.size_bytes) is distinct from
     (p_files, p_file_bytes, p_total_bytes, p_reserve_bytes, p_mountpoint, p_device, p_size_bytes) then
    if not html_admission.log_room(null) then
      raise exception 'set_storage: the log is full';
    end if;
    insert into html_admission.log (action, detail) values ('storage', jsonb_build_object('files', p_files,
      'file_bytes', p_file_bytes, 'total_bytes', p_total_bytes, 'reserve_bytes', p_reserve_bytes,
      'size_bytes', p_size_bytes));
  end if;
  update html_admission.storage
  set files = p_files, file_bytes = p_file_bytes, total_bytes = p_total_bytes, reserve_bytes = p_reserve_bytes,
      mountpoint = p_mountpoint, device = p_device, size_bytes = p_size_bytes, free_bytes = null, measured_at = null,
      expires_at = null, database_bytes = null, wal_position = null, server_started_at = null, last_measured_at = null
  where only_row;
end $$;

-- A measurement, through the bridge only. Starting one ends the lease, so a reading that never comes, or is refused,
-- leaves none. The answer tells the upload handler which disk to read.
create function html_admission.meter_start() returns jsonb
language plpgsql set search_path = pg_catalog as $$
declare
  s html_admission.storage;
begin
  perform html_admission.storage_lock();
  update html_admission.storage
  set free_bytes = null, measured_at = null, expires_at = null, database_bytes = null, wal_position = null,
      server_started_at = null
  where only_row returning * into s;
  if s.mountpoint is null then
    return '{"ok": false, "code": "meter_refused"}';
  end if;
  -- Readings are at most three minutes old, so one mark older than that is enough.
  delete from html_admission.meter_mark
  where at < (select max(m.at) from html_admission.meter_mark m where m.at < clock_timestamp() - interval '3 minutes');
  insert into html_admission.meter_mark values (clock_timestamp(), pg_database_size(current_database()),
    pg_current_wal_insert_lsn(), pg_postmaster_start_time());
  return jsonb_build_object('ok', true, 'mountpoint', s.mountpoint, 'device', s.device, 'size', s.size_bytes);
end $$;

-- The reading can only say how much is free. It must be fresh, newer than the last and of a disk of the size the owner
-- gave, and it must cover all that may still arrive, with the reserve and 64 MiB for whatever else is written.
create function html_admission.meter_finish(p_reading jsonb) returns jsonb
language plpgsql set search_path = pg_catalog as $$
declare
  s html_admission.storage;
  m html_admission.meter_mark;
  v_at timestamptz;
  v_files bigint;
begin
  perform html_admission.storage_lock();
  select * into s from html_admission.storage for update;
  if s.mountpoint is null or jsonb_typeof(p_reading) is distinct from 'object'
     or p_reading - '{free,size,observed}'::text[] <> '{}'
     or not coalesce(jsonb_typeof(p_reading -> 'free') = 'number' and p_reading ->> 'free' ~ '^[0-9]{1,18}$'
       and p_reading -> 'size' = to_jsonb(s.size_bytes) and (p_reading ->> 'free')::bigint <= s.size_bytes
       and jsonb_typeof(p_reading -> 'observed') = 'number' and p_reading ->> 'observed' ~ '^[0-9]{10}$', false) then
    return '{"ok": false, "code": "meter_refused"}';
  end if;
  v_at := to_timestamp((p_reading ->> 'observed')::bigint);
  -- The reading is in whole seconds, rounded down.
  select * into m from html_admission.meter_mark k where k.server_started_at = pg_postmaster_start_time()
    and k.at < v_at + interval '1 second' order by k.at desc limit 1;
  if not found or v_at not between clock_timestamp() - interval '3 minutes' and clock_timestamp()
     or v_at <= s.last_measured_at then
    return '{"ok": false, "code": "meter_refused"}';
  end if;
  update html_admission.storage
  set free_bytes = (p_reading ->> 'free')::bigint, measured_at = v_at, expires_at = v_at + interval '20 minutes',
      database_bytes = m.database_bytes, wal_position = m.wal_position, server_started_at = m.server_started_at,
      last_measured_at = v_at
  where only_row;
  select greatest(s.files - count(*), 0) into v_files from html_admission.candidate;
  -- 56 MiB here and the 8 MiB that headroom_fault always adds.
  if html_admission.headroom_fault(58720256 + html_admission.promised()
       + html_admission.disk_cost(v_files, greatest(s.total_bytes - html_admission.retained(), 0))) is not null then
    update html_admission.storage
    set free_bytes = null, measured_at = null, expires_at = null, database_bytes = null, wal_position = null,
        server_started_at = null
    where only_row;
    return '{"ok": false, "code": "storage"}';
  end if;
  return '{"ok": true}';
end $$;

-- Runs the old path and keeps its writes only when it answers one of p_keep. Otherwise only the answer survives.
create function html_admission.attempt(
  c html_admission.candidate, p_stored boolean, p_keep text[], p_parts jsonb default '[]'::jsonb
) returns jsonb
language plpgsql set search_path = pg_catalog as $$
declare
  answer jsonb;
begin
  answer := html_admission.file_arrival(c.school_id, c.school_name, c.ipeds_id, c.cds_year, c.source_url, c.sha256,
    'html', 'archiver', c.producer_version, p_stored, c.source_provenance, c.source_format,
    c.source_http_last_modified, c.notes, p_parts);
  if answer ->> 'action' = any(p_keep) then
    return answer;
  end if;
  raise exception using errcode = 'HA001';
exception
  when sqlstate 'HA001' then
    return answer;
  when raise_exception then
    -- Stored bytes without a reservation. The old path would have filed them had there been one.
    if sqlerrm = 'record_source_arrival: missing preflight' then
      return '{"action": "missing", "reason": "reservation_missing"}';
    end if;
    raise;
end $$;

-- A package counts as one only if it has the shape the archiver builds: several different originals, one per
-- section, each stored under its own digest. Anything less could be a single file with a parts list attached.
create function html_admission.genuine_package(
  p_school_id text, p_cds_year text, p_sha256 text, p_notes jsonb, p_parts jsonb
) returns boolean
language sql immutable set search_path = pg_catalog as $$
  select coalesce((
    select p_notes #>> '{source_package,kind}' = 'section_package'
       and p_notes #>> '{source_package,bundle_sha256}' = p_sha256
       and p_notes #> '{source_package,section_count}' = to_jsonb(count(*))
       and jsonb_array_length(jsonb_path_query_array(p_notes, '$.source_package.parts[*]')) = count(*)
       and count(distinct x.part ->> 'sha256') >= 2
       and count(distinct nullif(n.note ->> 'section', '')) >= 2
       and bool_and(coalesce(x.part ->> 'sha256' <> p_sha256
         and x.part ->> 'sha256' = n.note ->> 'sha256'
         and x.part ->> 'storage_path' = p_school_id || '/' || p_cds_year || '/' || (x.part ->> 'sha256') || '.html'
         and x.part ->> 'storage_path' = n.note ->> 'storage_path', false))
    from jsonb_array_elements(p_parts) with ordinality x(part, i)
    left join jsonb_path_query(p_notes, '$.source_package.parts[*]') with ordinality n(note, i) using (i)), false)
$$;

-- The locks the old path takes, in its order. Held first, they keep a new hold or rival from landing between a
-- check and the filing it allows.
create function html_admission.lock_filing(p_sha256 text, p_school_id text) returns void
language plpgsql set search_path = pg_catalog as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('source_digest:' || p_sha256, 0));
  perform pg_advisory_xact_lock(hashtextextended('source_arrival:' || p_school_id, 0));
end $$;

-- Moves a candidate back and drops the upload reservation it made, so the school year is free again. The request and
-- the decision end with it: a late answer to either cannot be used, and going on needs a new bind.
create function html_admission.withdraw(c html_admission.candidate, p_state text, p_outcome text) returns void
language plpgsql set search_path = pg_catalog as $$
begin
  delete from public.source_arrival_holds where id = c.reservation_id and reason = 'pending_upload';
  update html_admission.candidate
  set state = p_state, outcome = p_outcome, reservation_id = null,
      request_key = null, request_expires_at = null, decided_at = null,
      -- Held files come round again by themselves, spread over the day.
      due_at = clock_timestamp() + case when p_state = 'held'
        then interval '20 hours' + (hashtextextended(id::text, 0) & 2147483647) % 28800 * interval '1 second'
        else interval '0' end
  where id = c.id;
  -- A file already held can change its reason without end, so that is logged only while there is room.
  if (c.state, c.outcome) is distinct from (p_state, p_outcome)
     and ((c.state, p_state) <> ('held', 'held') or html_admission.log_room(c.id)) then
    insert into html_admission.log (candidate_id, action, detail)
    values (c.id, p_state, jsonb_build_object('from', c.state, 'outcome', p_outcome));
  end if;
end $$;

-- A file keeps the school name and id it was first delivered with. A delivery that names another is never merged in:
-- the file is held, and stays unusable for the API, because nothing here can say which was right. An id can be
-- supplied late only while the upload is unfinished. No id at all is not a different one.
create function html_admission.check_identity(
  c html_admission.candidate, p_school_name text, p_ipeds_id text
) returns void
language plpgsql set search_path = pg_catalog as $$
begin
  if c.state in ('filed', 'rejected') or c.identity_conflict then
    return;
  elsif p_school_name <> c.school_name or p_ipeds_id <> c.ipeds_id
        or (p_ipeds_id is not null and c.ipeds_id is null and c.state <> 'receiving') then
    update html_admission.candidate set identity_conflict = true where id = c.id;
    insert into html_admission.log (candidate_id, action, detail)
    values (c.id, 'identity_conflict', jsonb_build_object('school_name', left(p_school_name, 200), 'ipeds_id', left(p_ipeds_id, 32)));
    if c.state <> 'receiving' then
      perform html_admission.withdraw(c, 'held', 'identity_conflict');
    end if;
  elsif p_ipeds_id is not null and c.ipeds_id is null then
    update html_admission.candidate set ipeds_id = p_ipeds_id where id = c.id;
  end if;
end $$;

create function public.record_source_arrival(
  p_school_id text,
  p_school_name text,
  p_ipeds_id text,
  p_cds_year text,
  p_source_url text,
  p_sha256 text,
  p_ext text,
  p_producer text,
  p_producer_version text,
  p_stored boolean,
  p_source_provenance text default 'school_direct',
  p_source_format text default null,
  p_http_last_modified timestamptz default null,
  p_notes jsonb default '{}'::jsonb,
  p_parts jsonb default '[]'::jsonb,
  p_html_chunks integer default null  -- the size of a single HTML file, in the 256 KiB chunks append will send
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  c html_admission.candidate;
  v_state text;
  v_new boolean;
  v_exposed boolean;
  v_id uuid;
  v_fault text;
  answer jsonb;
begin
  if p_ext = 'html' and p_producer = 'archiver' then
    -- The share lock makes a switch change wait for this arrival, so none is filed after activation returns.
    select state into strict v_state from html_admission.control for share;
  end if;
  if v_state is null or v_state = 'off'
     or html_admission.genuine_package(p_school_id, p_cds_year, p_sha256, p_notes,
          case when jsonb_typeof(p_parts) = 'array' then p_parts else '[]'::jsonb end) then
    return html_admission.file_arrival(p_school_id, p_school_name, p_ipeds_id, p_cds_year, p_source_url, p_sha256,
      p_ext, p_producer, p_producer_version, p_stored, p_source_provenance, p_source_format, p_http_last_modified,
      p_notes, p_parts);
  end if;

  c.school_id := p_school_id;
  c.school_name := p_school_name;
  c.ipeds_id := p_ipeds_id;
  c.cds_year := p_cds_year;
  c.source_url := p_source_url;
  c.sha256 := p_sha256;
  c.producer_version := p_producer_version;
  c.source_provenance := p_source_provenance;
  c.source_format := p_source_format;
  c.source_http_last_modified := p_http_last_modified;
  c.notes := p_notes;
  if p_parts = '[]'::jsonb then
    perform html_admission.lock_filing(p_sha256, p_school_id);
  end if;
  -- Ask first with nothing in the notes but the part digests, all that the answer depends on. Even a row that is
  -- rolled back fills the disk, so the full notes go in only where the old path keeps them.
  if jsonb_typeof(p_notes) = 'object' then
    select jsonb_build_object('source_package', jsonb_build_object('parts',
      coalesce(jsonb_agg(jsonb_build_object('sha256', h.v) order by h.i), '[]'))) into c.notes
    from jsonb_path_query(p_notes, '$.source_package.parts[*].sha256') with ordinality h(v, i);
  end if;
  -- Bound the entire probe, including malformed package digests and non-object notes.
  -- Do not filter any identities out of the existing conflict and takedown checks.
  if octet_length(concat(p_school_id, p_school_name, p_ipeds_id, p_cds_year, p_source_url, p_sha256,
                         p_producer_version, p_source_provenance, p_source_format, c.notes, p_parts)) > 65536 then
    raise exception 'html_admission: the details of this file are too large to keep' using errcode = '54000';
  end if;
  -- Avoid even a rolled-back reservation for a new single when storage is closed.
  -- Possible incumbents, restrictions and replays still reach the original
  -- rules. Recheck under the storage lock before allocating any slot.
  if p_parts = '[]'::jsonb and (p_html_chunks is null or p_html_chunks between 1 and 200) then
    v_fault := html_admission.storage_fault(p_html_chunks);
    if v_fault is not null
       and not exists (select from html_admission.candidate where sha256 = p_sha256)
       and not exists (select from public.cds_documents where source_sha256 = p_sha256 or
           (school_id = p_school_id and (cds_year = p_cds_year or detected_year = p_cds_year)))
       and not exists (select from public.cds_artifacts where sha256 = p_sha256 and kind in ('source','source_part'))
       and not exists (select from public.cds_publish_events where source_sha256 = p_sha256)
       and not exists (select from public.source_arrival_holds where incoming_sha256 = p_sha256
           or incoming_parts ? p_sha256 or (school_id = p_school_id and cds_year = p_cds_year)) then
      raise exception 'html_admission: no private storage for a new HTML file, retry later (%)', v_fault
        using errcode = '53400';
    end if;
  end if;
  answer := html_admission.attempt(c, false, '{}', p_parts);
  c.notes := p_notes;
  if answer ->> 'action' in ('held', 'unchanged') then
    answer := html_admission.attempt(c, p_stored, array['held', 'unchanged'], p_parts);
    if answer ->> 'action' in ('held', 'unchanged') then
      return answer;
    end if;
  end if;

  -- It would have been filed. No reservation is left, so a waiting HTML file never blocks another format.
  answer := jsonb_build_object('action', 'held', 'hold_id', null, 'document_id', null, 'cds_year', p_cds_year,
    'source_sha256', null, 'storage_path', null, 'source_url', null);
  if p_parts is distinct from '[]'::jsonb then
    return answer || '{"reason": "html_package_invalid", "new": true}';
  end if;
  -- An upload reserved before activation becomes this candidate. Its object may already be public, so say so, and
  -- free the school year. A reservation the gate made belongs to an approved file and stays.
  delete from public.source_arrival_holds h
  where h.reason = 'pending_upload' and h.ext = 'html' and h.incoming_parts = '[]'
    and (h.school_id, h.cds_year, h.incoming_sha256, h.source_url, h.source_provenance)
      = (p_school_id, p_cds_year, p_sha256, p_source_url, p_source_provenance)
    and not exists (select from html_admission.candidate o where o.reservation_id = h.id);
  v_exposed := found or p_stored;
  -- lock_filing above lets only one arrival of these bytes past this point at a time.
  select x.* into c from html_admission.candidate x
  where (x.sha256, x.school_id, x.cds_year, x.source_provenance, md5(x.source_url))
      = (p_sha256, p_school_id, p_cds_year, p_source_provenance, md5(p_source_url));
  v_new := not found;
  if v_new then
    if octet_length(concat(p_school_id, p_school_name, p_ipeds_id, p_cds_year, p_source_url, p_producer_version,
         p_source_provenance, p_source_format, p_notes)) > 4096 then
      raise exception 'html_admission: the details of this file are too large to keep' using errcode = '54000';
    elsif p_html_chunks not between 1 and 200 then
      raise exception 'html_admission: invalid size' using errcode = '22023';
    end if;
    -- The whole file is reserved here, so one that cannot fit never takes a place. Without a size it is refused: a
    -- caller that does not send one does not send the file either.
    perform html_admission.storage_lock();
    v_fault := html_admission.storage_fault(p_html_chunks);
    if v_fault is not null then
      raise exception 'html_admission: no private storage for a new HTML file, retry later (%)', v_fault
        using errcode = '53400';
    end if;
    insert into html_admission.candidate (school_id, school_name, ipeds_id, cds_year, source_url, sha256,
      producer_version, source_provenance, source_format, source_http_last_modified, notes, chunk_total,
      exposed_at)
    values (p_school_id, p_school_name, p_ipeds_id, p_cds_year, p_source_url, p_sha256, p_producer_version,
      p_source_provenance, p_source_format, p_http_last_modified, p_notes, p_html_chunks,
      case when v_exposed then now() end)
    returning * into c;
  else
    -- A repeat writes nothing unless it tells something new: a possible public object, a return to this version after
    -- another at the same address, or half a day gone by.
    update html_admission.candidate x
    set last_seen_at = clock_timestamp(), exposed_at = coalesce(x.exposed_at, case when v_exposed then now() end)
    where x.id = c.id and ((v_exposed and x.exposed_at is null) or x.last_seen_at < now() - interval '12 hours'
      or exists (select from html_admission.candidate o
        where (o.school_id, o.cds_year, o.source_url, o.source_provenance)
            = (x.school_id, x.cds_year, x.source_url, x.source_provenance)
          and (o.last_seen_at, o.id) > (x.last_seen_at, x.id)));
    -- Read it again under its lock. RETURNING would empty c when there was nothing to write.
    v_id := c.id;
    select x.* into strict c from html_admission.candidate x where x.id = v_id for update;
  end if;
  perform html_admission.check_identity(c, p_school_name, p_ipeds_id);
  return answer || jsonb_build_object('reason', 'html_pending', 'new', v_new, 'html_upload_id', c.id);
end;
$$;

-- The retained bytes are complete and are the file that arrived.
create function html_admission.intact(c html_admission.candidate) returns boolean
language sql stable set search_path = pg_catalog as $$
  select coalesce((
    select count(*) = c.chunk_total and max(k.chunk_index) = c.chunk_total - 1
       and encode(sha256(string_agg(k.content, ''::bytea order by k.chunk_index)), 'hex') = c.sha256
    from html_admission.chunk k where k.candidate_id = c.id), false)
$$;

-- One chunk a call, in any order. The reply says only whether the whole original is retained. Their
-- room was reserved on arrival, so only the lease is checked here. A chunk once kept is never replaced or deleted: sending it again writes
-- nothing, and sending another in its place is an error.
create function public.html_admission_append(
  p_id uuid, p_index integer, p_total integer, p_hex text, p_ipeds_id text
) returns jsonb
language plpgsql security definer set search_path = pg_catalog set lock_timeout = '10s' as $$
declare
  c html_admission.candidate;
  v_data bytea;
  v_same boolean;
  v_fault text;
begin
  if p_id is null or p_index is null or p_total is null or p_hex is null
     or p_total not between 1 and 200 or p_index not between 0 and p_total - 1
     or length(p_hex) not between 2 and 524288 or (p_index < p_total - 1 and length(p_hex) <> 524288)
     or p_hex !~ '^([0-9a-f]{2})+$' or p_ipeds_id !~ '^[0-9A-Za-z-]{1,32}$' then
    raise exception using errcode = '22023';
  end if;
  v_data := decode(p_hex, 'hex');

  -- One writer at a time, so the limits hold.
  perform html_admission.storage_lock();
  select * into strict c from html_admission.candidate where id = p_id for update;
  select k.content = v_data into v_same from html_admission.chunk k where k.candidate_id = c.id and k.chunk_index = p_index;

  if p_total <> c.chunk_total or not v_same or (c.state <> 'receiving' and v_same is null) then
    raise exception using errcode = '22023';
  elsif v_same then
    perform html_admission.check_identity(c, c.school_name, p_ipeds_id);
    return jsonb_build_object('complete', c.state <> 'receiving');
  end if;

  v_fault := html_admission.headroom_fault(html_admission.promised());
  if v_fault is not null then
    raise exception using errcode = '53400';
  end if;
  perform html_admission.check_identity(c, c.school_name, p_ipeds_id);
  insert into html_admission.chunk values (c.id, p_index, v_data);
  select * into strict c from html_admission.candidate where id = c.id;
  if (select count(*) from html_admission.chunk where candidate_id = c.id) < p_total then
    return '{"complete": false}';
  end if;

  if not html_admission.intact(c) then
    -- Some chunk is wrong and nothing says which. Keep them all; it stays unfinished and is reported as stalled.
    update html_admission.candidate set outcome = 'digest_mismatch' where id = c.id;
    return '{"complete": false}';
  end if;
  update html_admission.candidate
  set state = case when identity_conflict then 'held' else 'ready' end,
      outcome = case when identity_conflict then 'identity_conflict' end, due_at = clock_timestamp(),
      byte_count = (select sum(octet_length(content)) from html_admission.chunk where candidate_id = c.id)
  where id = c.id;
  return '{"complete": true}';
exception when others then
  -- An error can quote its input. Keep the code, drop the text.
  if v_fault is not null then
    raise exception 'html_admission_append: no private storage, retry later (%)', v_fault using errcode = '53400';
  end if;
  raise exception 'html_admission_append failed' using errcode = sqlstate;
end $$;

create function html_admission.utc(p_at timestamptz) returns text
language sql stable set search_path = pg_catalog as $$
  select to_char(p_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
$$;

create function html_admission.storage_path(c html_admission.candidate) returns text
language sql immutable set search_path = pg_catalog as $$
  select c.school_id || '/' || c.cds_year || '/' || c.sha256 || '.html'
$$;

-- Where a public object may exist for a file that was not filed. Null once any document uses that path.
create function html_admission.cleanup_path(c html_admission.candidate) returns text
language sql stable set search_path = pg_catalog as $$
  select html_admission.storage_path(c)
  where c.exposed_at is not null and c.state <> 'filed'
    and not exists (select from public.cds_artifacts a
      where a.sha256 = c.sha256 and a.storage_path = html_admission.storage_path(c))
$$;

-- Another waiting file makes this one uncertain: other bytes for its school year, or its bytes for another one.
-- A newer version from the same address replaces the older. Otherwise neither is published while both stand, but the
-- earlier may be judged first, and then the later, so that a rejection can settle it without a person.
-- The same bytes for the same school year from two addresses are one filing; the old path lets the first one through.
create function html_admission.competing(c html_admission.candidate, p_action text) returns boolean
language sql stable set search_path = pg_catalog as $$
  select exists (
      select from html_admission.candidate o
      where o.id <> c.id and o.state not in ('filed', 'rejected')
        -- An upload that never finishes cannot be judged, so it does not count for ever.
        and (o.state <> 'receiving' or o.last_seen_at > clock_timestamp() - interval '1 day')
        and (o.sha256 = c.sha256) <> ((o.school_id, o.cds_year) = (c.school_id, c.cds_year))
        and case
          when (o.school_id, o.cds_year, o.source_url, o.source_provenance)
             = (c.school_id, c.cds_year, c.source_url, c.source_provenance)
            then (o.last_seen_at, o.id) > (c.last_seen_at, c.id)
          when p_action = 'bind' then o.state <> 'held' and (o.first_seen_at, o.id) < (c.first_seen_at, c.id)
          else true end)
    -- Another format may meet our reservation. Time alone cannot resolve the conflict.
    or exists (
      select from public.source_arrival_holds h
      where h.reason = 'competing_arrival'
        and (h.incoming_sha256 = c.sha256 or h.incoming_parts ? c.sha256)
            <> ((h.school_id, h.cds_year) = (c.school_id, c.cds_year)))
$$;

-- Why this file may not be read, sent or published now, or null. Leaves nothing behind.
create function html_admission.blocked(c html_admission.candidate, p_action text) returns text
language plpgsql set search_path = pg_catalog as $$
declare
  answer jsonb;
begin
  if c.identity_conflict then
    return 'identity_conflict';
  end if;
  -- The old path lets a reserved upload finish after a later hold on the same bytes. This one does not.
  if exists (select from public.source_arrival_holds h
             where (h.incoming_sha256 = c.sha256 or h.incoming_parts ? c.sha256)
               and (h.document_id is not null or h.reason in ('review_required', 'known_digest'))) then
    return 'restricted';
  elsif p_action <> 'bytes' and html_admission.competing(c, p_action) then
    return 'competing_candidate';
  end if;
  c.notes := '{}';  -- not part of the answer, and not worth writing to find it
  answer := html_admission.attempt(c, false, '{}');
  return case when answer ->> 'action' <> 'fresh' then coalesce(answer ->> 'reason', answer ->> 'action') end;
end $$;

create function html_admission.refusal(p_id uuid, p_code text) returns jsonb
language sql stable set search_path = pg_catalog as $$
  select jsonb_build_object('ok', false, 'code', p_code, 'state', c.state, 'outcome', c.outcome,
    'cleanup_path', html_admission.cleanup_path(c))
  from (select) one left join html_admission.candidate c on c.id = p_id
$$;

-- The owner's switch, and the only one. A change waits for filings in progress; none can start behind it.
create function html_admission.set_state(p_state text) returns timestamptz
language plpgsql set search_path = pg_catalog as $$
declare
  s html_admission.control;
  c html_admission.candidate;
begin
  select * into strict s from html_admission.control for update;
  if p_state is null or p_state not in ('active', 'paused') or (p_state = 'paused' and s.state = 'off') then
    raise exception 'set_state: only active, then paused or active';
  elsif p_state = 'active' and s.state <> 'active' and not html_admission.log_room(null) then
    raise exception 'set_state: the log is full';  -- a pause is never refused for this
  end if;
  if p_state <> s.state then
    update html_admission.control
    set state = p_state, state_changed_at = clock_timestamp(), activated_at = coalesce(activated_at, clock_timestamp())
    where only_row returning * into s;
    insert into html_admission.log (action, detail) values ('switch', jsonb_build_object('state', p_state));
    -- A pause ends every approval and every open request, so nothing prepared before it can be used after it.
    if p_state = 'paused' then
      for c in select * from html_admission.candidate where state in ('approved', 'authorized') order by id for update loop
        perform html_admission.withdraw(c, 'ready', 'paused');
      end loop;
      update html_admission.candidate set request_key = null, request_expires_at = null
      where state in ('ready', 'held') and request_key is not null;
    end if;
  end if;
  return s.activated_at;
end $$;

-- The steps of a decision, for the owner and the bridge below only. An expected refusal is an answer with ok false;
-- a malformed call is an error.
create function html_admission.html_admission_work(p_action text, p_id uuid default null, p_payload jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security definer set search_path = pg_catalog set lock_timeout = '10s' as $$
declare
  soon constant interval := interval '5 minutes';  -- moves an item behind the others while it is worked on
  s html_admission.control;
  c html_admission.candidate;
  v_allowed text[] := case p_action
    when 'status' then '{}'
    when 'list' then '{limit,state,after}'
    when 'bytes' then '{index}'
    when 'bind' then '{request_key,expires_at}'
    when 'decide' then '{request_key,disposition,reason,evidence_sha256,rights_clear,notice_clear,hold_clear}'
    when 'authorize' then '{request_key}'
    when 'commit' then '{request_key,stored_sha256}' end;
  v_key text;
  v_disposition text;
  v_reason text;
  v_limit integer;
  v_expires timestamptz;
  v_reservation bigint;
  answer jsonb;
begin
  -- An older snapshot could miss a new restriction.
  if current_setting('transaction_isolation') <> 'read committed' or v_allowed is null
     or jsonb_typeof(p_payload) is distinct from 'object' or p_payload - v_allowed <> '{}'
     or (p_action in ('status', 'list')) <> (p_id is null) then
    raise exception using errcode = '22023';
  end if;
  v_key := p_payload ->> 'request_key';
  v_disposition := p_payload ->> 'disposition';
  v_reason := p_payload ->> 'reason';
  if exists (select from jsonb_each(p_payload) e where e.key in ('request_key', 'evidence_sha256', 'stored_sha256')
             and (jsonb_typeof(e.value) <> 'string' or e.value #>> '{}' !~ '^[0-9a-f]{64}$'))
     or (p_action in ('bind', 'authorize', 'commit') and v_key is null)
     or (p_action = 'commit' and not p_payload ? 'stored_sha256')
     or (p_action = 'bind' and not coalesce(jsonb_typeof(p_payload -> 'expires_at') = 'number'
                                            and p_payload ->> 'expires_at' ~ '^[0-9]{1,11}$', false))
     or (p_action = 'bytes' and not coalesce(jsonb_typeof(p_payload -> 'index') = 'number'
                                             and p_payload ->> 'index' ~ '^[0-9]{1,3}$', false))
     or (p_action = 'decide' and not coalesce(v_disposition in ('approve', 'hold', 'reject')
           and v_reason ~ '^[a-z][a-z0-9_]{0,63}$', false))
     or (v_disposition = 'approve' and not (p_payload @>
           '{"rights_clear": true, "notice_clear": true, "hold_clear": true}'
           and p_payload ?& '{request_key,evidence_sha256}')) then
    raise exception using errcode = '22023';
  end if;

  if p_action = 'status' then
    select * into strict s from html_admission.control;
    return (select jsonb_build_object('ok', true, 'state', s.state, 'activated_at', html_admission.utc(s.activated_at),
        'state_changed_at', html_admission.utc(s.state_changed_at), 'now', html_admission.utc(clock_timestamp()),
        'counts', jsonb_build_object(
          'receiving', count(*) filter (where x.state = 'receiving'), 'ready', count(*) filter (where x.state = 'ready'),
          'approved', count(*) filter (where x.state = 'approved'),
          'authorized', count(*) filter (where x.state = 'authorized'), 'held', count(*) filter (where x.state = 'held'),
          'rejected', count(*) filter (where x.state = 'rejected'), 'filed', count(*) filter (where x.state = 'filed')),
        'due_count', count(*) filter (where x.state in ('ready', 'approved', 'authorized', 'held')
                                        and x.due_at <= clock_timestamp()),
        'oldest_due_at', html_admission.utc(min(x.due_at)
          filter (where x.state in ('ready', 'approved', 'authorized', 'held') and x.due_at <= clock_timestamp())),
        -- However old: an upload that never finished still holds its space and needs someone to look.
        'oldest_receiving_at', html_admission.utc(min(x.first_seen_at) filter (where x.state = 'receiving')),
        'oldest_ready_at', html_admission.utc(min(x.first_seen_at) filter (where x.state = 'ready')),
        'last_filed_at', html_admission.utc(max(x.filed_at)),
        'retained_bytes', html_admission.retained(),
        'capacity_bytes', coalesce((select t.total_bytes from html_admission.storage t), 0),
        -- The lease is good and disk is left. What unfinished uploads are promised does not count here, so none of them
        -- can stop a complete file. Whether a new file would also fit is the second answer.
        'storage_ok', html_admission.headroom_fault() is null,
        'storage', (select jsonb_build_object('files', t.files, 'file_bytes', t.file_bytes,
            'expires_at', html_admission.utc(t.expires_at), 'fault', html_admission.headroom_fault(),
            'new_file_fault', html_admission.storage_fault(
              greatest(1, least(t.file_bytes, t.total_bytes - html_admission.retained())::integer / 262144)))
          from (select) one left join html_admission.storage t on true),
        'stalled_count', count(*) filter (where x.state = 'receiving'
                                            and x.first_seen_at < clock_timestamp() - interval '2 hours'),
        'cleanup_count', count(html_admission.cleanup_path(x)))
      from html_admission.candidate x);
  end if;

  -- Always the switch, the old path's locks, then the candidate. Every other writer keeps this order.
  select * into strict s from html_admission.control for share;
  if p_id is not null then
    perform html_admission.lock_filing(x.sha256, x.school_id) from html_admission.candidate x where x.id = p_id;
    select * into c from html_admission.candidate where id = p_id for update;
    if not found then
      return html_admission.refusal(p_id, 'not_found');
    end if;
    -- The answer to a repeated commit is a fact, whatever the switch says now.
    if p_action = 'commit' and c.state = 'filed' and v_key = c.request_key
       and p_payload ->> 'stored_sha256' = c.sha256 then
      return jsonb_build_object('ok', true, 'state', 'filed', 'document_id', c.document_id,
        'storage_path', html_admission.storage_path(c));
    end if;
  end if;
  if s.state <> 'active' and not coalesce(s.state = 'paused'
       and (p_action = 'list' or v_disposition in ('hold', 'reject')), false) then
    return html_admission.refusal(p_id, s.state);
  end if;

  -- Nothing moves towards publication on a lapsed lease or a filling disk. The file keeps its state, so the same step
  -- works once the lease is renewed. Holds, rejections, lists and the pause need no storage.
  if p_action <> 'list' and v_disposition is distinct from 'hold' and v_disposition is distinct from 'reject'
     and html_admission.headroom_fault() is not null then
    return html_admission.refusal(p_id, 'storage');
  end if;

  if p_action = 'list' then
    if (p_payload ? 'limit' and not (jsonb_typeof(p_payload -> 'limit') = 'number'
          and p_payload ->> 'limit' ~ '^[0-9]{1,3}$'))
       or (p_payload ? 'after' and not (p_payload ? 'state' and jsonb_typeof(p_payload -> 'after') = 'string'))
       or (p_payload ? 'state' and not coalesce(p_payload ->> 'state' in
            ('receiving', 'ready', 'approved', 'authorized', 'filed', 'held', 'rejected'), false)) then
      raise exception using errcode = '22023';
    end if;
    v_limit := coalesce((p_payload ->> 'limit')::integer, 20);
    if v_limit not between 1 and 100 then
      raise exception using errcode = '22023';
    end if;
    return (select jsonb_build_object('ok', true, 'items', coalesce(jsonb_agg(jsonb_build_object(
        'id', x.id, 'state', x.state, 'school_id', x.school_id, 'school_name', x.school_name, 'ipeds_id', x.ipeds_id,
        'cds_year', x.cds_year, 'source_url', x.source_url, 'source_provenance', x.source_provenance,
        'source_format', x.source_format,
        'source_http_last_modified', html_admission.utc(x.source_http_last_modified),
        'sha256', x.sha256, 'byte_count', x.byte_count, 'chunk_count', x.chunk_total,
        'first_seen_at', html_admission.utc(x.first_seen_at), 'last_seen_at', html_admission.utc(x.last_seen_at),
        'due_at', html_admission.utc(x.due_at), 'request_key', x.request_key,
        'expires_at', extract(epoch from x.request_expires_at)::bigint,
        'decided_at', html_admission.utc(x.decided_at), 'outcome', x.outcome,
        'conflicts', x.competing::integer, 'document_id', x.document_id, 'cleanup_path', x.cleanup)
        order by x.n), '[]'::jsonb))
      from (select i.*, row_number() over () as n from (
          select q.*, html_admission.cleanup_path(q) as cleanup, html_admission.competing(q,
            case when q.state in ('approved', 'authorized') then 'authorize' else 'bind' end) as competing
          from html_admission.candidate q
          where case when p_payload ? 'state'
            then q.state = p_payload ->> 'state' and (not p_payload ? 'after' or q.id > (p_payload ->> 'after')::uuid)
            else q.state in ('ready', 'approved', 'authorized', 'held') and q.due_at <= clock_timestamp() end
          order by case when not p_payload ? 'state' then q.due_at end, q.id limit v_limit) i) x);
  end if;

  if c.state not in ('ready', 'held', 'approved', 'authorized')
     or (p_action = 'bind' and c.state not in ('ready', 'held'))
     or (v_disposition = 'approve' and c.state = 'authorized')
     or (p_action = 'authorize' and c.state not in ('approved', 'authorized'))
     or (p_action = 'commit' and c.state <> 'authorized') then
    return html_admission.refusal(c.id, 'wrong_state');
  end if;
  if p_action <> 'bind' and v_key is distinct from c.request_key
     and (v_key is not null or v_disposition = 'approve') then
    return html_admission.refusal(c.id, 'request_conflict');
  end if;

  if (p_action in ('bind', 'authorize') or v_disposition = 'approve') and not html_admission.log_room(c.id) then
    return html_admission.refusal(c.id, 'log_full');
  end if;
  -- Repeating a hold or an approval is not logged again.
  if p_action = 'decide' and (c.state, c.outcome) is distinct from
       (case v_disposition when 'hold' then 'held' when 'approve' then 'approved' end, v_reason)
     and (c.state <> 'held' or v_disposition <> 'hold' or html_admission.log_room(c.id)) then
    insert into html_admission.log (candidate_id, action, detail) values (c.id, 'decide', p_payload);
  end if;
  if v_disposition in ('hold', 'reject') then
    perform html_admission.withdraw(c, case v_disposition when 'hold' then 'held' else 'rejected' end, v_reason);
    select * into c from html_admission.candidate where id = c.id;
    return jsonb_build_object('ok', true, 'state', c.state, 'cleanup_path', html_admission.cleanup_path(c));
  elsif v_disposition = 'approve' and c.request_expires_at <= clock_timestamp() then
    return html_admission.refusal(c.id, 'request_expired');
  end if;

  if p_action in ('authorize', 'commit') then
    -- An approval lasts as long as the request it rests on, one hour at most.
    if c.request_expires_at <= clock_timestamp() then
      perform html_admission.withdraw(c, 'ready', 'request_expired');
      return html_admission.refusal(c.id, 'request_expired');
    elsif p_payload ->> 'stored_sha256' <> c.sha256 then
      return html_admission.refusal(c.id, 'object_mismatch');
    elsif not html_admission.intact(c) then
      perform html_admission.withdraw(c, 'held', 'corrupt');
      return html_admission.refusal(c.id, 'corrupt');
    end if;
  end if;

  v_reason := html_admission.blocked(c, case p_action when 'decide' then 'bind' else p_action end);
  if v_reason is null and p_action in ('authorize', 'commit') then
    answer := html_admission.attempt(c, p_action = 'commit',
      array[case p_action when 'commit' then 'inserted' else 'fresh' end]);
    if answer ->> 'action' not in ('inserted', 'fresh') then
      v_reason := coalesce(answer ->> 'reason', answer ->> 'action');
    end if;
  end if;
  if v_reason is not null then
    perform html_admission.withdraw(c, 'held', v_reason);
    return html_admission.refusal(c.id,
      case when v_reason = 'identity_conflict' then 'restricted'
           when v_reason in ('restricted', 'competing_candidate', 'reservation_missing') then v_reason
           else 'not_fileable' end);
  end if;

  if p_action = 'bytes' then
    if (p_payload ->> 'index')::integer >= c.chunk_total then
      raise exception using errcode = '22023';
    end if;
    if p_payload ->> 'index' = '0' then
      update html_admission.candidate set due_at = greatest(due_at, clock_timestamp() + soon) where id = c.id;
    end if;
    return (select jsonb_build_object('ok', true, 'index', k.chunk_index, 'total', c.chunk_total,
        'hex', encode(k.content, 'hex'))
      from html_admission.chunk k where k.candidate_id = c.id and k.chunk_index = (p_payload ->> 'index')::integer);

  elsif p_action = 'decide' then
    -- Repeating an approval changes nothing.
    update html_admission.candidate
    set state = 'approved', outcome = p_payload ->> 'reason', decided_at = clock_timestamp(), due_at = clock_timestamp()
    where id = c.id and state <> 'approved';
    return jsonb_build_object('ok', true, 'state', 'approved', 'cleanup_path', html_admission.cleanup_path(c));

  elsif p_action = 'bind' then
    v_expires := to_timestamp((p_payload ->> 'expires_at')::bigint);
    if (v_key, v_expires) is distinct from (c.request_key, c.request_expires_at)
       and c.request_expires_at > clock_timestamp() then
      return html_admission.refusal(c.id, 'request_conflict');
    elsif v_expires <= clock_timestamp() or v_expires > clock_timestamp() + interval '1 hour' then
      return html_admission.refusal(c.id, 'request_expired');
    end if;
    insert into html_admission.log (candidate_id, action, detail) values (c.id, 'bind', p_payload)
    on conflict ((detail ->> 'request_key')) where action = 'bind' do nothing;
    if not exists (select from html_admission.log l
                   where l.action = 'bind' and l.detail ->> 'request_key' = v_key and l.candidate_id = c.id) then
      return html_admission.refusal(c.id, 'request_conflict');
    end if;
    update html_admission.candidate
    set request_key = v_key, request_expires_at = v_expires, due_at = greatest(due_at, clock_timestamp() + soon)
    where id = c.id;
    return jsonb_build_object('ok', true, 'state', c.state, 'request_key', v_key,
      'expires_at', p_payload -> 'expires_at');

  elsif p_action = 'authorize' then
    select h.id into strict v_reservation from public.source_arrival_holds h
    where h.reason = 'pending_upload'
      and (h.school_id, h.cds_year, h.incoming_sha256) = (c.school_id, c.cds_year, c.sha256);
    update html_admission.candidate
    set state = 'authorized', reservation_id = v_reservation,
        exposed_at = coalesce(exposed_at, clock_timestamp()), due_at = clock_timestamp() + soon
    where id = c.id;
    if c.state <> 'authorized' then
      insert into html_admission.log (candidate_id, action) values (c.id, 'authorize');
    end if;
    return jsonb_build_object('ok', true, 'state', 'authorized', 'storage_path', answer ->> 'storage_path',
      'sha256', c.sha256, 'byte_count', c.byte_count);
  end if;

  -- Commit. The source is archived but never queued: only this path files a document without extraction.
  update public.cds_documents set extraction_status = 'discovered'
  where id = (answer ->> 'document_id')::uuid and extraction_status = 'extraction_pending';
  if not found then
    raise exception using errcode = 'HA002';
  end if;
  update html_admission.candidate
  set state = 'filed', document_id = (answer ->> 'document_id')::uuid, filed_at = clock_timestamp(), reservation_id = null
  where id = c.id;
  insert into html_admission.log (candidate_id, action, detail)
  values (c.id, 'filed', jsonb_build_object('document_id', answer ->> 'document_id'));
  return jsonb_build_object('ok', true, 'state', 'filed', 'document_id', answer ->> 'document_id',
    'storage_path', answer ->> 'storage_path');
exception when others then
  raise exception 'html_admission_work failed' using errcode = sqlstate;
end $$;

-- What a signed publish is about, if that is still the filing it names.
create function html_admission.target(p_id uuid, p_request_key text, p_sha256 text) returns jsonb
language plpgsql set search_path = pg_catalog as $$
declare
  v_state text;
  c html_admission.candidate;
begin
  select state into strict v_state from html_admission.control for share;
  select * into c from html_admission.candidate where id = p_id;
  if not found then
    return html_admission.refusal(p_id, 'not_found');
  elsif v_state <> 'active' then
    return html_admission.refusal(p_id, v_state);
  elsif c.state not in ('approved', 'authorized') then
    return html_admission.refusal(p_id, 'wrong_state');
  elsif c.request_key is distinct from p_request_key then
    return html_admission.refusal(p_id, 'request_conflict');
  elsif c.sha256 is distinct from p_sha256 then
    return html_admission.refusal(p_id, 'object_mismatch');
  end if;
  return jsonb_build_object('ok', true, 'item', jsonb_build_object('id', c.id, 'school_id', c.school_id,
    'cds_year', c.cds_year, 'state', c.state, 'sha256', c.sha256, 'byte_count', c.byte_count,
    'request_key', c.request_key, 'expires_at', extract(epoch from c.request_expires_at)::bigint));
end $$;

-- The one way in for the API. p_body is the exact text the decision process signed and p_proof its HMAC. The other
-- arguments are the step to run, which must be what was signed. A signed "publish" allows four steps, and only for
-- the filing it names: target, bytes, authorize, commit. target draws on the tick and the rest must show its ticket.
-- A signed "measure" allows two in the same way: meter_start, then meter_finish with what the handler itself has read.
create function public.html_admission_bridge(
  p_body text, p_proof text, p_ticket text, p_action text, p_id uuid, p_payload jsonb
) returns jsonb
language plpgsql security definer set search_path = pg_catalog set lock_timeout = '10s' as $$
declare
  p html_admission.proof;
  v_secret bytea;
  v_call jsonb;
  v_signed jsonb;
  v_tick bigint;
  v_ticket bytea;
  v_proven boolean := false;
  answer jsonb;
begin
  if current_setting('transaction_isolation') <> 'read committed'
     or not coalesce(octet_length(p_body) <= 4096 and p_proof ~ '^[0-9a-f]{64}$' and p_ticket ~ '^[0-9a-f]{64}$', false)
  then
    raise exception using errcode = '42501';
  end if;
  -- One call at a time, so a tick cannot be used twice. The digests make the comparison say nothing by its timing.
  select secret into v_secret from html_admission.proof;
  if v_secret is null or sha256(decode(p_proof, 'hex')) is distinct from sha256(extensions.hmac(
       convert_to(E'quadfile/HTML/admission/v1/archive-upload\n' || p_body, 'UTF8'), v_secret, 'sha256'::text)) then
    raise exception using errcode = '42501';
  end if;

  -- Bad traffic must not take the exclusive lock. Check rotation again after waiting.
  select * into p from html_admission.proof for update;
  if p.secret is distinct from v_secret then
    raise exception using errcode = '42501';
  end if;
  v_call := p_body::jsonb;
  v_signed := v_call -> 'p_payload';
  if (select count(*) from json_object_keys(p_body::json)) <> 4  -- a repeated name counts twice
     or not v_call ?& '{p_action,p_id,p_payload,p_tick}'
     or jsonb_typeof(v_call -> 'p_action') <> 'string' or jsonb_typeof(v_signed) <> 'object'
     or jsonb_typeof(v_call -> 'p_tick') <> 'number' or v_call ->> 'p_tick' !~ '^[1-9][0-9]{15}$'
     or v_call -> 'p_id' is distinct from coalesce(to_jsonb(p_id), 'null') then
    raise exception using errcode = '42501';
  end if;
  v_tick := (v_call ->> 'p_tick')::bigint;
  if abs(v_tick - extract(epoch from clock_timestamp()) * 1000000) > 60000000 then
    raise exception using errcode = '42501';
  end if;

  if v_call ->> 'p_action' in ('status', 'list', 'bytes', 'bind', 'decide') then
    if v_tick <= p.tick or p_action is distinct from v_call ->> 'p_action' or p_payload is distinct from v_signed then
      raise exception using errcode = '42501';
    end if;
    update html_admission.proof set tick = v_tick, ticket = null where only_row;
    v_proven := true;
    return html_admission.html_admission_work(v_call ->> 'p_action', p_id, v_signed);
  end if;

  v_ticket := sha256(convert_to(p_ticket || p_proof, 'UTF8'));  -- so it also belongs to this exact body
  if v_call ->> 'p_action' = 'measure' then
    if p_id is not null or v_signed <> '{}' or not coalesce(case p_action
         when 'meter_start' then v_tick > p.tick and p_payload = '{}'
         when 'meter_finish' then v_ticket = p.ticket and v_tick = p.tick end, false) then
      raise exception using errcode = '42501';
    end if;
    v_proven := true;
    answer := case p_action when 'meter_start' then html_admission.meter_start()
      else html_admission.meter_finish(p_payload) end;
    update html_admission.proof
    set tick = v_tick, ticket = case when p_action = 'meter_start' and (answer ->> 'ok')::boolean then v_ticket end
    where only_row;
    return answer;
  end if;

  if v_call ->> 'p_action' <> 'publish' or p_id is null or p_payload is null
     or v_signed - '{request_key,stored_sha256}'::text[] <> '{}'
     or not coalesce(v_signed ->> 'request_key' ~ '^[0-9a-f]{64}$' and v_signed ->> 'stored_sha256' ~ '^[0-9a-f]{64}$',
                     false)
     or not coalesce(case p_action
       when 'target' then v_tick > p.tick and p_payload = '{}'
       when 'bytes' then v_ticket = p.ticket and v_tick = p.tick and p_payload - 'index' = '{}'
       when 'authorize' then v_ticket = p.ticket and v_tick = p.tick and p_payload = v_signed - 'stored_sha256'
       when 'commit' then v_ticket = p.ticket and v_tick = p.tick and p_payload = v_signed end, false) then
    raise exception using errcode = '42501';
  end if;
  v_proven := true;
  if p_action = 'target' then
    answer := html_admission.target(p_id, v_signed ->> 'request_key', v_signed ->> 'stored_sha256');
    update html_admission.proof
    set tick = v_tick, ticket = case when (answer ->> 'ok')::boolean then v_ticket end where only_row;
  else
    answer := html_admission.html_admission_work(p_action, p_id, p_payload);
    if p_action = 'commit' then
      update html_admission.proof set ticket = null where only_row;
    end if;
  end if;
  return answer;
exception when others then
  -- Never the input. Until the proof holds, bad input and a bad proof look the same.
  if not v_proven and sqlstate ~ '^(22|42501)' then
    raise exception 'html_admission_bridge denied' using errcode = '42501';
  end if;
  raise exception 'html_admission_bridge failed' using errcode = sqlstate;
end $$;

-- Makes the first key, or replaces it at once. The key is made here and returned once, so it is never part of a
-- statement that a log or history could keep. Send the result straight to the decision process's private file.
create function html_admission.issue_key() returns text
language plpgsql set search_path = pg_catalog as $$
declare
  v_secret bytea := extensions.gen_random_bytes(32);
begin
  update html_admission.proof set secret = v_secret, ticket = null where only_row;
  if not found then
    raise exception 'issue_key: the proof row is missing';
  end if;
  insert into html_admission.log (action) values ('key_issued');
  return encode(v_secret, 'hex');
end $$;

-- Waits for a call in progress. Every later one is denied until a new key is issued.
create function html_admission.revoke_key() returns void
language plpgsql set search_path = pg_catalog as $$
begin
  update html_admission.proof set secret = null, ticket = null where only_row;
  insert into html_admission.log (action) values ('key_revoked');
end $$;

alter table html_admission.control enable row level security;
alter table html_admission.storage enable row level security;
alter table html_admission.meter_mark enable row level security;
alter table html_admission.candidate enable row level security;
alter table html_admission.chunk enable row level security;
alter table html_admission.log enable row level security;
alter table html_admission.proof enable row level security;

-- Default privileges can grant each new object to the API roles by name, so name them here. The moved function
-- also loses the grant it carried from the public schema.
revoke all on schema html_admission from public, anon, authenticated, service_role;
revoke all on all tables in schema html_admission from public, anon, authenticated, service_role;
revoke all on all sequences in schema html_admission from public, anon, authenticated, service_role;
revoke all on all functions in schema html_admission from public, anon, authenticated, service_role;
revoke all on function public.record_source_arrival(
  text, text, text, text, text, text, text, text, text, boolean, text, text, timestamptz, jsonb, jsonb, integer)
  from public, anon, authenticated, service_role;
revoke all on function public.html_admission_append(uuid, integer, integer, text, text)
  from public, anon, authenticated, service_role;
revoke all on function html_admission.html_admission_work(text, uuid, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function public.html_admission_bridge(text, text, text, text, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.record_source_arrival(
  text, text, text, text, text, text, text, text, text, boolean, text, text, timestamptz, jsonb, jsonb, integer)
  to service_role;
grant execute on function public.html_admission_append(uuid, integer, integer, text, text) to service_role;
grant execute on function public.html_admission_bridge(text, text, text, text, uuid, jsonb) to service_role;

-- Effective rights, through every membership, not only the grants above.
do $$
declare
  api text;
  bridge constant text := 'public.html_admission_bridge(text, text, text, text, uuid, jsonb)';
begin
  for api in select rolname from pg_roles where rolname in ('anon','authenticated','service_role','authenticator') loop
    if pg_has_role(api, current_user, 'MEMBER') or has_schema_privilege(api, 'html_admission', 'usage')
       or has_schema_privilege(api, 'extensions', 'create')
       or has_function_privilege(api, 'html_admission.html_admission_work(text, uuid, jsonb)', 'execute')
       or (api <> 'service_role' and ((api <> 'authenticator' and pg_has_role(api, 'service_role', 'MEMBER'))
                                      or has_function_privilege(api, bridge, 'execute'))) then
      raise exception 'html_admission: % has rights it must not have', api;
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';

commit;
