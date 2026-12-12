-- #712: 31 live documents never had cds_documents.source_sha256 recorded, so a
-- rule that requires an extraction to have read the current file finds nothing
-- to match. Fill the column from the latest source artifact.
--
-- A row is filled only if all of these hold:
--   * its source_sha256 is NULL and it is not removed;
--   * every canonical extraction is matched to one and the same file: the hash
--     it records in notes, or, for the many that record none, the source
--     artifact archived most recently when it was written (an inference from
--     timestamps, not a recorded provenance);
--   * nothing is ambiguous: two recorded hashes that disagree, or two different
--     files archived at the same instant, leave the row unmatched;
--   * that file is the latest source artifact's;
--   * the (document, file) pair is one of the 31 reviewed in the dry run.
-- The only rows skipped are ones already holding the reviewed hash. Anything
-- else aborts the migration: some but not all of the 31 present, a reviewed row
-- that holds another hash, was removed, or no longer qualifies, or an update
-- count other than the number that qualify. A database without any of these
-- documents (a fresh reset) is left unchanged.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

create temporary table reviewed (document_id uuid primary key, sha256 text not null) on commit drop;

insert into reviewed (document_id, sha256) values
  ('86a1a989-24ff-42d4-bc3d-31b59b8a08c1', 'be26df0d7944b06b3e01f3c827536134fdbe93ec7dd9c27df1131737174e4148'), -- fordham-university 2011-12
  ('0eab47e6-0f52-4989-b97a-c05b413c49ac', '7cc6c17d26ae79db38e30cc172901ae6a6ccad522efccd463dbff5e903b51b29'), -- fordham-university 2012-13
  ('034ff03d-9e41-43bf-b88c-0a05e7dff82c', 'd1889e40ab9ab7e1f7e7a2d2adc083b20738d6bc166e0952fd101b3ef7aa3ceb'), -- fordham-university 2013-14
  ('7cd8368a-abfa-4a1d-8319-c53026858d13', '7d8922b64c74e189913f51328abd3d21609883790a2248effef0aa9645894363'), -- fordham-university 2014-15
  ('5a5c499d-321d-4a8a-83bb-214b5f71f4c9', '283c77fde31d3452d4c491fc0c3402c73769fa42405dd7646c0858a208abac59'), -- fordham-university 2015-16
  ('2fd9aefe-731a-44de-b8f8-c0ca4a748b3c', 'fff3b837d31918e6e53a601db4c6c8b4bdb3f34e4a07ccef93bb097aac09cee8'), -- fordham-university 2016-17
  ('21383cf6-3097-430d-aef3-f6d5421e3f52', '3ab3329741b9e93d54c9c14372b6074d14c7f2072593f2fc316133cad5a3288b'), -- fordham-university 2017-18
  ('04362501-e88e-48c8-af28-17f04b1b6e67', '0bd4d565545a7b532660451583b4b71b76cbea41e98f620b7b8f1b84ead17184'), -- fordham-university 2018-19
  ('c5626a1a-f1d8-405d-89a1-cf907ecfe1bc', '73cf9835ef030ac357d8b4d86a6704059a68357a4847067030b118f1ce4a07d4'), -- fordham-university 2019-20
  ('2086f3ff-2f4f-49c6-b65e-c947cc0b877b', 'fbff7d3be331c60cf1a03587d8ed810315f745267cfad3d3a936500be32de476'), -- nyu 2025-26
  ('0936dc34-2477-468d-a50d-2c1640c2a9a8', 'e9e0e1a8da6a4ee65f2c35a4e410aa1d77dfc45fd7e2ca30945ca78a9920fe57'), -- uf 1997-98
  ('9908c8ca-0923-4750-ba02-6c4cfc44c4af', '365534505ab798b881063ee2b5deff66369496e6a03fdcc0bf4e16b1f12e5e6a'), -- university-of-notre-dame 2007-08
  ('3e0fc9da-89e4-4778-ba8b-c5517ea553be', '3f70ef80bc48c5d1d0785abe27c61e678271c79b8b9beb155cdc683298dd8bec'), -- university-of-notre-dame 2008-09
  ('59d16717-9a18-46c0-bbd5-c55dc2f50d47', '415899ecb6fe68480bd8252952b573206d9fa3c6de5eaf571c1dad75eaedad1d'), -- university-of-notre-dame 2009-10
  ('55ba631a-05ec-4375-a69a-8f6edc33d8ab', 'cab6621cb8b5aec2f2c82f7d20742b48b9566082909bfd554b88503247553f33'), -- university-of-notre-dame 2010-11
  ('8e5c4f73-a7c5-43ad-8d5b-8b4b8938cdba', '01a8859b0f4c6e9af79c28d14faf51d12622b2101581d2d1aa63df975aa35fa6'), -- university-of-notre-dame 2011-12
  ('ceef26ae-7cbd-4e67-bf2c-3ad86ce6d3ca', '5cd634d55d5853b716217544ab45b7ed3c008dc12ae7ada5764874b4a6235a77'), -- university-of-notre-dame 2012-13
  ('a45d542e-7d4f-4573-937e-acaba9072bf5', '4de31d59485ee4a84c33a69a69fd93aa2521704ebad9c0d9a4564968dff3dfe4'), -- university-of-notre-dame 2013-14
  ('86efc2a9-f365-4673-9476-7916d3a221d0', '0c623c1c5d26c945537eaf1e3abdfb409e174b0527a813cf8569bca3207cf34e'), -- university-of-notre-dame 2014-15
  ('36b2c6f7-1a86-4d44-a8bb-e4464497f8b2', '1f547a2cd78b626faa9e12f0eea774260dcf4a528db809bf53e9d77f5a8931b8'), -- university-of-notre-dame 2015-16
  ('d2a16fc4-b10d-41cc-a4d4-89d6b338ad81', '15f9053cfc9d8d53bbfa775ae8f07393c08cb487a748e32e6ce001c37e249974'), -- university-of-notre-dame 2016-17
  ('03f0f123-8148-4aff-a263-35a4995ec004', '7f2ecd9079bb7198ce9d88a4701b0c7b96366989f4bd3dadd0720350eaa67fe0'), -- university-of-notre-dame 2017-18
  ('95f41ff1-ed15-481e-920d-cbc2ff179bc8', 'c5d636005602b9d4e00daf8f43f0271d6510f2e2f4b0026d180ce0a4fe363b82'), -- university-of-notre-dame 2018-19
  ('61a734da-ded9-43c3-a698-efadbc2155d0', '68de20024dbbf0944c75893c1d657193f4a77c7525945fc8be03055422214505'), -- university-of-notre-dame 2019-20
  ('136563fb-f0f4-4278-bc62-84d54a90e478', '72fa4b701b1fb8801ee262e6aa921720518d9c161d65e41130e71b0b7beed300'), -- university-of-notre-dame 2020-21
  ('4cf74437-e657-49ab-abd9-76655bdb6ec9', '19dc32a92e1c8dcfd8d2c7c5590cb051814750990ce8b8b87a5375165b408dd2'), -- university-of-notre-dame 2021-22
  ('62519652-1823-4cb3-9f1e-3056f501b771', '6afe936f5bffbac04950a386827822375715d7e5ac7e40cd882c2d364bd16f43'), -- university-of-notre-dame 2022-23
  ('17f1b978-66fe-4165-bd48-9c10ab2e1204', 'd069323d1aa7895ec374a7c24c7f169c9d08835d3e75b5a550685340ada7d70c'), -- university-of-notre-dame 2023-24
  ('1880d323-8a61-4069-88ce-bf0121a319ac', 'a36d5604e870a414e58445f02658aed4dbc1c343813d31b9ed34cb52db574db4'), -- university-of-notre-dame 2024-25
  ('a922b2dd-a6f8-4dbf-91e4-4e24c64aef2d', '8cc4d7972006ee3d6941fc89336a8cba4662437529290d9a5e6e2641b6602d1f'), -- university-of-notre-dame 2025-26
  ('4832aa60-0f36-493e-b94f-5d2ce1409f0e', 'a650fb1af80a687cc48dcae75b8d8e4a8f525fd1cd997e08a7c1f99ad60f912d'); -- university-of-oregon 2025-26

