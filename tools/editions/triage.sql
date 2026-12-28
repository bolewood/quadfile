-- Read-only. Orders open source_arrival_holds for a person. Never clears, files or releases one.
-- RUN_ID is an archive_queue.enqueued_run_id. psql -v run="$RUN_ID" -f tools/editions/triage.sql
-- A repeat differs only by path on one origin. Every open hold id appears once, in hold_id or repeat_ids.
with holds as (
  select min(id) as hold_id, array_agg(id order by id) as ids, document_id, school_id, cds_year, reason,
         incoming_sha256 as sha, incoming_parts as parts, prior_sha256, prior_artifact_id, source_provenance,
         origin, parts_missing, min(first_seen_at) as first_seen_at, max(last_seen_at) as last_seen_at
  from (select h.*, coalesce(lower(substring(source_url from '^[A-Za-z][A-Za-z0-9+.-]*://[^/?#]+')), source_url) as origin,
               notes ? 'source_package' and (incoming_parts = '[]' or jsonb_array_length(incoming_parts)
                 <> jsonb_array_length(jsonb_path_query_array(notes, '$.source_package.parts[*]'))) as parts_missing
        from public.source_arrival_holds h) h
  group by document_id, school_id, cds_year, reason, incoming_sha256, incoming_parts, prior_sha256,
           prior_artifact_id, source_provenance, origin, parts_missing
), digests as (
  select hold_id, sha from holds union select hold_id, jsonb_array_elements_text(parts) from holds
), shared as (
  select distinct x.hold_id, y.hold_id as other from digests x join digests y using (sha) where x.hold_id <> y.hold_id
), known as (
  select id as document_id, source_sha256 as sha from public.cds_documents
  union select document_id, sha256 from public.cds_artifacts where kind in ('source','source_part')
  union select document_id, source_sha256 from public.cds_publish_events
), related as (  -- Every filing the held file could belong to or already came from.
  select hold_id, document_id from holds where document_id is not null
  union select h.hold_id, d.id from holds h join public.cds_documents d
    on d.school_id = h.school_id and h.cds_year in (d.cds_year, d.detected_year)
  union select x.hold_id, k.document_id from digests x join known k using (sha)
  union select s.hold_id, o.document_id from shared s join holds o on o.hold_id = s.other
    where o.document_id is not null
), queue as (
  select school_id, status from public.archive_queue where enqueued_run_id = :'run'::uuid
), facts as (
  select h.*, d.id as target_id, d.school_id as target_school, d.cds_year as target_year, d.sub_institutional,
    d.detected_year, coalesce(d.source_sha256, a.sha256) as current_sha, a.id as artifact_id, r.*,
    coalesce(d.source_sha256 = a.sha256, false) as paired,
    coalesce(d.source_sha256 = a.sha256 and a.storage_path <> '', false)
      and d.participation_status in ('published','verified_partial') as whole,
    case when d.id is null then 'no_current' when d.source_provenance = h.source_provenance then 'same'
         else 'changed' end as provenance,
    case when d.id is null then 'no_current' when c.origin is null or h.origin !~ '^[a-z][a-z0-9+.-]*://[^/?#]+' then 'unknown'
         when c.origin = h.origin then 'same' else 'changed' end as origin_check,
    case when d.id is null then case when h.parts_missing then 'missing' else 'no_current' end
         when h.parts_missing or c.missing then 'missing'
         when (h.parts = '[]') <> (c.parts = '[]') then 'changed'
         when h.parts = '[]' then 'none'
         when h.parts = c.parts then 'same'
         when (select array_agg(p order by p) from jsonb_array_elements_text(h.parts) p)
            = (select array_agg(p order by p) from jsonb_array_elements_text(c.parts) p) then 'reordered'
         else 'changed' end as parts_check,
    exists (select from public.cds_artifacts t where t.document_id = d.id and t.kind = 'source'
            and t.created_at = a.created_at and t.sha256 is distinct from a.sha256) as tied,
    exists (select from public.source_arrival_holds p where p.incoming_sha256 = h.prior_sha256
            and p.reason <> 'competing_arrival' and p.id <> all(h.ids)) as competitor_open,
    exists (select from shared s join holds o on o.hold_id = s.other where s.hold_id = h.hold_id
            and (o.school_id, o.cds_year) <> (h.school_id, h.cds_year)) as held_elsewhere,
    -- Equal originals are one input even when the merged bytes differ.
    exists (select from holds o where (o.school_id, o.cds_year) = (h.school_id, h.cds_year)
            and (o.parts <> h.parts or (h.parts = '[]' and o.sha <> h.sha))) as rival,
    array(select o.hold_id from holds o where o.hold_id <> h.hold_id
          and ((o.school_id, o.cds_year) = (h.school_id, h.cds_year)
            or exists (select from shared s where s.hold_id = h.hold_id and s.other = o.hold_id))
          order by 1) as related_ids
  from holds h
  left join public.cds_documents d on d.id = h.document_id or (h.document_id is null
    and d.sub_institutional is null and (d.school_id, d.cds_year) = (h.school_id, h.cds_year))
  left join lateral (select * from public.cds_artifacts s where s.document_id = d.id and s.kind = 'source'
    order by s.created_at desc, s.id desc limit 1) a on true
  cross join lateral (select lower(substring(d.source_url from '^[A-Za-z][A-Za-z0-9+.-]*://[^/?#]+')) as origin,
    jsonb_path_query_array(coalesce(a.notes, '{}'), '$.source_package.parts[*].sha256') as parts) c0
  cross join lateral (select c0.*, coalesce(a.notes ? 'source_package' and (c0.parts = '[]'
    or jsonb_array_length(c0.parts)
       <> jsonb_array_length(jsonb_path_query_array(a.notes, '$.source_package.parts[*]'))), false)
    -- Each listed original needs its own stored row. Rows filed with a source that lists none are ambiguous.
    or exists (select jsonb_array_elements_text(c0.parts) except all
               select s.sha256 from public.cds_artifacts s where s.document_id = d.id and s.kind = 'source_part'
                 and s.created_at >= a.created_at)
    or (c0.parts = '[]' and exists (select from public.cds_artifacts s where s.document_id = d.id
        and s.kind = 'source_part' and s.created_at >= a.created_at)) as missing) c
  cross join lateral (select
    coalesce(bool_or(x.removed_at is not null or x.participation_status in ('withdrawn','verified_absent')), false) as down,
    coalesce(bool_or(x.source_gone_at is not null or x.data_quality_flag is not null), false) as flagged,
    count(*) filter (where x.id is distinct from d.id) as other_filings
    from related l join public.cds_documents x on x.id = l.document_id where l.hold_id = h.hold_id) r
), compared as (
  select f.*, case when target_id is null then 'no_current'
      when not paired or tied or parts_check = 'missing' then 'unknown'
      -- A difference shows whatever the filing's status. Only a complete record can prove a match.
      when parts_check = 'same' or (parts_check = 'none' and sha = current_sha)
        then case when whole then 'same' else 'unknown' end
      else 'changed' end as input,
    case when document_id is not null then
           case when target_school <> school_id or prior_sha256 is distinct from current_sha
                  or prior_artifact_id is distinct from artifact_id
                  or (reason in ('different_bytes','different_origin')
                      and (target_year <> cds_year or sub_institutional is not null)) then 'drifted' else 'same' end
         when target_id is not null or (reason = 'competing_arrival' and not competitor_open) then 'drifted'
         when reason = 'competing_arrival' then 'same' else 'not_recorded' end as prior
  from facts f
)
select c.hold_id, k.priority, k.concerns, k.next_check, c.reason as held_as, c.prior, c.input,
       c.parts_check as parts, c.origin_check as origin, c.provenance,
       coalesce(q.status, case when exists (select from queue) then 'not_in_run' else 'run_not_found' end) as queue_status,
       c.ids[2:] as repeat_ids, c.related_ids, c.first_seen_at, c.last_seen_at, 'unresolved' as disposition
