// archive-upload — operator endpoint for uploading a CDS file directly
// from the operator's disk. Used when the public file is behind a WAF,
// an auth wall, a JS dropdown, or some other obstacle the resolver
// can't punch through. The operator downloads the PDF in their browser,
// runs tools/upload/upload.py, and we archive it with
// source_provenance='operator_manual' (or whatever the caller passes,
// within the allowlist).
//
// Auth: same pattern as archive-process — verify_jwt=true at the
// Supabase layer plus an in-handler service-role check. This is NOT
// the public upload pathway (see docs/backlog.md entry "Public CDS
// upload form"). That needs moderation, captcha, and trust-model
// design. This endpoint is operator-only and trusts the caller.
//
// A request with an x-html-admission header is a different caller, whose signature
// the database checks: see _shared/html_publisher.ts. Refused until an operator
// provisions it there.
//
// Request: multipart/form-data with fields:
//   school_id          (required) — schools.yaml slug
//   cds_year           (required) — 'YYYY-YY' (e.g., '2024-25')
//   file               (required) — the PDF/XLSX/DOCX bytes
//   source_url         (optional) — the URL the operator downloaded from,
//                                   for provenance logging
//   source_provenance  (optional) — default 'operator_manual'; must be in
//                                   the schema CHECK allowlist
//   school_name        (optional) — looked up from schools.yaml if missing
//
// Response: same shape as force_urls single-candidate — action +
// document_id + source_sha256 + storage_path.
//
// Semantics:
//   - Magic-byte validation: bytes must be PDF/XLSX/DOCX. HTML or
//     other content rejected with a 400.
//   - Dedup by sha256: if the existing row's artifact has the same
//     sha, return 'unchanged_verified' (no-op).
//   - Same-year replacement: if the (school, year) row exists with a
//     different sha, nothing is stored or replaced. The digest is pinned
//     as a private hold and the reply is 202 'held'. An operator replaces
//     a source through refresh_document_source.
//   - While HTML admission is on, a new HTML file is kept privately and the
//     reply is 202 'held' with reason html_pending. Nothing is published.
//   - Never auto-overwrites a school_direct row with an operator_manual
//     upload unless the caller asks. The "school wins" policy from
//     the mirror pipeline applies here too in reverse: the CALLER
//     decides provenance explicitly.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";

import {
  fileSourceArrival,
  resolveInsertIpedsId,
} from "../_shared/db.ts";
import { HTML_PENDING, HtmlRetentionError } from "../_shared/html_admission.ts";
import { handleHtmlAdmission } from "../_shared/html_publisher.ts";
import { rejectableHtmlSourceOutcome } from "../_shared/html_source_guard.ts";
import {
  MAX_SOURCE_BYTES,
  objectExists,
  sniffBytesForExt,
  uploadSource,
} from "../_shared/storage.ts";
import { canonicalSchoolId } from "../_shared/retired_aliases.ts";
import {
  fetchSchoolsYaml,
  resolveSchoolIpedsId,
  resolveSchoolName,
  UnknownSchoolError,
} from "../_shared/schools.ts";

const ALLOWED_PROVENANCE = new Set([
  "school_direct",
  "mirror_college_transitions",
  "operator_manual",
]);

// deno-lint-ignore no-explicit-any
type Client = SupabaseClient<any, any, any>;

