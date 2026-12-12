-- #712: cds_selected_extraction_result serves only extractions made from the source file the document holds now.
--
-- The view is the one from 20261113042000_overlay_serving_view.sql with one added condition in ranked_base; columns, order,
-- grants and security_invoker are unchanged. A document with no matching extraction has no row, as a pending one.
-- cds_manifest.latest_canonical_artifact_id is left as it is: it is a pointer, not values, and testing it there would read
-- the notes of every document on every catalog page.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- The rule itself, the same as tools/browser_backend/source_match.py and web/src/lib/source-match.ts, which run
-- the same cases (tools/browser_backend/fixtures/source_match_cases.json).
create or replace function public.cds_extraction_matches_source(
  p_document_id uuid,
  p_document_sha text,
  p_notes jsonb,
  p_created_at timestamptz
) returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(
    case
      when nullif(p_document_sha, '') is null then false
      -- two recorded hashes that disagree prove nothing
      when r.own <> r.nested then false
      -- nothing recorded: the source archived most recently at or before the extraction; every row tied at that
      -- instant must be the current file
      when coalesce(r.own, r.nested) is null then (
        select bool_and(coalesce(s.sha256 = p_document_sha, false))
        from public.cds_artifacts s
        where s.document_id = p_document_id
          and s.kind = 'source'
          and s.created_at = (
            select max(m.created_at) from public.cds_artifacts m
            where m.document_id = p_document_id and m.kind = 'source' and m.created_at <= p_created_at
          )
      )
      when coalesce(r.own, r.nested) = p_document_sha then true
      -- the worker's verified equivalence, naming both files
      else r.selection ->> 'reason' = 'flattened_reprint_same_data'
        and r.selection -> 'needs_review' = 'false'::jsonb
        and r.selection ->> 'chosen_sha256' = coalesce(r.own, r.nested)
        and r.selection ->> 'latest_sha256' = p_document_sha
    end,
    false
  )
  from (
    select
      nullif(p_notes ->> 'source_sha256', '') as own,
      nullif(p_notes -> 'source_artifact' ->> 'sha256', '') as nested,
      p_notes -> 'source_selection' as selection
  ) r
$$;

revoke all on function public.cds_extraction_matches_source(uuid, text, jsonb, timestamptz) from public;
grant execute on function public.cds_extraction_matches_source(uuid, text, jsonb, timestamptz)
  to anon, authenticated, service_role;

CREATE OR REPLACE VIEW public.cds_selected_extraction_result
WITH (security_invoker = true) AS
WITH serve AS (
  -- the served set, validated as a whole: any unknown class name serves nothing
  SELECT CASE
           WHEN c <@ ARRAY['numeric', 'choice', 'checkbox_box', 'checkbox_boxless', 'free_text', 'ocr_numeric']::text[]
             THEN c
           ELSE '{}'::text[]
         END AS classes
  FROM (SELECT COALESCE(public.cds_overlay_serve_classes(), '{}'::text[]) AS c) x
),
ranked_base AS (
  SELECT
    a.*,
    CASE a.producer
      WHEN 'tier1_xlsx' THEN 1
      WHEN 'tier2_acroform' THEN 2
      WHEN 'tier6_html' THEN 3
      WHEN 'tier4_docling' THEN 4
      ELSE 99
    END AS producer_rank,
    row_number() OVER (
      PARTITION BY a.document_id
      ORDER BY
        CASE a.producer
          WHEN 'tier1_xlsx' THEN 1
          WHEN 'tier2_acroform' THEN 2
          WHEN 'tier6_html' THEN 3
          WHEN 'tier4_docling' THEN 4
          ELSE 99
        END,
        a.created_at DESC,
        a.id DESC
    ) AS rn
  FROM public.cds_artifacts a
  WHERE a.kind = 'canonical'
    AND a.producer IN ('tier1_xlsx', 'tier2_acroform', 'tier6_html', 'tier4_docling')
    -- #712: only extractions of the document's current file are candidates. Filtered before ranking, so an older
    -- read of another file cannot outrank them.
    AND EXISTS (
      SELECT 1
      FROM public.cds_documents d
      WHERE d.id = a.document_id
        AND public.cds_extraction_matches_source(a.document_id, d.source_sha256, a.notes, a.created_at)
    )
)
SELECT
  b.document_id,
  b.id AS base_artifact_id,
  b.producer AS base_producer,
  b.producer_version AS base_producer_version,
  b.schema_version AS base_schema_version,
  b.created_at AS base_created_at,
  CASE WHEN b.producer = 'tier4_docling' THEN f.id ELSE NULL END AS fallback_artifact_id,
  CASE WHEN b.producer = 'tier4_docling' THEN f.producer ELSE NULL END AS fallback_producer,
  CASE WHEN b.producer = 'tier4_docling' THEN f.producer_version ELSE NULL END AS fallback_producer_version,
  CASE WHEN b.producer = 'tier4_docling' THEN f.created_at ELSE NULL END AS fallback_created_at,
  CASE
    WHEN b.producer = 'tier4_docling' AND f.id IS NOT NULL
      THEN COALESCE(f.notes -> 'values', '{}'::jsonb) || COALESCE(b.notes -> 'values', '{}'::jsonb)
    ELSE COALESCE(b.notes -> 'values', '{}'::jsonb)
  END
  || COALESCE(ov.served_values, '{}'::jsonb) AS selected_values