do $$
declare
  present integer;
  expected integer;
  qualifying integer;
  updated integer;
  unexpected text;
  stale text;
begin
  -- Hold the reviewed rows so the check and the update see the same state.
  perform 1
    from public.cds_documents d
    join reviewed r on r.document_id = d.id
   order by d.id
     for update of d;

  select count(*) into expected from reviewed;
  select count(*) into present
    from public.cds_documents d
    join reviewed r on r.document_id = d.id;
  if present not in (0, expected) then
    raise exception 'source_sha256 backfill: % of % reviewed documents exist', present, expected;
  end if;

  select string_agg(concat_ws(' ', d.school_id, d.cds_year, d.id,
                    case when d.source_sha256 is null then '(removed)' else '(holds another hash)' end),
                    ', ' order by d.school_id, d.cds_year, d.id)
    into unexpected
    from public.cds_documents d
    join reviewed r on r.document_id = d.id
   where d.source_sha256 is distinct from r.sha256
     and (d.source_sha256 is not null or d.removed_at is not null);
  if unexpected is not null then
    raise exception 'source_sha256 backfill: reviewed documents changed since the review: %', unexpected;
  end if;

  create temporary table qualify on commit drop as
  with missing as (
    select d.id, r.sha256
    from public.cds_documents d
    join reviewed r on r.document_id = d.id
    where d.source_sha256 is null and d.removed_at is null
  ),
  -- Every source row tied at the newest instant must name one file.
  latest as (
    select s.document_id, min(s.sha256) as sha256
    from public.cds_artifacts s
    join missing m on m.id = s.document_id
    where s.kind = 'source'
      and s.created_at = (
        select max(x.created_at) from public.cds_artifacts x
        where x.document_id = s.document_id and x.kind = 'source'
      )
    group by s.document_id
    having count(distinct s.sha256) = 1 and count(s.sha256) = count(*)
  ),
  read_by as (
    select a.document_id,
           case
             -- two recorded hashes that disagree prove nothing
             when recorded.own <> recorded.nested then null
             when coalesce(recorded.own, recorded.nested) is not null then coalesce(recorded.own, recorded.nested)
             else (
               select case when count(distinct s.sha256) = 1 and count(s.sha256) = count(*) then min(s.sha256) end
               from public.cds_artifacts s
               where s.document_id = a.document_id and s.kind = 'source'
                 and s.created_at = (
                   select max(x.created_at) from public.cds_artifacts x
                   where x.document_id = a.document_id and x.kind = 'source' and x.created_at <= a.created_at
                 )
             )
           end as sha
    from public.cds_artifacts a
    join missing m on m.id = a.document_id
    cross join lateral (
      select nullif(a.notes ->> 'source_sha256', '') as own,
             nullif(a.notes -> 'source_artifact' ->> 'sha256', '') as nested
    ) recorded
    where a.kind = 'canonical'
  ),
  matched_canonicals as (
    select document_id, min(sha) as sha
    from read_by
    group by document_id
    having count(distinct sha) = 1 and count(sha) = count(*)
  )
  select m.id as document_id, m.sha256
    from missing m
    join latest l on l.document_id = m.id and l.sha256 = m.sha256
    join matched_canonicals c on c.document_id = m.id and c.sha = m.sha256;

  select string_agg(concat_ws(' ', d.school_id, d.cds_year, d.id), ', ' order by d.school_id, d.cds_year, d.id)
    into stale
    from public.cds_documents d
    join reviewed r on r.document_id = d.id
   where d.source_sha256 is null and d.removed_at is null
     and not exists (select 1 from qualify q where q.document_id = d.id);
  if stale is not null then
    raise exception 'source_sha256 backfill: reviewed documents no longer qualify: %', stale;
  end if;

  select count(*) into qualifying from qualify;

  update public.cds_documents d
     set source_sha256 = q.sha256
    from qualify q
   where d.id = q.document_id
     and d.source_sha256 is null;
  get diagnostics updated = row_count;

  if updated <> qualifying then
    raise exception 'source_sha256 backfill: updated % rows, expected %', updated, qualifying;
  end if;
  raise notice 'source_sha256 backfill: updated % of % reviewed documents', updated, (select count(*) from reviewed);
end
$$;

commit;
