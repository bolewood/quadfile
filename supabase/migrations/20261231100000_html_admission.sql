-- Holds a new single HTML file privately until it is admitted, instead of filing it on arrival.
--
-- record_source_arrival keeps its name, grant and answers, and takes one more optional argument. Its body moves to a
-- private schema, and a wrapper holds only what that body would newly file: one HTML file from the archiver. Other
-- formats, genuine packages, existing documents and existing holds take the same path as before.
--
-- Off until the database owner runs html_admission.set_state('active'). From then on the gate only closes further:
-- 'paused' keeps retaining originals and publishes nothing, and there is no way back to 'off'. No RPC changes it.
-- Nothing here schedules work, and nothing deletes a retained original or an unfinished one.
--
-- The original bytes are not in the database. The upload handler keeps each one in the private Storage bucket
-- html-admission-private, at v1/<candidate id>/<sha256>.bin and nowhere else, reads it back, and only then reports it
-- received. This file neither creates that bucket nor grants anything on it: it must not be public and needs no policy.
--
-- service_role delivers originals, and is trusted with that bucket and with saying what arrived in it. By itself it can
-- never decide on a file or file it: each such call must also carry a proof made with a key that only the decision
-- process and one private row hold. Neither is enough alone.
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

-- One row per file, address and provenance for a school year. These never change, so a decision covers exactly one.
create table html_admission.candidate (
  id                        uuid primary key default gen_random_uuid(),
  school_id                 text not null,
  school_name               text not null,
  ipeds_id                  text,
  identity_conflict         boolean not null default false,  -- a later delivery named another school or id
  cds_year                  text not null,
  source_url                text not null,
  sha256                    text not null check (sha256 ~ '^[0-9a-f]{64}$'),  -- also names the private object
  producer_version          text not null,
  source_provenance         text not null,
  source_format             text,
  source_http_last_modified timestamptz,
  notes                     jsonb not null,
  state                     text not null default 'receiving' check (state in
                              ('receiving', 'ready', 'approved', 'authorized', 'filed', 'held', 'rejected')),
  outcome                   text,         -- the last decision's reason, or what stopped it
  byte_count                integer not null check (byte_count between 1 and 52428800),  -- declared on arrival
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
  check ((state = 'filed') = (document_id is not null)),
  check (state not in ('approved', 'authorized', 'filed')
    or (request_key is not null and request_expires_at is not null and decided_at is not null))
);
create unique index candidate_identity on html_admission.candidate
  (sha256, school_id, cds_year, source_provenance, md5(source_url));
create unique index candidate_request on html_admission.candidate (request_key) where request_key is not null;
create index candidate_due on html_admission.candidate (due_at, id)
  where state in ('ready', 'approved', 'authorized', 'held');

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
  elsif p_school_name is distinct from c.school_name or p_ipeds_id <> c.ipeds_id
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
  p_html_bytes integer default null  -- the exact size of a single HTML file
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
  -- Match the receipt check before a recovery can rely on this identity.
  if p_ipeds_id !~ '^[0-9A-Za-z-]{1,32}$' then
    raise exception 'html_admission: invalid institution id' using errcode = '22023';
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
    elsif (p_html_bytes between 1 and 52428800) is not true then
      raise exception 'html_admission: invalid size' using errcode = '22023';
    end if;
    insert into html_admission.candidate (school_id, school_name, ipeds_id, cds_year, source_url, sha256,
      producer_version, source_provenance, source_format, source_http_last_modified, notes, byte_count,
      exposed_at)
    values (p_school_id, p_school_name, p_ipeds_id, p_cds_year, p_source_url, p_sha256, p_producer_version,
      p_source_provenance, p_source_format, p_http_last_modified, p_notes, p_html_bytes,
      case when v_exposed then now() end)
    returning * into c;
  elsif p_html_bytes is distinct from c.byte_count then
    raise exception 'html_admission: invalid size' using errcode = '22023';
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

-- The upload handler has read the private object back and it is exactly the file that arrived. The answer is the same
-- however often that is reported. A digest or size other than the one reserved is an error and changes nothing.
create function public.html_admission_received(p_id uuid, p_sha256 text, p_bytes integer, p_ipeds_id text) returns jsonb
language plpgsql security definer set search_path = pg_catalog set lock_timeout = '10s' as $$
declare
  c html_admission.candidate;
