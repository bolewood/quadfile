-- #712: some documents never had cds_documents.source_sha256 recorded, so the
-- serving rule (an extraction must have read the current file) finds nothing to
-- match. Fill it from the latest source artifact, only where the document's
-- canonical extractions prove the link: each one's source hash (recorded in
-- notes, or else the source current when it was written) names one and the same
-- file, and that file is the latest source artifact's. Anything else is left
-- NULL and listed in a notice for a person to look at.

begin;

with missing as (
  select d.id
  from public.cds_documents d
  where d.source_sha256 is null and d.removed_at is null
),
latest as (
  select distinct on (s.document_id) s.document_id, s.sha256
  from public.cds_artifacts s
  join missing m on m.id = s.document_id
  where s.kind = 'source'
  order by s.document_id, s.created_at desc, s.id desc
),
read_by as (
  select a.document_id,
         coalesce(
           nullif(a.notes ->> 'source_sha256', ''),
           nullif(a.notes -> 'source_artifact' ->> 'sha256', ''),
           (select s.sha256 from public.cds_artifacts s
             where s.document_id = a.document_id and s.kind = 'source' and s.created_at <= a.created_at
             order by s.created_at desc, s.id desc limit 1)
         ) as sha
  from public.cds_artifacts a
  join missing m on m.id = a.document_id
  where a.kind = 'canonical'
),
proven as (
  select document_id, min(sha) as sha
  from read_by
  group by document_id
  having count(distinct sha) = 1 and count(sha) = count(*)
)
update public.cds_documents d
   set source_sha256 = l.sha256
  from latest l
  join proven p on p.document_id = l.document_id and p.sha = l.sha256
 where d.id = l.document_id
   and d.source_sha256 is null;

do $$
declare
  left_over text;
begin
  select string_agg(d.school_id || ' ' || d.cds_year || ' ' || d.id, E'\n' order by d.school_id, d.cds_year)
    into left_over
    from public.cds_documents d
   where d.source_sha256 is null and d.removed_at is null
     and exists (select 1 from public.cds_artifacts a where a.document_id = d.id and a.kind = 'canonical');
  if left_over is not null then
    raise notice 'source_sha256 left NULL (no proven link):%', E'\n' || left_over;
  end if;
end
$$;

commit;
