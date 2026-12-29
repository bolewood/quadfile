-- Private, short-lived copies of replacement files the archiver met but could not file (#822).
--
-- source_arrival_holds keeps metadata only, so a school that swaps a file again takes the evidence with it. This
-- keeps the raw bytes of a 'different_bytes' arrival for a reviewer, and nothing else: no hold, document,
-- artifact, event or Storage object changes, and no public or service path can read a capture.
--
-- Off until an owner grants a clearance for one incumbent and exact URLs. Restrictions are rechecked on every
-- capture and read. Nothing here schedules sweep(): an operator must arrange it before granting any clearance.

begin;

set local lock_timeout = '5s';

create schema replacement_quarantine;
comment on schema replacement_quarantine is
  'Owner only. Never add to the API schemas and never grant to service_role, anon or authenticated.';

-- A person's decision, made before the bytes are known: this incumbent, these addresses, until this time.
create table replacement_quarantine.clearance (
  id                bigint generated always as identity primary key,
  document_id       uuid not null,
  prior_artifact_id uuid not null,
  prior_source_url  text not null,
  source_url        text not null,
  part_urls         jsonb not null,  -- ordered [[source_url, final_url], ...], or [] for a single file
  rights_confirmed  boolean not null check (rights_confirmed),
  suppression_clear boolean not null check (suppression_clear),
  decision_ref      text not null check (btrim(decision_ref) <> ''),
  granted_at        timestamptz not null,
  expires_at        timestamptz not null,
  revoked_at        timestamptz,
  check (expires_at > granted_at and expires_at <= granted_at + interval '168 hours')
);

-- One row per file set, from its first chunk. total_bytes is reserved until the row is deleted.
-- No foreign keys to public tables: a capture must never stop a reviewer from removing a hold or a filing.
create table replacement_quarantine.capture (
  id             bigint generated always as identity primary key,
  hold_id        bigint not null unique,
  input_key      text not null unique,
  clearance_id   bigint not null references replacement_quarantine.clearance (id),
  total_bytes    bigint not null check (total_bytes between 1 and 536870912),
  received_bytes bigint not null default 0 check (received_bytes between 0 and total_bytes),
  started_at     timestamptz not null,
  completed_at   timestamptz check (completed_at is null or received_bytes = total_bytes),
  expires_at     timestamptz not null,
  check (expires_at <= case when completed_at is null then started_at + interval '1 hour'
                            else completed_at + interval '168 hours' end)
);

create table replacement_quarantine.file (
  capture_id bigint not null references replacement_quarantine.capture (id) on delete cascade,
  file_order integer not null check (file_order >= 0),  -- 0 is the assembled or single file, then the originals in order
  sha256     text not null,
  byte_count bigint not null check (byte_count > 0),
  primary key (capture_id, file_order)
);

create table replacement_quarantine.chunk (
  capture_id  bigint not null,
  file_order  integer not null,
  chunk_order integer not null check (chunk_order >= 0),
  content     bytea not null check (octet_length(content) between 1 and 2097152),
  primary key (capture_id, file_order, chunk_order),
  foreign key (capture_id, file_order) references replacement_quarantine.file on delete cascade
);
alter table replacement_quarantine.chunk alter column content set storage external;

-- What a retry must match. Only the two clocks may differ between checks of the same files.
create function replacement_quarantine.stable_notes(p_notes jsonb) returns jsonb
language sql immutable set search_path = pg_catalog as $$
  select case when p_notes ? 'source_package' then jsonb_set(
    p_notes #- '{source_package,assembled_at}', '{source_package,parts}',
    (select jsonb_agg(v #- '{source_http_last_modified}' order by i)
     from jsonb_path_query(p_notes, '$.source_package.parts[*]') with ordinality p(v, i)))
  else p_notes end
$$;

create function replacement_quarantine.expected_files(p_hold_id bigint) returns text[]
language sql stable set search_path = pg_catalog as $$
  select array_prepend(incoming_sha256, array(select jsonb_array_elements_text(incoming_parts)))
  from public.source_arrival_holds where id = p_hold_id
$$;

-- Reads one stored file back and checks its size and full hash. PostgreSQL has no incremental SHA-256, so this
-- holds that one file in memory, about twice over.
create function replacement_quarantine.file_verified(p_capture_id bigint, p_file integer) returns boolean
language sql stable set search_path = pg_catalog as $$
  select coalesce((
    select sum(octet_length(c.content)) = f.byte_count
           and encode(sha256(string_agg(c.content, ''::bytea order by c.chunk_order)), 'hex') = f.sha256
    from replacement_quarantine.file f join replacement_quarantine.chunk c using (capture_id, file_order)
    where f.capture_id = p_capture_id and f.file_order = p_file
    group by f.byte_count, f.sha256), false)
$$;

-- Every chunk of every file is present with the right total. Reads lengths only, never content.
create function replacement_quarantine.intact(p_capture_id bigint) returns boolean
language sql stable set search_path = pg_catalog as $$
  select exists (select from replacement_quarantine.capture k join replacement_quarantine.file f on f.capture_id = k.id
                 where k.id = p_capture_id group by k.id having sum(f.byte_count) = k.total_bytes)
    and not exists (select from replacement_quarantine.file f
      left join lateral (select count(*) as n, max(c.chunk_order) as last, sum(octet_length(c.content)) as bytes
        from replacement_quarantine.chunk c where (c.capture_id, c.file_order) = (f.capture_id, f.file_order)) c on true
      where f.capture_id = p_capture_id
        and (c.n, c.last, c.bytes) is distinct from
            ((f.byte_count + 2097151) / 2097152, (f.byte_count - 1) / 2097152, f.byte_count))
$$;

-- The clearance is live and its incumbent is still the same clean, current, school-direct filing.
create function replacement_quarantine.incumbent_clear(p_clearance_id bigint) returns boolean
language sql stable set search_path = pg_catalog as $$
  select exists (
    select from replacement_quarantine.clearance c
    join public.cds_documents d on d.id = c.document_id
    join public.cds_artifacts a on a.id = c.prior_artifact_id and a.document_id = d.id and a.kind = 'source'
    where c.id = p_clearance_id and c.revoked_at is null and c.expires_at > clock_timestamp()
      and d.participation_status in ('published', 'verified_partial')
      and d.removed_at is null and d.source_gone_at is null and d.data_quality_flag is null
      and d.sub_institutional is null and d.cds_year ~ '^[0-9]{4}-[0-9]{2}$'
      and coalesce(d.detected_year, d.cds_year) = d.cds_year
      and d.source_provenance = 'school_direct' and d.source_url = c.prior_source_url
      and d.source_sha256 = a.sha256 and a.storage_path <> ''
      and not exists (select from public.cds_artifacts n where n.document_id = d.id and n.kind = 'source'
                      and n.id <> a.id and n.created_at >= a.created_at)
      -- A packaged incumbent needs one stored row for each original it lists, and none it does not.
      and (a.notes ? 'source_package') = jsonb_path_exists(a.notes, '$.source_package.parts[*]')
      and array(select v ->> 'sha256' from jsonb_path_query(a.notes, '$.source_package.parts[*]') v order by 1)
        = array(select s.sha256 from public.cds_artifacts s where s.document_id = d.id and s.kind = 'source_part'
                and s.created_at >= a.created_at order by 1)
      and not exists (select from jsonb_path_query(a.notes, '$.source_package.parts[*]') v
                      where v ->> 'sha256' is null))
$$;

-- Every rule except expiry of a capture itself. Anything uncertain stays metadata only.
create function replacement_quarantine.eligible(p_hold_id bigint, p_clearance_id bigint) returns boolean
language sql stable set search_path = pg_catalog as $$
  select replacement_quarantine.incumbent_clear(p_clearance_id) and exists (
    select from public.source_arrival_holds h
    join replacement_quarantine.clearance c on c.id = p_clearance_id
    join public.cds_documents d on d.id = c.document_id
    cross join lateral (
      select coalesce(jsonb_agg(jsonb_build_array(v -> 'source_url', v -> 'final_url') order by i), '[]') as urls
      from jsonb_path_query(h.notes, '$.source_package.parts[*]') with ordinality p(v, i)) p
    -- The new files and everything this filing has ever been, so a restriction on a predecessor counts.
    cross join lateral (select array(
      select unnest(replacement_quarantine.expected_files(h.id))
      union select h.prior_sha256
      union select sha256 from public.cds_artifacts where document_id = d.id and kind in ('source', 'source_part')
      union select jsonb_path_query(notes, '$.source_package.parts[*].sha256') #>> '{}'
            from public.cds_artifacts where document_id = d.id and kind = 'source'
      union select source_sha256 from public.cds_publish_events where document_id = d.id) as digests
      -- Keep this lateral result intact. Inlining recomputes the entire history for every other artifact.
      offset 0) x
    where h.id = p_hold_id and h.reason = 'different_bytes' and h.producer = 'archiver'
      and h.source_provenance = 'school_direct'
      and (h.document_id, h.school_id, h.cds_year, h.prior_sha256, h.prior_artifact_id)
        = (d.id, d.school_id, d.cds_year, d.source_sha256, c.prior_artifact_id)
      and h.source_url = c.source_url and p.urls = c.part_urls
      and jsonb_array_length(h.incoming_parts) = jsonb_array_length(p.urls)
      and (h.notes ? 'source_package') = (p.urls <> '[]')
      -- Another filing for this school year, or with any of these files, makes the identity uncertain
      -- whether or not it is flagged. So does any related hold that is not a rival for this same filing.
      and not exists (select from public.cds_documents o where o.id <> d.id
        and (o.source_sha256 = any(x.digests)
          or (o.school_id = d.school_id and d.cds_year in (o.cds_year, o.detected_year))))
      and not exists (select from public.cds_artifacts o where o.document_id <> d.id
        and o.kind in ('source', 'source_part') and o.sha256 = any(x.digests))
      and not exists (select from public.cds_artifacts o where o.document_id <> d.id and o.kind = 'source'
        and jsonb_path_query_array(o.notes, '$.source_package.parts[*].sha256') ?| x.digests)
      and not exists (select from public.cds_publish_events o where o.document_id <> d.id
        and o.source_sha256 = any(x.digests))
      and not exists (select from public.source_arrival_holds o
        where (o.reason <> 'different_bytes' or o.document_id is distinct from d.id)
          and (o.document_id = d.id or (o.school_id, o.cds_year) = (d.school_id, d.cds_year)
            or o.incoming_sha256 = any(x.digests) or o.prior_sha256 = any(x.digests)
            or o.incoming_parts ?| x.digests)))
$$;

create function replacement_quarantine.grant_clearance(
  p_document_id uuid, p_prior_artifact_id uuid, p_prior_source_url text, p_source_url text, p_part_urls jsonb,
  p_rights_confirmed boolean, p_suppression_clear boolean, p_decision_ref text, p_ttl interval
) returns bigint
language plpgsql set search_path = pg_catalog as $$
declare
  v_id bigint;
  v_now timestamptz := clock_timestamp();
begin
  if jsonb_typeof(p_part_urls) is distinct from 'array' or coalesce(p_source_url, '') !~ '^https?://[^/]'
     or exists (select from jsonb_array_elements(p_part_urls) e
                where jsonb_typeof(e) <> 'array' or jsonb_array_length(e) <> 2
                  or coalesce(e ->> 0, '') !~ '^https?://[^/]' or coalesce(e ->> 1, '') !~ '^https?://[^/]') then
    raise exception 'grant_clearance: exact addresses required';
  end if;
  insert into replacement_quarantine.clearance (document_id, prior_artifact_id, prior_source_url, source_url,
    part_urls, rights_confirmed, suppression_clear, decision_ref, granted_at, expires_at)
  values (p_document_id, p_prior_artifact_id, p_prior_source_url, p_source_url, p_part_urls,
    p_rights_confirmed, p_suppression_clear, p_decision_ref, v_now, v_now + p_ttl)
  returning id into v_id;
  if not replacement_quarantine.incumbent_clear(v_id) then
    raise exception 'grant_clearance: incumbent changed, restricted or uncertain';
  end if;
  return v_id;
end $$;

create function replacement_quarantine.revoke_clearance(p_id bigint) returns integer
language plpgsql set search_path = pg_catalog as $$
declare n integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('replacement_quarantine', 0));
  update replacement_quarantine.clearance set revoked_at = clock_timestamp() where id = p_id and revoked_at is null;
  delete from replacement_quarantine.capture where clearance_id = p_id;
  get diagnostics n = row_count;
  return n;
end $$;

-- Deletes what may no longer be read. A clearance that met a restriction ends with it, so lifting the restriction
-- needs a new decision. A capture whose hold was simply removed is deleted alone.
create function replacement_quarantine.sweep() returns integer
language plpgsql set search_path = pg_catalog as $$
declare n integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('replacement_quarantine', 0));
  update replacement_quarantine.clearance c set revoked_at = clock_timestamp()
  where c.revoked_at is null and (not replacement_quarantine.incumbent_clear(c.id)
    or exists (select from replacement_quarantine.capture k join public.source_arrival_holds h on h.id = k.hold_id
               where k.clearance_id = c.id and not replacement_quarantine.eligible(k.hold_id, c.id)));
  delete from replacement_quarantine.capture k
  where k.expires_at <= clock_timestamp() or not replacement_quarantine.eligible(k.hold_id, k.clearance_id);
  get diagnostics n = row_count;
  return n;
