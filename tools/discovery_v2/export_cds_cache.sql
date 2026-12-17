-- Export the CDS snapshot build_discovery_dataset.py reads (--cds-cache).
-- Read-only; one JSON object on stdout. How to run: README.md in this folder.
-- Every key is always present: an unreported value is JSON null, never absent.
begin transaction read only;
set local statement_timeout = '60s';

with latest as (  -- newest 2024+ whole-institution filing per IPEDS id
  select distinct on (ipeds_id) *
  from public.school_browser_rows
  where ipeds_id is not null and sub_institutional is null and year_start >= 2024
  order by ipeds_id, year_start desc, document_id desc
),
merit as (
  select distinct on (ipeds_id) *
  from public.school_merit_profile
  where ipeds_id is not null and merit_profile_quality in ('strong', 'partial')
  order by ipeds_id, year_start desc, document_id desc
),
campus as (  -- F.112 housing share; I-3 sections under 20 as a share of all size bands
  select l.ipeds_id, l.canonical_year,
         max(f.value_num) filter (where f.field_id = 'F.112') as housing,
         max(f.value_num) filter (where f.field_id = 'I.301') as size_2_9,
         max(f.value_num) filter (where f.field_id = 'I.302') as size_10_19,
         sum(f.value_num) filter (where f.field_id like 'I.30_' and f.field_id <= 'I.307') as sections
  from latest l
  join public.cds_fields f on f.document_id = l.document_id
  where f.field_id in ('F.112', 'I.301', 'I.302', 'I.303', 'I.304', 'I.305', 'I.306', 'I.307')
    and f.value_status = 'reported'
  group by l.ipeds_id, l.canonical_year
)
select json_build_object(
  'fetched_at_utc', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'directory', (select json_object_agg(ipeds_id, json_build_object('school_id', school_id, 'in_scope', in_scope))
                from public.institution_directory),
  'browser', (select json_object_agg(l.ipeds_id, json_build_object(
                 'canonical_year', l.canonical_year,
                 'school_id', l.school_id, 'document_id', l.document_id,
                 'source_sha256', d.source_sha256, 'latest_canonical_artifact_id', m.latest_canonical_artifact_id,
                 'participation_status', m.participation_status, 'removed_at', m.removed_at,
                 'data_quality_flag', m.data_quality_flag,
                 'acceptance_rate', l.acceptance_rate,
                 'sat_submit_rate', l.sat_submit_rate,
                 'sat_composite_p25', l.sat_composite_p25,
                 'sat_composite_p75', l.sat_composite_p75,
                 'yield_rate', l.yield_rate,
                 'retention_rate', l.retention_rate))
              from latest l
              join public.cds_manifest m on m.document_id = l.document_id and m.canonical_year = l.canonical_year
              join public.cds_documents d on d.id = l.document_id),
  'merit', (select json_object_agg(ipeds_id, json_build_object(
               'canonical_year', canonical_year,
               'merit_share', coalesce(non_need_aid_share_first_year_ft, non_need_aid_share_all_ft),
               'merit_avg', case when non_need_aid_share_first_year_ft is not null then avg_non_need_grant_first_year_ft
                                 when non_need_aid_share_all_ft is not null then avg_non_need_grant_all_ft end,
               'merit_basis', case when non_need_aid_share_first_year_ft is not null then 'first_year_ft'
                                   when non_need_aid_share_all_ft is not null then 'all_ft' end,
               'avg_international_aid', avg_international_aid))
            from merit),
  'cds', (select json_object_agg(ipeds_id, json_build_object(
             'canonical_year', canonical_year,
             'f112_all_housing_pct', case when housing <= 1 then housing * 100 else housing end,
             -- Null when either band is missing: a missing band is unknown, not zero,
             -- so adding only the reported one would understate the share.
             'small_class_lt20_pct', case when sections > 0 then 100.0 * (size_2_9 + size_10_19) / sections end))
          from campus)
);
commit;