from compared c left join queue q on q.school_id = c.school_id
cross join lateral (
  select min(v.priority) as priority, array_agg(v.concern order by v.priority) as concerns,
         (array_agg(v.next_check order by v.priority))[1] as next_check
  from (values
    (1, 'taken_down', c.reason = 'taken_down' or c.down,
     'Stop. Check the takedown or restoration record. Do not fetch.'),
    (2, 'quality_or_source_gone', c.reason = 'flagged' or c.flagged,
     'Review the flag or missing source first. A new file does not clear it.'),
    (3, 'prior_drift', c.prior = 'drifted',
     'Compare against the current filing. The recorded prior is out of date.'),
    (4, 'ambiguous_identity', c.reason in ('same_year_elsewhere','known_digest') or c.cds_year = 'unknown'
       or c.other_filings > 0 or c.held_elsewhere or c.sub_institutional is not null or c.tied
       or c.detected_year <> c.target_year,
     'Confirm school, campus and printed year from the document itself.'),
    (5, 'incomplete_record', c.reason = 'incomplete_history' or c.parts_check = 'missing'
       or c.origin_check = 'unknown' or (c.target_id is not null and not c.whole),
     'Find the missing source record or ordered parts. Do not fill gaps by hand.'),
    (6, 'pending_upload', c.reason = 'pending_upload',
     'Check for an active writer and the storage object. Age proves nothing.'),
    (7, 'competing_candidate', c.reason = 'competing_arrival' or c.rival,
     'Review all related holds together before choosing one.'),
    (8, 'changed_input', c.reason = 'different_bytes' or c.input = 'changed',
     'Decide whether the change is a correction, another report or a wrong file.'),
    (9, 'changed_origin', c.reason = 'different_origin' or 'changed' in (c.origin_check, c.provenance),
     'Confirm the publisher and permission for the new origin or provenance.'),
    (10, 'needs_review', c.reason not in ('pending_upload','competing_arrival','known_digest','different_bytes',
       'same_year_elsewhere','taken_down','incomplete_history','flagged','different_origin'),
     'Confirm the file is the named school and year before any filing request.')
  ) v(priority, concern, applies, next_check) where v.applies
) k
order by k.priority, c.first_seen_at, c.hold_id;