end $$;

-- One complete file, in chunks. No writes, so it runs in a read-only session. No rows means not readable, never why.
-- Only under read committed: an older snapshot could miss a new restriction.
create function replacement_quarantine.read_capture(p_hold_id bigint, p_file integer)
returns table (chunk_order integer, sha256 text, content bytea)
language sql stable set search_path = pg_catalog as $$
  select c.chunk_order, f.sha256, c.content
  from replacement_quarantine.file f join replacement_quarantine.chunk c using (capture_id, file_order)
  where f.file_order = p_file
    and f.capture_id = (select k.id from replacement_quarantine.capture k
      where k.hold_id = p_hold_id and k.completed_at is not null and k.expires_at > clock_timestamp()
        and current_setting('transaction_isolation') = 'read committed'
        and replacement_quarantine.eligible(k.hold_id, k.clearance_id)
        and replacement_quarantine.intact(k.id)
        and (select array_agg(x.sha256 order by x.file_order) from replacement_quarantine.file x
             where x.capture_id = k.id) = replacement_quarantine.expected_files(k.hold_id)
        and replacement_quarantine.file_verified(k.id, p_file))
  order by c.chunk_order
$$;

-- Write only: one word, no reason. {"sizes"} asks whether to send the files and reserves nothing. Then one chunk
-- a call, in order: {"sizes", "file", "offset", "data"}. Every call repeats every check.
create function public.quarantine_replacement(p_hold_id bigint, p_arrival jsonb, p_files jsonb) returns text
language plpgsql security definer set search_path = pg_catalog set lock_timeout = '10s' as $$
declare
  chunk_bytes constant bigint := 2097152;
  h public.source_arrival_holds;
  c replacement_quarantine.clearance;
  k replacement_quarantine.capture;
  expected text[];
  sizes bigint[];
  v_total bigint;
  v_file integer;
  v_offset bigint;
  v_length bigint;
  v_position bigint;
  v_data bytea;
  v_key text;
  v_now timestamptz;