begin
  if p_id is null or p_sha256 is null or p_bytes is null or p_ipeds_id !~ '^[0-9A-Za-z-]{1,32}$' then
    raise exception using errcode = '22023';
  end if;
  select * into strict c from html_admission.candidate where id = p_id for update;
  if (c.sha256, c.byte_count) is distinct from (p_sha256, p_bytes) then
    raise exception using errcode = '22023';
  end if;
  perform html_admission.check_identity(c, c.school_name, p_ipeds_id);
  update html_admission.candidate
  set state = case when identity_conflict then 'held' else 'ready' end,
      outcome = case when identity_conflict then 'identity_conflict' end, due_at = clock_timestamp()
  where id = c.id and state = 'receiving';
  return '{"complete": true}';
exception when others then
  -- An error can quote its input. Keep the code, drop the text.
  raise exception 'html_admission_received failed' using errcode = sqlstate;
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
  elsif p_action not in ('bytes', 'recover') and html_admission.competing(c, p_action) then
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

-- Holds a file that something now restricts, and answers with the refusal.
create function html_admission.hold(c html_admission.candidate, p_reason text) returns jsonb
language plpgsql set search_path = pg_catalog as $$
begin
  perform html_admission.withdraw(c, 'held', p_reason);
  return html_admission.refusal(c.id,
    case when p_reason = 'identity_conflict' then 'restricted'
         when p_reason in ('restricted', 'competing_candidate', 'reservation_missing') then p_reason
         else 'not_fileable' end);
end $$;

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
    when 'bytes' then '{}'
    when 'recover' then '{}'
    when 'bind' then '{request_key,expires_at,if_bound}'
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
     or (p_payload ? 'if_bound' and p_payload -> 'if_bound' <> 'true'::jsonb)
     or (p_action = 'bind' and not coalesce(jsonb_typeof(p_payload -> 'expires_at') = 'number'
                                            and p_payload ->> 'expires_at' ~ '^[0-9]{1,11}$', false))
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
        -- However old: an upload that never finished still needs someone to look.
        'blocked_receiving', count(*) filter (where x.state = 'receiving' and x.outcome = 'recovery_blocked'),
        'oldest_receiving_at', html_admission.utc(min(x.first_seen_at)
          filter (where x.state = 'receiving' and x.outcome is distinct from 'recovery_blocked')),
        'oldest_ready_at', html_admission.utc(min(x.first_seen_at) filter (where x.state = 'ready')),
        'last_filed_at', html_admission.utc(max(x.filed_at)),
        'retained_bytes', coalesce(sum(x.byte_count), 0),  -- an unfinished one at the size it declared
        'stalled_count', count(*) filter (where x.state = 'receiving'
                                            and x.outcome is distinct from 'recovery_blocked'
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
        'sha256', x.sha256, 'byte_count', x.byte_count,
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
            then q.state = p_payload ->> 'state' and (not p_payload ? 'after' or case when q.state = 'receiving'
              then (q.due_at, q.id) > (select a.due_at, a.id from html_admission.candidate a
                                       where a.id = (p_payload ->> 'after')::uuid)
              else q.id > (p_payload ->> 'after')::uuid end)
            else q.state in ('ready', 'approved', 'authorized', 'held') and q.due_at <= clock_timestamp() end
          -- Unfinished uploads come least recently tried first, so one that cannot be recovered holds up no other.
          order by case when not p_payload ? 'state' or q.state = 'receiving' then q.due_at end, q.id limit v_limit) i) x);
  end if;

  -- What to look for in private storage when the report of an upload was lost. Only html_admission_received completes it,
  -- so a refusal leaves the file unfinished.
  if p_action = 'recover' then
    if c.state <> 'receiving' then
      return html_admission.refusal(c.id, 'wrong_state');
    end if;
    v_reason := html_admission.blocked(c, p_action);
    -- Keep checking the restriction, never infer receipt or read a prohibited object.
    -- Clear the marker before any permitted read so a missing object still alarms.
    update html_admission.candidate set due_at = clock_timestamp() + soon,
      outcome = case when v_reason is not null then 'recovery_blocked' end where id = c.id;
    if v_reason is not null then
      return html_admission.refusal(c.id,
        case when v_reason in ('restricted', 'identity_conflict') then 'restricted' else 'not_fileable' end);
    end if;
    return jsonb_build_object('ok', true, 'sha256', c.sha256, 'byte_count', c.byte_count);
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

  if (p_action = 'authorize' or v_disposition = 'approve') and not html_admission.log_room(c.id) then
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
    return html_admission.hold(c, v_reason);
  end if;

  if p_action = 'bytes' then
    -- The upload handler reads the private object and checks it against these.
    update html_admission.candidate set due_at = greatest(due_at, clock_timestamp() + soon) where id = c.id;
    return jsonb_build_object('ok', true, 'sha256', c.sha256, 'byte_count', c.byte_count);

  elsif p_action = 'decide' then
    -- Repeating an approval changes nothing.
    update html_admission.candidate
    set state = 'approved', outcome = p_payload ->> 'reason', decided_at = clock_timestamp(), due_at = clock_timestamp()
    where id = c.id and state <> 'approved';
    return jsonb_build_object('ok', true, 'state', 'approved', 'cleanup_path', html_admission.cleanup_path(c));

  elsif p_action = 'bind' then
    v_expires := to_timestamp((p_payload ->> 'expires_at')::bigint);
    -- A poll can confirm a live binding but may never restore one cleared by a pause or hold.
    -- Restrictions above must still take precedence when the log is full.
    if (v_key, v_expires) is distinct from (c.request_key, c.request_expires_at)
       and (p_payload ? 'if_bound' or c.request_expires_at > clock_timestamp()) then
      return html_admission.refusal(c.id, 'request_conflict');
    elsif not html_admission.log_room(c.id) then
      return html_admission.refusal(c.id, 'log_full');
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

