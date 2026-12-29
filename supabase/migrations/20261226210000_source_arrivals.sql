-- One door for files that arrive without an operator: the archiver, archive-upload and the headless worker.
--
-- record_source_arrival either files a new document (document + source row + parts + one publish event, in one
-- transaction), says the bytes are already held, or pins them as a private hold. It never changes a document that
-- exists. Replacing a held source stays an operator's decision through refresh_document_source (#712).
--
-- Only an allowlisted producer can file a new document. Any other producer's new file is a private hold, whatever
-- p_stored says. No producer can file bytes held for review, or a package sharing an original with them, under
-- another school or year until a reviewer removes the hold.

begin;

set local lock_timeout = '5s';

-- A status-preserving update can also overwrite withdrawn evidence.
-- Restoration is a separate status-only decision (ADR 0008).
create or replace trigger protect_withdrawn_filing
before update of source_url, source_sha256, source_provenance, extraction_status on public.cds_documents
for each row when (old.participation_status in ('withdrawn', 'verified_absent') or old.removed_at is not null)
execute function public.protect_withdrawn_filing();

-- Metadata only. A reviewer re-fetches a replacement and checks incoming_sha256 first.
create table public.source_arrival_holds (
  id                bigint generated always as identity primary key,
  document_id       uuid references public.cds_documents (id),
  school_id         text not null,
  cds_year          text not null,
  reason            text not null check (reason in
                      ('pending_upload', 'competing_arrival', 'known_digest', 'different_bytes', 'same_year_elsewhere', 'taken_down', 'incomplete_history', 'flagged',
                       'different_origin', 'review_required')),
  incoming_sha256   text not null,
  prior_sha256      text,
  prior_artifact_id uuid,
  source_url        text not null,
  source_provenance text not null,
  producer          text not null,
  ext               text not null,
  notes             jsonb not null,
  -- The ordered originals of a package. Equal merged bytes do not prove equal originals.
  incoming_parts    jsonb not null generated always as
                      (jsonb_path_query_array(notes, '$.source_package.parts[*].sha256')) stored,
  bytes_stored      boolean not null,
  first_seen_at     timestamptz not null default now(),
  last_seen_at      timestamptz not null default now()
);

comment on table public.source_arrival_holds is
  'Private review list. A pending upload has an unknown storage outcome until the filing transaction commits. '
  'For a held conflict, bytes_stored means the uploader reported storage before observing the conflict.';

alter table public.source_arrival_holds enable row level security;
revoke all on public.source_arrival_holds from public, anon, authenticated, service_role;
grant select on public.source_arrival_holds to service_role;

-- Call with p_stored false before any upload. Only on 'fresh', store the bytes (and parts) and call again with true.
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
  p_parts jsonb default '[]'::jsonb
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  d public.cds_documents;
  a public.cds_artifacts;
  pending public.source_arrival_holds;
  v_path text := p_school_id || '/' || p_cds_year || '/' || p_sha256 || '.' || p_ext;
  part_hashes jsonb := jsonb_path_query_array(p_parts, '$[*].sha256');
  incoming text[];
  v_slot boolean;
  v_down boolean;
  v_whole boolean;
  v_flagged boolean;
  v_same boolean;
  v_origin text := lower(substring(p_source_url from '^[A-Za-z][A-Za-z0-9+.-]*://[^/?#]+'));
  -- Producers that may file a new document and its publish event. Extend only in a reviewed migration.
  v_may_file boolean := coalesce(p_producer in ('archiver'), false);
  v_reason text;
  v_prior text;
  v_hold bigint;
  v_new boolean := false;