begin
  -- An older snapshot could miss a new restriction.
  if current_setting('transaction_isolation') <> 'read committed'
     or jsonb_typeof(p_arrival) is distinct from 'object' or jsonb_typeof(p_files -> 'sizes') is distinct from 'array'
     or exists (select from jsonb_array_elements(p_files -> 'sizes') n
                where jsonb_typeof(n) <> 'number' or n #>> '{}' !~ '^[1-9][0-9]{0,11}$') then
    return 'unavailable';
  end if;
  sizes := array(select n::bigint from jsonb_array_elements_text(p_files -> 'sizes') with ordinality x(n, i) order by i);
  v_total := (select sum(n) from unnest(sizes) n);

  -- One writer at a time, so the limits, the order and the duplicate check hold.
  perform pg_advisory_xact_lock(hashtextextended('replacement_quarantine', 0));
  delete from replacement_quarantine.capture x where x.expires_at <= clock_timestamp();

  select * into h from public.source_arrival_holds where id = p_hold_id;
  if not found or not coalesce(
       p_arrival - 'notes' = jsonb_build_object('school_id', h.school_id, 'cds_year', h.cds_year,
         'source_url', h.source_url, 'source_provenance', h.source_provenance,
         'source_sha256', h.incoming_sha256, 'ext', h.ext)
       and replacement_quarantine.stable_notes(p_arrival -> 'notes')
         = replacement_quarantine.stable_notes(h.notes), false) then
    return 'unavailable';
  end if;
  expected := replacement_quarantine.expected_files(h.id);
  select * into c from replacement_quarantine.clearance x
  where x.document_id = h.document_id and replacement_quarantine.eligible(h.id, x.id)
  order by x.expires_at desc, x.id desc limit 1;
  if not found or cardinality(sizes) <> cardinality(expected) then
    return 'unavailable';
  end if;

  -- The originals identify a package. Its assembled bytes can differ between runs.
  v_key := encode(sha256(convert_to(jsonb_build_array(h.document_id, h.prior_artifact_id, h.source_url, h.ext,
    coalesce(replacement_quarantine.stable_notes(h.notes) #> '{source_package,parts}',
             to_jsonb(h.incoming_sha256)))::text, 'UTF8')), 'hex');
  select * into k from replacement_quarantine.capture x where x.input_key = v_key;
  if found and not (replacement_quarantine.eligible(k.hold_id, k.clearance_id)
                    and (k.completed_at is null or replacement_quarantine.intact(k.id))) then
    delete from replacement_quarantine.capture where id = k.id;
    k := null;
  end if;
  if k.completed_at is not null then
    return 'stored';
  elsif k.id is not null then
    -- An unfinished set resumes only with the same files.
    if (select (array_agg(f.sha256 order by f.file_order), array_agg(f.byte_count order by f.file_order))
               is distinct from (expected, sizes)
        from replacement_quarantine.file f where f.capture_id = k.id) then
      return 'unavailable';
    end if;
  elsif v_total > 536870912
     -- Each downloaded file keeps the archive's own limit. Only an assembled package can exceed it.
     or exists (select from unnest(sizes) with ordinality x(n, i)
                where n > 52428800 and (i > 1 or cardinality(sizes) = 1))
     or v_total + (select coalesce(sum(total_bytes), 0) from replacement_quarantine.capture) > 1073741824 then
    return 'capacity';
  end if;
  if p_files - 'sizes' = '{}' then
    return 'ready';
  end if;

  if not p_files ?& array['file', 'offset', 'data'] or p_files - array['sizes', 'file', 'offset', 'data'] <> '{}'
     or jsonb_typeof(p_files -> 'file') <> 'number' or p_files ->> 'file' !~ '^[0-9]{1,6}$'
     or jsonb_typeof(p_files -> 'offset') <> 'number' or p_files ->> 'offset' !~ '^[0-9]{1,12}$'
     or jsonb_typeof(p_files -> 'data') <> 'string' then
    return 'unavailable';
  end if;
  v_file := p_files ->> 'file';
  v_offset := p_files ->> 'offset';
  if v_file >= cardinality(sizes) then
    return 'unavailable';
  end if;
  v_length := least(chunk_bytes, sizes[v_file + 1] - v_offset);
  -- Check the text length before decoding. Padded base64 is four characters for each three bytes.
  if v_length <= 0 or v_offset % chunk_bytes <> 0
     or length(p_files ->> 'data') <> 4 * ((v_length + 2) / 3) then
    return 'unavailable';
  end if;
  begin
    v_data := decode(p_files ->> 'data', 'base64');
  exception when data_exception then
    return 'unavailable';
  end;
  v_position := v_offset + (select coalesce(sum(n), 0) from unnest(sizes[1:v_file]) n);
  if octet_length(v_data) <> v_length or v_position > coalesce(k.received_bytes, 0) then
    return 'unavailable';
  end if;

  if v_position < k.received_bytes then
    return case when exists (select from replacement_quarantine.chunk x
      where (x.capture_id, x.file_order, x.chunk_order) = (k.id, v_file, v_offset / chunk_bytes)
        and x.content = v_data) then 'ready' else 'unavailable' end;
  end if;

  v_now := clock_timestamp();
  if k.id is null then
    insert into replacement_quarantine.capture (hold_id, input_key, clearance_id, total_bytes, started_at, expires_at)
    values (h.id, v_key, c.id, v_total, v_now, least(c.expires_at, v_now + interval '1 hour'))
    returning * into k;
    insert into replacement_quarantine.file (capture_id, file_order, sha256, byte_count)
    select k.id, i - 1, expected[i], sizes[i] from generate_subscripts(expected, 1) i;
  end if;
  insert into replacement_quarantine.chunk values (k.id, v_file, v_offset / chunk_bytes, v_data);
  update replacement_quarantine.capture set received_bytes = received_bytes + v_length where id = k.id;

  -- Each file is read back once it is whole, so the last call finds the others already checked.
  if v_offset + v_length = sizes[v_file + 1] and not replacement_quarantine.file_verified(k.id, v_file) then
    delete from replacement_quarantine.capture where id = k.id;
    return 'unavailable';
  end if;
  if v_position + v_length < v_total then
    return 'ready';
  end if;
  -- Hashing can take seconds. Look again before the set becomes readable.
  if not (replacement_quarantine.eligible(k.hold_id, k.clearance_id) and replacement_quarantine.intact(k.id)) then
    delete from replacement_quarantine.capture where id = k.id;
    return 'unavailable';
  end if;
  v_now := clock_timestamp();
  update replacement_quarantine.capture x
  set completed_at = v_now,
      expires_at = (select least(l.expires_at, v_now + interval '168 hours')
                    from replacement_quarantine.clearance l where l.id = x.clearance_id)
  where x.id = k.id;
  return 'stored';
exception when others then
  -- A constraint error can quote the row. Keep the code, drop the text.
  raise exception 'quarantine_replacement failed' using errcode = sqlstate;
end $$;

alter table replacement_quarantine.clearance enable row level security;
alter table replacement_quarantine.capture enable row level security;
alter table replacement_quarantine.file enable row level security;
alter table replacement_quarantine.chunk enable row level security;

-- Default privileges can grant each new object to the API roles by name, so name them here.
revoke all on schema replacement_quarantine from public, anon, authenticated, service_role;
revoke all on all tables in schema replacement_quarantine from public, anon, authenticated, service_role;
revoke all on all sequences in schema replacement_quarantine from public, anon, authenticated, service_role;
revoke all on all functions in schema replacement_quarantine from public, anon, authenticated, service_role;
revoke all on function public.quarantine_replacement(bigint, jsonb, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.quarantine_replacement(bigint, jsonb, jsonb) to service_role;

commit;