-- What a signed publish is about, if that is still the filing it names. The handler reads the original after this, so
-- a file that authorize would now find restricted is held here instead.
create function html_admission.target(p_id uuid, p_request_key text, p_sha256 text) returns jsonb
language plpgsql set search_path = pg_catalog as $$
declare
  v_state text;
  v_reason text;
  c html_admission.candidate;
begin
  -- The same lock order as html_admission_work, so a restriction being written now is seen.
  select state into strict v_state from html_admission.control for share;
  perform html_admission.lock_filing(x.sha256, x.school_id) from html_admission.candidate x where x.id = p_id;
  select * into c from html_admission.candidate where id = p_id for update;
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
  v_reason := html_admission.blocked(c, 'authorize');
  if v_reason is not null then
    return html_admission.hold(c, v_reason);
  end if;
  return jsonb_build_object('ok', true, 'item', jsonb_build_object('id', c.id, 'school_id', c.school_id,
    'cds_year', c.cds_year, 'state', c.state, 'sha256', c.sha256, 'byte_count', c.byte_count,
    'request_key', c.request_key, 'expires_at', extract(epoch from c.request_expires_at)::bigint));
end $$;

-- The one way in for the API. p_body is the exact text the decision process signed and p_proof its HMAC. The other
-- arguments are the step to run, which must be what was signed. A signed "publish" allows three steps, and only for
-- the filing it names: target, authorize, commit. target draws on the tick and the rest must show its ticket.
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

  if v_call ->> 'p_action' in ('status', 'list', 'bytes', 'recover', 'bind', 'decide') then
    if v_tick <= p.tick or p_action is distinct from v_call ->> 'p_action' or p_payload is distinct from v_signed then
      raise exception using errcode = '42501';
    end if;
    update html_admission.proof set tick = v_tick, ticket = null where only_row;
    v_proven := true;
    return html_admission.html_admission_work(v_call ->> 'p_action', p_id, v_signed);
  end if;

  v_ticket := sha256(convert_to(p_ticket || p_proof, 'UTF8'));  -- so it also belongs to this exact body
  if v_call ->> 'p_action' <> 'publish' or p_id is null or p_payload is null
     or v_signed - '{request_key,stored_sha256}'::text[] <> '{}'
     or not coalesce(v_signed ->> 'request_key' ~ '^[0-9a-f]{64}$' and v_signed ->> 'stored_sha256' ~ '^[0-9a-f]{64}$',
                     false)
     or not coalesce(case p_action
       when 'target' then v_tick > p.tick and p_payload = '{}'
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
alter table html_admission.candidate enable row level security;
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
revoke all on function public.html_admission_received(uuid, text, integer, text)
  from public, anon, authenticated, service_role;
revoke all on function html_admission.html_admission_work(text, uuid, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function public.html_admission_bridge(text, text, text, text, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.record_source_arrival(
  text, text, text, text, text, text, text, text, text, boolean, text, text, timestamptz, jsonb, jsonb, integer)
  to service_role;
grant execute on function public.html_admission_received(uuid, text, integer, text) to service_role;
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
