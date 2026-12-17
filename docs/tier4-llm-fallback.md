# Historical Tier 4 repairs

The PRD 006 writer, benchmark and inference helpers were retired in December 2026. The original design and measurements remain in Git. Do not regenerate these repairs when rebuilding a product. Preserve the canonical artifact, the compatible repair, their evidence and their digests.

## Read contract

1. Choose the selected deterministic base artifact by producer precedence.
2. If the base producer is not `tier4_docling`, do not merge LLM fallback.
3. If the base producer is `tier4_docling`, merge only a fallback artifact
   compatible with that exact base:
   - preferred: `fallback.notes.base_artifact_id == base.id`
   - legacy: `fallback.notes.markdown_sha256 == sha256(base.notes.markdown)`
     and `fallback.notes.cleaner_version == base.producer_version`
4. If no compatible fallback exists, expose cleaner-only values.

This matters after a Docling/cleaner re-drain. A fallback generated from old
markdown may still be the newest `tier4_llm_fallback` row for that document,
but it is no longer evidence-compatible with the selected base artifact. It
must not be overlaid onto v0.3 values.

Implementation surfaces that must share this rule:

- `public.cds_selected_extraction_result`
- `tools/browser_backend/project_browser_data.py`
- `web/src/lib/queries.ts::fetchExtract`