begin
  if jsonb_typeof(p_parts) is distinct from 'array' or jsonb_typeof(p_notes) is distinct from 'object'
     or part_hashes is distinct from jsonb_path_query_array(p_notes, '$.source_package.parts[*].sha256')
     or jsonb_array_length(p_parts) <> jsonb_array_length(part_hashes)
     or exists (select from jsonb_array_elements(p_parts) p where coalesce(p->>'sha256','') !~ '^[0-9a-f]{64}$')
     or p_stored is null or coalesce(p_school_id, '') !~ '^[a-z0-9][a-z0-9_-]*$' or coalesce(p_source_url, '') = ''
     or coalesce(p_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_cds_year, '') !~ '^([0-9]{4}-[0-9]{2}|unknown)$'
     or coalesce(p_source_provenance,'') not in ('school_direct','mirror_college_transitions','operator_manual')
     or coalesce(p_ext, '') not in ('pdf', 'xlsx', 'xls', 'xlsm', 'docx', 'html') then
    raise exception 'record_source_arrival: invalid arrival';
  end if;

  -- Serialize overlapping originals, even across schools. All locks end
  -- before the storage call. Use one order for bundles with common parts.
  incoming := array_prepend(p_sha256, array(select jsonb_array_elements_text(part_hashes)));
  perform pg_advisory_xact_lock(k) from (
    select distinct hashtextextended('source_digest:' || h, 0) k from unnest(incoming) h order by k
  ) locks;
  perform pg_advisory_xact_lock(hashtextextended('source_arrival:' || p_school_id, 0));

  -- A takedown of these bytes takes precedence even under a different year.
  -- The row lock waits out an operator's refresh, so the document and its source row are read as a pair.
  select * into d
  from public.cds_documents c
  where c.school_id = p_school_id
    and ((c.sub_institutional is null and c.cds_year = p_cds_year)
      or c.source_sha256 = p_sha256
      or (c.sub_institutional is null and c.detected_year = p_cds_year))
  order by (c.source_sha256 is not distinct from p_sha256
             and (c.removed_at is not null or c.participation_status in ('withdrawn','verified_absent'))) desc,
           (c.sub_institutional is null and c.cds_year = p_cds_year) desc,
           (c.source_sha256 is not distinct from p_sha256) desc,
           -- Among copies, one that needs review first, so a clean copy cannot hide a takedown.
           (c.removed_at is null and c.participation_status in ('published','verified_partial')
             and c.source_gone_at is null and c.data_quality_flag is null),
           c.id
  limit 1
  for share;

  if found then
    select * into a
    from public.cds_artifacts s
    where s.document_id = d.id and s.kind = 'source'
    order by s.created_at desc, s.id desc
    limit 1;

    v_slot := d.sub_institutional is null and d.cds_year = p_cds_year;
    v_down := d.removed_at is not null or d.participation_status in ('withdrawn', 'verified_absent');
    -- A half-written row (no hash, no source row, or the two disagree) is held, never completed here.
    v_whole := coalesce(d.source_sha256 = a.sha256, false) and nullif(a.storage_path, '') is not null
               and d.participation_status in ('published', 'verified_partial');
    v_flagged := d.source_gone_at is not null or d.data_quality_flag is not null;
    -- A merged package is identified by its parts: the merged bytes depend on the PDF library version.
    -- HTML assembly can also remove content. The same bundle hash
    -- cannot prove two sets of originals were the same.
    v_same := v_whole
      and part_hashes = jsonb_path_query_array(coalesce(a.notes, '{}'::jsonb), '$.source_package.parts[*].sha256')
      and (part_hashes <> '[]'::jsonb or a.sha256 = p_sha256);

    v_reason := case
      when v_down then 'taken_down'
      when not v_whole then 'incomplete_history'
      when v_flagged then 'flagged'
      when not v_slot then 'same_year_elsewhere'
      when v_same
           and not coalesce(d.source_provenance = p_source_provenance
                            and lower(substring(d.source_url from '^[A-Za-z][A-Za-z0-9+.-]*://[^/?#]+')) = v_origin, false)
        then 'different_origin'
      when v_same then null
      else 'different_bytes' end;

    -- Only a clean document, served from the same origin with the same provenance, is "unchanged".
    if v_reason is null then
      return jsonb_build_object('action', 'unchanged', 'document_id', d.id, 'cds_year', d.cds_year,
        'source_sha256', a.sha256, 'storage_path', a.storage_path, 'source_url', d.source_url);
    end if;
  else
    -- Reserve before Storage. A crash leaves a visible pending item. Never
    -- time it out or treat another slot's digest as a new discovery.
    select * into pending from public.source_arrival_holds
    where (reason = 'pending_upload' and school_id = p_school_id and cds_year = p_cds_year)
      or ((reason in ('pending_upload', 'review_required') or document_id is not null)
        and (incoming_sha256 = any(incoming) or incoming_parts ?| incoming))
      -- The whole input only: one known original must not hold back the others in its package.
      or (reason = 'known_digest' and incoming_sha256 = p_sha256 and incoming_parts = part_hashes)
    -- A reservation outranks a later hold, so an upload in progress can finish.
    order by reason = 'pending_upload' desc, id limit 1;
    if exists (select from public.cds_documents where source_sha256 = any(incoming))
       or exists (select from public.cds_artifacts where kind in ('source','source_part') and sha256 = any(incoming))
       or exists (select from public.cds_publish_events where source_sha256 = any(incoming)) then
      v_reason := 'known_digest';
    elsif not v_may_file then
      v_reason := 'review_required';
    elsif pending.id is null then
      if p_stored then
        raise exception 'record_source_arrival: missing preflight';
      end if;
      v_reason := 'pending_upload';
    elsif pending.reason <> 'pending_upload' or part_hashes is distinct from pending.incoming_parts
       or (pending.school_id, pending.cds_year, pending.incoming_sha256, pending.source_url,
           pending.source_provenance, pending.ext)
       is distinct from (p_school_id, p_cds_year, p_sha256, p_source_url, p_source_provenance, p_ext) then
      v_reason := 'competing_arrival';
    elsif not p_stored then
      return jsonb_build_object('action', 'fresh', 'storage_path', v_path);
    end if;
  end if;

  if v_reason is null then
    delete from public.source_arrival_holds where id = pending.id;

    insert into public.cds_documents (
      school_id, school_name, ipeds_id, cds_year, source_url, source_format, source_sha256, participation_status,
      discovered_at, last_verified_at, extraction_status, source_provenance, source_http_last_modified
    ) values (
      p_school_id, p_school_name, p_ipeds_id, p_cds_year, p_source_url, p_source_format, p_sha256, 'published',
      now(), now(), 'extraction_pending', p_source_provenance, p_http_last_modified
    ) returning * into d;

    insert into public.cds_artifacts (document_id, kind, producer, producer_version, storage_path, sha256, notes)
    values (d.id, 'source', p_producer, p_producer_version, v_path, p_sha256, coalesce(p_notes, '{}'::jsonb));

    insert into public.cds_artifacts (document_id, kind, producer, producer_version, storage_path, sha256, notes)
    select d.id, 'source_part', p_producer, p_producer_version, x ->> 'storage_path', x ->> 'sha256', x -> 'notes'
    from jsonb_array_elements(coalesce(p_parts, '[]'::jsonb)) x;

    insert into public.cds_publish_events
      (school_id, document_id, cds_year, event_type, source_provenance, source_sha256)
    values (d.school_id, d.id, d.cds_year, 'inserted', d.source_provenance, p_sha256);

    return jsonb_build_object('action', 'inserted', 'document_id', d.id, 'cds_year', d.cds_year,
      'source_sha256', p_sha256, 'storage_path', v_path, 'source_url', p_source_url);
  end if;

  -- Only a competing arrival is held against another arrival. The others name the document's source, if any.
  v_prior := case when v_reason = 'competing_arrival' then pending.incoming_sha256
                  else coalesce(d.source_sha256, a.sha256) end;

  -- One row per input, address and prior source. A prior digest that returns as a new artifact is a new conflict.
  -- The advisory lock makes this look-then-insert safe, and nothing else writes this table.
  update public.source_arrival_holds h
  set last_seen_at = now(), bytes_stored = h.bytes_stored or p_stored
  where h.school_id = p_school_id and h.document_id is not distinct from d.id
    and h.cds_year = p_cds_year and h.incoming_sha256 = p_sha256 and h.reason = v_reason
    and h.source_provenance = p_source_provenance and h.source_url = p_source_url and h.incoming_parts = part_hashes
    and h.prior_sha256 is not distinct from v_prior and h.prior_artifact_id is not distinct from a.id
  returning h.id into v_hold;
  if v_hold is null then
    v_new := true;
    insert into public.source_arrival_holds (
      document_id, school_id, cds_year, reason, incoming_sha256, prior_sha256, prior_artifact_id,
      source_url, source_provenance, producer, ext, notes, bytes_stored
    ) values (
      d.id, p_school_id, p_cds_year, v_reason, p_sha256, v_prior, a.id,
      p_source_url, p_source_provenance, p_producer, p_ext, coalesce(p_notes, '{}'::jsonb), p_stored
    ) returning id into v_hold;
  end if;

  if v_reason = 'pending_upload' then
    return jsonb_build_object('action', 'fresh', 'storage_path', v_path);
  end if;
  return jsonb_build_object('action', 'held', 'reason', v_reason, 'hold_id', v_hold, 'new', v_new,
    'document_id', d.id, 'cds_year', p_cds_year, 'source_sha256', coalesce(d.source_sha256, a.sha256),
    'storage_path', a.storage_path, 'source_url', d.source_url);
end;
$$;

revoke all on function public.record_source_arrival(
  text, text, text, text, text, text, text, text, text, boolean, text, text, timestamptz, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_source_arrival(
  text, text, text, text, text, text, text, text, text, boolean, text, text, timestamptz, jsonb, jsonb)
  to service_role;

commit;