FROM ranked_base b
CROSS JOIN serve sv
LEFT JOIN LATERAL (
  SELECT a.*
  FROM public.cds_artifacts a
  WHERE a.document_id = b.document_id
    AND a.kind = 'cleaned'
    AND a.producer = 'tier4_llm_fallback'
    AND b.producer = 'tier4_docling'
    AND (
      (
        a.notes ? 'base_artifact_id'
        AND a.notes ->> 'base_artifact_id' = b.id::text
        AND COALESCE(a.notes ->> 'base_producer_version', b.producer_version, '') =
            COALESCE(b.producer_version, '')
      )
      OR (
        NOT (a.notes ? 'base_artifact_id')
        AND a.notes ? 'markdown_sha256'
        AND b.notes ? 'markdown'
        AND a.notes ->> 'markdown_sha256' =
            encode(extensions.digest(convert_to(b.notes ->> 'markdown', 'UTF8'), 'sha256'), 'hex')
        AND COALESCE(a.notes ->> 'cleaner_version', '') =
            COALESCE(b.producer_version, '')
      )
    )
  ORDER BY a.created_at DESC, a.id DESC
  LIMIT 1
) f ON true
LEFT JOIN LATERAL (
  -- the base values the overlay merges over: fallback || Tier 4 base (the same expression as the column below)
  SELECT CASE
    WHEN b.producer = 'tier4_docling' AND f.id IS NOT NULL
      THEN COALESCE(f.notes -> 'values', '{}'::jsonb) || COALESCE(b.notes -> 'values', '{}'::jsonb)
    ELSE COALESCE(b.notes -> 'values', '{}'::jsonb)
  END AS vals
) bm ON true
LEFT JOIN LATERAL (
  -- served overlay values: newest overlay with a strictly equal source sha and schema version, not held, Tier 4 base only
  SELECT
    CASE WHEN jsonb_typeof(o.notes -> 'values') = 'object' THEN COALESCE(
      (
        SELECT jsonb_object_agg(e.key, e.value)
        FROM jsonb_each(o.notes -> 'values') AS e
        CROSS JOIN LATERAL (
          SELECT
            -- Lane 2 evidence, in any spelling of the number two: lane 2, 2.0 or "2", or such a 2 inside derived_lanes
            CASE
              WHEN jsonb_typeof(e.value -> 'lane') = 'number' THEN (e.value ->> 'lane')::numeric = 2
              WHEN jsonb_typeof(e.value -> 'lane') = 'string' AND (e.value ->> 'lane') ~ '^\s*[0-9]+(\.[0-9]+)?\s*$'
                THEN btrim(e.value ->> 'lane')::numeric = 2
              ELSE false
            END AS lane_two,
            EXISTS (
              SELECT 1
              FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(e.value -> 'derived_lanes') = 'array' THEN e.value -> 'derived_lanes' ELSE '[]'::jsonb END
              ) AS d(lane)
              WHERE CASE
                WHEN jsonb_typeof(d.lane) = 'number' THEN (d.lane #>> '{}')::numeric = 2
                WHEN jsonb_typeof(d.lane) = 'string' AND (d.lane #>> '{}') ~ '^\s*[0-9]+(\.[0-9]+)?\s*$'
                  THEN btrim(d.lane #>> '{}')::numeric = 2
                ELSE false
              END
            ) AS derived_two,
            -- a derived total's Lane 2 inputs: a non-empty list of only "vector"
            (
              jsonb_typeof(e.value -> 'input_page_kinds') = 'array'
              AND jsonb_array_length(e.value -> 'input_page_kinds') > 0
              AND NOT EXISTS (
                SELECT 1 FROM jsonb_array_elements(e.value -> 'input_page_kinds') AS k(kind)
                WHERE k.kind IS DISTINCT FROM '"vector"'::jsonb
              )
            ) AS inputs_all_vector
        ) AS f
        CROSS JOIN LATERAL (
          -- zero never replaces a positive base value: the overlay and base values as numbers ($, %, commas stripped)
          SELECT
            CASE WHEN x.ov ~ '^[+-]?[0-9]+(\.[0-9]+)?$' THEN x.ov::numeric END AS ov_num,
            CASE WHEN x.bs ~ '^[+-]?[0-9]+(\.[0-9]+)?$' THEN x.bs::numeric END AS base_num
          FROM (
            SELECT
              btrim(regexp_replace(COALESCE(NULLIF(btrim(e.value ->> 'value_decoded'), ''), NULLIF(btrim(e.value ->> 'value'), ''), ''), '[,$%]', '', 'g')) AS ov,
              btrim(regexp_replace(COALESCE(NULLIF(btrim(bm.vals -> e.key ->> 'value_decoded'), ''), NULLIF(btrim(bm.vals -> e.key ->> 'value'), ''), ''), '[,$%]', '', 'g')) AS bs
          ) AS x
        ) AS z
        WHERE e.value ->> 'emission_class' = ANY (sv.classes)
          AND NOT COALESCE(z.ov_num = 0 AND z.base_num <> 0, false)
          AND COALESCE(NULLIF(btrim(e.value ->> 'value_decoded'), ''), NULLIF(btrim(e.value ->> 'value'), '')) IS NOT NULL
          AND CASE
            -- OCR is served only with Lane 2 evidence and every Lane 2 input on a vector page; a missing page kind is not served
            WHEN e.value ->> 'emission_class' = 'ocr_numeric' THEN
              (f.lane_two OR f.derived_two)
              AND CASE WHEN f.lane_two THEN e.value ->> 'page_kind' = 'vector' ELSE f.inputs_all_vector END
            ELSE NOT (f.lane_two OR f.derived_two)
          END
      ),
      '{}'::jsonb
    ) ELSE '{}'::jsonb END AS served_values
  FROM (
    SELECT a.*
    FROM public.cds_artifacts a
    WHERE a.document_id = b.document_id
      AND a.kind = 'cleaned'
      AND a.producer = 'tier2_template_overlay'
      AND b.producer = 'tier4_docling'
      AND cardinality(sv.classes) > 0
      AND NULLIF(b.schema_version, '') IS NOT NULL
      AND NULLIF(a.schema_version, '') IS NOT NULL
      AND a.schema_version = b.schema_version
      AND COALESCE(NULLIF(b.notes ->> 'source_sha256', ''), NULLIF(b.notes -> 'source_artifact' ->> 'sha256', '')) IS NOT NULL
      AND NULLIF(a.notes ->> 'source_sha256', '') =
          COALESCE(NULLIF(b.notes ->> 'source_sha256', ''), NULLIF(b.notes -> 'source_artifact' ->> 'sha256', ''))
      AND (a.notes -> 'held') = 'false'::jsonb
    ORDER BY a.created_at DESC, a.id DESC
    LIMIT 1
  ) o
) ov ON true
WHERE b.rn = 1;

COMMENT ON VIEW public.cds_selected_extraction_result IS
  'One selected extraction result per document. Chooses canonical producer precedence tier1_xlsx > tier2_acroform > tier6_html > tier4_docling, then overlays tier4_llm_fallback cleaned values only for Tier 4 base results when the fallback matches the selected base artifact id or legacy markdown hash + cleaner version, then the served tier2_template_overlay values (only a Tier 4 base with a recorded source sha and schema version equal to the overlay''s, an overlay that is not held, classes in cds_overlay_serve_classes(), OCR only from vector pages). JSONB merge order: overlay over deterministic base over fallback.';

do $$
begin
  if position('cds_extraction_matches_source' in pg_get_viewdef('public.cds_selected_extraction_result'::regclass)) = 0 then
    raise exception 'cds_selected_extraction_result does not check the source file';
  end if;
end
$$;

commit;
