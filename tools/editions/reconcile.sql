-- Read-only. Use the fixed intake boundary. Never recreate events from this list.
-- psql -v since=... -f tools/editions/reconcile.sql
-- Collapse re-verification of identical bytes but preserve A -> B -> A.
with ordered as (
  select document_id, id, created_at, sha256,
         lag(sha256) over (partition by document_id order by created_at, id) as previous,
         min(sha256) over (partition by document_id, created_at) is distinct from
         max(sha256) over (partition by document_id, created_at) as simultaneous
  from public.cds_artifacts where kind = 'source'
), revisions as (
  select *, lead(created_at) over (partition by document_id order by created_at, id) as next_at
  from ordered where previous is distinct from sha256 or sha256 is null
), pairs as (
  select coalesce(a.document_id, e.document_id) as document_id, a.id as artifact_id,
         a.created_at, a.next_at, a.simultaneous, e.id as event_id, e.occurred_at,
         e.school_id, e.cds_year, e.source_provenance,
         count(e.id) over (partition by a.id) as events
  from revisions a full join public.cds_publish_events e
    on e.document_id = a.document_id and e.source_sha256 = a.sha256
   and e.occurred_at >= a.created_at and (a.next_at is null or e.occurred_at < a.next_at)
), checks as (
  select p.document_id, p.artifact_id, p.event_id,
    case when p.simultaneous then 'ambiguous_order'
         when p.event_id is null then 'missing_event'
         when p.artifact_id is null then 'unmatched_event'
         when p.events > 1 then 'repeated_event'
         when (p.school_id,p.cds_year) is distinct from (d.school_id,d.cds_year)
           or (p.next_at is null and p.source_provenance is distinct from d.source_provenance)
           then 'identity_conflict'
    end as reason
  from pairs p left join public.cds_documents d on d.id = p.document_id
  where greatest(p.created_at,p.occurred_at) >= :'since'::timestamptz
)
select document_id, artifact_id, event_id, reason from checks where reason is not null
union all
select d.id, null, null, 'missing_current_source'
from public.cds_documents d
where d.participation_status in ('published','verified_partial')
  and d.removed_at is null and d.source_gone_at is null
  and greatest(d.discovered_at,d.last_verified_at) >= :'since'::timestamptz
  and not exists (select from revisions a where a.document_id = d.id
                  and a.sha256 = d.source_sha256 and a.next_at is null);