Deno.serve(async (req: Request) => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return json({ error: "missing supabase env" }, 500);
  }

  if (req.method !== "POST") {
    return json({ error: "POST only" }, 405);
  }

  // The private admission worker. It signs each request and never reaches the
  // operator upload below, whatever its Authorization header says.
  if (req.headers.has("x-html-admission")) {
    return await handleHtmlAdmission(req, () => createClient(supabaseUrl, serviceRoleKey), {
      url: supabaseUrl,
      serviceRoleKey,
    });
  }

  const auth = req.headers.get("Authorization") ?? "";
  if (!isServiceRoleAuth(auth, serviceRoleKey)) {
    return json({ error: "unauthorized" }, 403);
  }

  // deno-lint-ignore no-explicit-any
  const supabase: Client = createClient<any, any, any>(supabaseUrl, serviceRoleKey);

  let form: FormData;
  try {
    form = await req.formData();
  } catch (e) {
    return json({ error: `multipart parse failed: ${(e as Error).message}` }, 400);
  }

  const rawSchoolId = form.get("school_id");
  const cdsYear = form.get("cds_year");
  const file = form.get("file");
  const sourceUrlInput = form.get("source_url");
  const provenanceInput = form.get("source_provenance");
  const schoolNameInput = form.get("school_name");

  if (typeof rawSchoolId !== "string" || !rawSchoolId) {
    return json({ error: "school_id required" }, 400);
  }
  // Retired legal-name slugs are hidden by the site; store the canonical id.
  const schoolId = canonicalSchoolId(rawSchoolId);
  if (typeof cdsYear !== "string" || !/^(\d{4}-\d{2}|unknown)$/.test(cdsYear)) {
    return json({ error: "cds_year required: YYYY-YY (e.g. 2024-25) or unknown" }, 400);
  }
  if (!(file instanceof File)) {
    return json({ error: "file field required (multipart)" }, 400);
  }
  const sourceUrl = typeof sourceUrlInput === "string" && sourceUrlInput.length > 0
    ? sourceUrlInput
    : `upload://${schoolId}/${cdsYear}/${file.name || "unknown"}`;
  const provenance = typeof provenanceInput === "string" && ALLOWED_PROVENANCE.has(provenanceInput)
    ? provenanceInput
    : "operator_manual";

  // Read bytes
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes.length === 0) {
    return json({ error: "empty file" }, 400);
  }
  if (bytes.length > MAX_SOURCE_BYTES) {
    return json({
      error: `file exceeds MAX_SOURCE_BYTES (${bytes.length} > ${MAX_SOURCE_BYTES})`,
    }, 413);
  }

  // Magic-byte check ONLY — not extForResponse. The upload path must
  // not trust content-type or URL suffix: content-type comes from the
  // client's multipart form (easily forged as application/pdf), and
  // sourceUrl is synthetic ('upload://...') or operator-supplied (they
  // could paste 'example.com/garbage.pdf' and we'd accept anything).
  // The bytes are the only source of truth. Reject if the first 4
  // bytes don't match PDF or ZIP (XLSX/DOCX).
  let ext: "pdf" | "xlsx" | "xls" | "xlsm" | "docx" | "html" | null = sniffBytesForExt(bytes);
  if (ext === "xls") {
    const fname = (file.name ?? "").toLowerCase();
    const ftype = (file.type ?? "").toLowerCase();
    if (!fname.endsWith(".xls") && !ftype.includes("ms-excel")) {
      ext = null;
    }
  } else if (ext === "xlsx" && (file.name ?? "").toLowerCase().endsWith(".xlsm")) {
    ext = "xlsm";
  }
  if (ext === "html") {
    const rejectOutcome = rejectableHtmlSourceOutcome(bytes, sourceUrl);
    if (rejectOutcome) {
      return json({
        error: `uploaded HTML rejected (${rejectOutcome}); only populated CDS HTML tables are accepted`,
        code: rejectOutcome,
      }, 400);
    }
  }
  if (!ext) {
    return json({
      error: "uploaded bytes do not match PDF/XLSX/XLS/XLSM/DOCX/HTML CDS magic. Content-type and filename are ignored; bytes must match.",
      content_type: file.type,
      size_bytes: bytes.length,
      first_bytes_hex: Array.from(bytes.slice(0, 8))
        .map((b) => b.toString(16).padStart(2, "0")).join(""),
    }, 400);
  }

  // sha256
  const hashBuf = await crypto.subtle.digest("SHA-256", bytes);
  const sha256 = Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  // Resolve school_name — fail-closed via resolveSchoolName(). Rejects
  // unknown school_ids instead of silently stuffing the slug into the
  // display column (the root cause of the 2026-04-20 dedup cleanup; see
  // docs/dedup-plan-20260420.md).
  let schoolName: string;
  try {
    schoolName = await resolveSchoolName(
      schoolId,
      typeof schoolNameInput === "string" ? schoolNameInput : null,
    );
  } catch (e) {
    if (e instanceof UnknownSchoolError) {
      logEvent({
        event: "upload_rejected_unknown_school",
        school_id: schoolId,
        suggestion: e.suggestion,
      });
      return json({
        error: e.message,
        code: e.code,
        suggestion: e.suggestion,
      }, 400);
    }
    throw e;
  }

  logEvent({
    event: "upload_received",
    school_id: schoolId,
    cds_year: cdsYear,
    sha256,
    size_bytes: bytes.length,
    ext,
    source_provenance: provenance,
  });

  // A new year is filed; bytes already held are confirmed; anything else is
  // held for review without being stored (202). See fileSourceArrival.
  let filed;
  try {
    filed = await fileSourceArrival(
      supabase,
      {
        school_id: schoolId,
        school_name: schoolName,
        cds_year: cdsYear,
        source_url: sourceUrl,
        source_sha256: sha256,
        ext,
        source_provenance: provenance,
      },
      async () =>
        await resolveInsertIpedsId(
          supabase,
          schoolId,
          await resolveSchoolIpedsId(schoolId),
          sourceUrl,
        ),
      (path) => ensureUploaded(supabase, path, bytes, ext),
      bytes,
    );
  } catch (e) {
    if (!(e instanceof HtmlRetentionError)) throw e;
    logEvent({ event: "html_retention_failed", school_id: schoolId, cds_year: cdsYear, error: e.message });
    return json({ error: `this HTML file is held but was not kept; upload it again (${e.message})` }, 503);
  }
  logEvent({
    event: `upload_${filed.action}`,
    school_id: schoolId,
    cds_year: cdsYear,
    document_id: filed.document_id,
  });
  if (filed.action === "held") {
    return json({
      action: "held",
      error: filed.reason === HTML_PENDING
        ? "this HTML file is kept privately until it is admitted; it was not filed"
        : "this file conflicts with one already held or arriving; it was not filed and needs review",
      reason: filed.reason,
      hold_id: filed.hold_id,
      document_id: filed.document_id,
      cds_year: cdsYear,
      incoming_sha256: sha256,
      current_sha256: filed.source_sha256,
    }, 202);
  }
  if (filed.action === "object_missing") {
    return json({
      action: "object_missing",
      error: "these bytes are on file, but the stored object is missing or unreadable and needs an operator repair",
      document_id: filed.document_id,
      storage_path: filed.storage_path,
    }, 409);
  }
  return json({
    action: filed.action,
    document_id: filed.document_id,
    cds_year: filed.cds_year,
    source_sha256: filed.source_sha256,
    source_url: filed.source_url,
    storage_path: filed.storage_path,
    ...(filed.action === "inserted" ? { source_provenance: provenance } : {}),
  });
});

async function ensureUploaded(
  supabase: Client,
  path: string,
  bytes: Uint8Array,
  ext: string,
): Promise<void> {
  if (await objectExists(supabase, path)) return;
  await uploadSource(supabase, path, bytes, ext);
}

function logEvent(payload: Record<string, unknown>): void {
  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    fn: "archive-upload",
    ...payload,
  }));
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

// Same pattern as archive-process/archive-enqueue. Accepts the legacy
// JWT format and the sb_secret_ format during the Supabase key rotation.
function isServiceRoleAuth(authHeader: string, envServiceRoleKey: string): boolean {
  if (!authHeader.startsWith("Bearer ")) return false;
  const token = authHeader.slice(7).trim();
  if (!token) return false;
  if (token === envServiceRoleKey) return true;
  if (token.startsWith("eyJ")) {
    const parts = token.split(".");
    if (parts.length !== 3) return false;
    try {
      const payloadB64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      const padded = payloadB64 + "=".repeat((4 - payloadB64.length % 4) % 4);
      const payload = JSON.parse(atob(padded));
      return payload?.role === "service_role";
    } catch {
      return false;
    }
  }
  return false;
}
