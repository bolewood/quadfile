// cds_documents + cds_artifacts access for the archive pipeline. Every
// function here takes a SupabaseClient and returns typed results. The
// decision logic lives in archive.ts — this module is just the data-access
// layer.

import { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { HTML_PENDING, retainHtmlOriginal } from "./html_admission.ts";
import { objectExists } from "./storage.ts";
import { parseCdsStartYear } from "./year.ts";
import {
  chooseDocumentIpedsId,
  fetchSlugEntries,
  ipedsIdForSharedSlug,
  ipedsIdsForSlug,
  type SchoolEntry,
} from "./schools.ts";

export interface CdsDocumentRow {
  id: string;
  school_id: string;
  school_name: string;
  sub_institutional: string | null;
  cds_year: string;
  source_url: string | null;
  source_format: string | null;
  source_sha256: string | null;
  source_page_count: number | null;
  participation_status: string;
  discovered_at: string | null;
  last_verified_at: string | null;
  removed_at: string | null;
  source_gone_at: string | null;
  extraction_status: string;
}

export const ARCHIVER_PRODUCER = "archiver";
export const ARCHIVER_VERSION = "0.1";

// Newest document by integer start year among rows with a real "YYYY-YY"
// year. The `unknown` sentinel (and any other non-year value) sorts ABOVE
// every real year as text, so a text sort picks the undated row as "most
// recent". Falls back to an undated row only when the school has no dated
// document at all, so the caller still gets something to act on.
export function pickMostRecentDocument<T extends { cds_year: string }>(
  rows: T[],
): T | null {
  let best: T | null = null;
  let bestStart = -Infinity;
  for (const row of rows) {
    const start = parseCdsStartYear(row.cds_year);
    if (start === null) continue;
    if (start > bestStart) {
      best = row;
      bestStart = start;
    }
  }
  if (best) return best;
  return rows[0] ?? null;
}

// Most recent live row (removed_at is null; operator takedowns are skipped)
// for a school with no sub-institutional variant, chosen by integer start
// year in code, never by a text sort. Used by the "hint resolution failed"
// path to mark only the current-year row as source-gone, not every
// historical year the school has ever published. The failing URL is the
// school's landing hint, which is not tied to one document, so "newest
// dated year" is the right target. Returns null if nothing live exists.
// Skipping removed_at rows is safe only because recordRemoval writes
// source_gone_at and never removed_at: a doc marked gone here stays live and
// is picked again on the next run (idempotent), instead of cascading to an
// older year.
export async function fetchMostRecentDocumentForSchool(
  client: SupabaseClient,
  schoolId: string,
): Promise<CdsDocumentRow | null> {
  const { data, error } = await client
    .from("cds_documents")
    .select("*")
    .eq("school_id", schoolId)
    .is("sub_institutional", null)
    .is("removed_at", null)
    .order("id", { ascending: true }); // deterministic tie-break for same-year rows
  if (error) throw new Error(`fetchMostRecentDocumentForSchool: ${error.message}`);
  return pickMostRecentDocument((data ?? []) as CdsDocumentRow[]);
}

// The file each live year of a school holds now, one read per school. The
// archiver keeps those years on that file's format when the page lists
// another file for the same year (orderByHeldSource, #369). Any status, not
// only extracted: a refresh or a held re-extraction leaves a document
// pending, and that must not open the year to a format swap.
export async function fetchHeldSources(
  client: SupabaseClient,
  schoolId: string,
): Promise<{ cds_year: string; source_url: string | null; source_format: string | null }[]> {
  const { data, error } = await client
    .from("cds_documents")
    .select("cds_year,source_url,source_format")
    .eq("school_id", schoolId)
    .is("sub_institutional", null)
    .is("removed_at", null);
  if (error) throw new Error(`fetchHeldSources: ${error.message}`);
  return (data ?? []) as { cds_year: string; source_url: string | null; source_format: string | null }[];
}

export interface SourcePart {
  storage_path: string;
  sha256: string;
  notes: Record<string, unknown>;
}

export interface SourceArrival {
  school_id: string;
  school_name: string;
  cds_year: string;
  source_url: string;
  source_sha256: string;
  ext: string;
  // Where the bytes came from. Defaults to school_direct for the resolver
  // path; mirrors and uploads pass their own value (see migration
  // 20260419100000_source_provenance.sql).
  source_provenance?: string;
  // HTTP Last-Modified at fetch time (ISO 8601), null when not reported.
  source_http_last_modified?: string | null;
  notes?: Record<string, unknown>;
  parts?: SourcePart[];
}

// What record_source_arrival did. For "unchanged" and "held" every field
// describes the document as it is served; nothing about it was replaced. A
// hold can also be against another arrival still in progress, with no document.
export interface FiledDocument {
  document_id: string;
  cds_year: string;
  source_sha256: string;
  storage_path: string;
  source_url: string;
}

export interface HeldArrival {
  action: "held";
  hold_id: number | null; // null when a competing arrival was already recorded
  reason: string;
  new: boolean;
  document_id: string | null;
  cds_year: string | null;
  source_sha256: string | null;
  storage_path: string | null;
  html_upload_id?: string; // with reason html_pending only
}

type ArrivalResult =
  | { action: "fresh"; storage_path: string }
  | (FiledDocument & { action: "inserted" | "unchanged" })
  | HeldArrival;

// object_missing: the bytes are the ones on file, but the stored object is gone
// or unreadable. Restoring it is an operator's repair, not the archiver's.
export type FiledArrival =
  | (FiledDocument & { action: "inserted" | "unchanged_verified" | "object_missing" })
  | HeldArrival;

// The one way a file enters the archive without an operator. The database
// decides before anything is stored: a new (school, year) is filed in one
// transaction (document, source row, parts, publish event), bytes already held
// are confirmed, and different bytes for a held year become a private hold.
// A held source is replaced only by an operator, through
// refresh_document_source. There is no fallback write: without the migration
// the arrival fails and is retried.
//
// `store` puts the bytes at the given path. It runs only for a new document.
//
// While HTML admission is on, a new single HTML file is held as html_pending
// instead of "fresh". `original` is then kept privately and nothing is stored or
// filed. If it cannot be kept whole, the arrival fails and is retried. Callers
// pass `original` for single files only, never for a package.
export async function fileSourceArrival(
  client: SupabaseClient,
  arrival: SourceArrival,
  resolveIpedsId: () => Promise<string | null>,
  store: (path: string) => Promise<void>,
  original?: Uint8Array,
): Promise<FiledArrival> {
  const record = async (stored: boolean, ipedsId: string | null) => {
    const { data, error } = await client.rpc("record_source_arrival", {
      p_school_id: arrival.school_id,
      p_school_name: arrival.school_name,
      p_ipeds_id: ipedsId,
      p_cds_year: arrival.cds_year,
      p_source_url: arrival.source_url,
      p_sha256: arrival.source_sha256,
      p_ext: arrival.ext,
      p_producer: ARCHIVER_PRODUCER,
      p_producer_version: ARCHIVER_VERSION,
      p_stored: stored,
      p_source_provenance: arrival.source_provenance ?? "school_direct",
      p_http_last_modified: arrival.source_http_last_modified ?? null,
      p_notes: arrival.notes ?? {},
      p_parts: arrival.parts ?? [],
      // The size is reserved with the filing, before anything is stored privately.
      ...(arrival.ext === "html" && !arrival.parts?.length && original?.byteLength
        ? { p_html_bytes: original.byteLength }
        : {}),
    });
    if (error) throw new Error(`record_source_arrival: ${error.message}`);
    return data as ArrivalResult;
  };

  let result = await record(false, null);
  let stored = false;
  let ipedsId: string | null = null;
  if (result.action === "fresh") {
    ipedsId = await resolveIpedsId();
    await store(result.storage_path);
    stored = true;
    result = await record(true, ipedsId);
  }
  if (result.action === "fresh") throw new Error("record_source_arrival: stored arrival was not filed");

  if (result.action === "held") {
    const pendingHtml = result.reason === HTML_PENDING;
    console.log(JSON.stringify({
      ts: new Date().toISOString(),
      fn: "db.ts",
      event: "source_arrival_held",
      school_id: arrival.school_id,
      cds_year: arrival.cds_year,
      document_id: result.document_id,
      hold_id: result.hold_id,
      reason: result.reason,
      new: result.new,
      // Admission was turned on during this upload, so the public bucket may hold
      // an unfiled object. An operator finds its path, which is not logged, as
      // cleanup_path in the private admission list.
      ...(pendingHtml && stored ? { stored_before_hold: true } : {}),
    }));
    if (pendingHtml) {
      const uploadId = result.html_upload_id;
      await retainHtmlOriginal(client, uploadId, arrival, original, async () => {
        if (stored) return ipedsId;
        const resolved = await resolveIpedsId();
        // Recovery can finish without the writer. Bind a known identity before
        // any upload so a lost receipt cannot turn a mismatch into a missing ID.
        if (resolved !== null) {
          const bound = await record(false, resolved);
          if (bound.action !== "held" || bound.reason !== HTML_PENDING || bound.html_upload_id !== uploadId) {
            throw new Error("HTML reservation changed");
          }
        }
        return resolved;
      });
    }
    return result;
  }
  if (result.action === "inserted") return { ...result, action: "inserted" };

  if (!await objectExists(client, result.storage_path)) {
    return { ...result, action: "object_missing" };
  }
  await bumpVerified(client, result, arrival);
  return { ...result, action: "unchanged_verified" };
}

// Records that the school still serves the bytes on file, and where. One
// conditional update: if the document changed since record_source_arrival read
// it (an operator's refresh, a takedown, a flag), nothing is written and the
// arrival is retried.
async function bumpVerified(
  client: SupabaseClient,
  doc: FiledDocument,
  arrival: SourceArrival,
): Promise<void> {
  const { data, error } = await client
    .from("cds_documents")
    .update({
      last_verified_at: new Date().toISOString(),
      // The same file listed for another year keeps the address it was filed with.
      source_url: doc.cds_year === arrival.cds_year ? arrival.source_url : doc.source_url,
    })
    .eq("id", doc.document_id)
    .eq("source_sha256", doc.source_sha256)
    .eq("source_url", doc.source_url)
    .eq("source_provenance", arrival.source_provenance ?? "school_direct")
    .in("participation_status", ["published", "verified_partial"])
    .is("removed_at", null)
    .is("source_gone_at", null)
    .is("data_quality_flag", null)
    .select("id");
  if (error) throw new Error(`bumpVerified: ${error.message}`);
  if (data?.length !== 1) throw new Error("bumpVerified: the document changed during the check; retry");
}

// Record that a previously-archived document is gone upstream. Idempotent:
// the .is filter on source_gone_at IS NULL matches zero rows the second time,
// so the timestamp stays at the first observation.
//
// This writes source_gone_at, NOT removed_at. removed_at hides a row from
// every public listing and is operator-only (takedowns, duplicate slugs,
// wrong files). A school deleting its file is the case the archive exists
// for, so the document stays public. Does NOT touch participation_status
// because a single failed hint fetch is not the same as a school publicly
// refusing to publish; operators can promote rows to 'withdrawn' via a
// separate review process after observing sustained removal.
// INVARIANT: this writes source_gone_at only, never removed_at.
// fetchMostRecentDocumentForSchool skips removed_at rows and relies on this.
export async function recordRemoval(
  client: SupabaseClient,
  documentId: string,
  reason: string,
): Promise<void> {
  const { error } = await client
    .from("cds_documents")
    .update({ source_gone_at: new Date().toISOString() })
    .eq("id", documentId)
    .is("source_gone_at", null);
  if (error) {
    throw new Error(`recordRemoval (${reason}): ${error.message}`);
  }
}

// The UNITID the institution directory assigns to a public slug, or null when
// the slug is unknown or maps to more than one institution. Looks at the
// directory's own school_id first, then at live (non-redirect) crosswalk
// aliases so a document filed under a legacy slug still resolves. Read-only.
export async function fetchDirectoryIpedsId(
  client: SupabaseClient,
  schoolId: string,
): Promise<string | null> {
  const { data: direct, error: directErr } = await client
    .from("institution_directory")
    .select("ipeds_id")
    .eq("school_id", schoolId)
    .limit(2);
  if (directErr) throw new Error(`fetchDirectoryIpedsId: ${directErr.message}`);
  const directIds = new Set(
    ((direct ?? []) as { ipeds_id: string | null }[])
      .map((r) => r.ipeds_id)
      .filter((v): v is string => !!v),
  );
  if (directIds.size === 1) return [...directIds][0];
  if (directIds.size > 1) return null;

  const { data: aliased, error: aliasErr } = await client
    .from("institution_slug_crosswalk")
    .select("ipeds_id, source")
    .eq("alias", schoolId)
    .neq("source", "redirect")
    .limit(5);
  if (aliasErr) throw new Error(`fetchDirectoryIpedsId: ${aliasErr.message}`);
  const aliasIds = new Set(
    ((aliased ?? []) as { ipeds_id: string | null }[])
      .map((r) => r.ipeds_id)
      .filter((v): v is string => !!v),
  );
  return aliasIds.size === 1 ? [...aliasIds][0] : null;
}

// The ipeds_id a new document row is written with.
//
// Unambiguous slug: the institution directory decides; schools.yaml is the
// fallback. Slug shared by several institutions in schools.yaml: the directory
// can only name the slug's owner, which is wrong for another institution's
// files, so the source URL's host must pick exactly one yaml entry by domain
// (even against the directory, logged). No match or several: NULL, logged.
// A sibling document's id is never copied.
export async function resolveInsertIpedsId(
  supabase: SupabaseClient,
  schoolId: string,
  yamlIpedsId: string | null,
  sourceUrl: string | null = null,
  slugEntries?: SchoolEntry[],
): Promise<string | null> {
  const log = (event: string, extra: Record<string, unknown>) =>
    console.log(JSON.stringify({
      ts: new Date().toISOString(),
      fn: "db.ts",
      event,
      school_id: schoolId,
      source_url: sourceUrl,
      ...extra,
    }));

  let directoryId: string | null = null;
  try {
    directoryId = await fetchDirectoryIpedsId(supabase, schoolId);
  } catch (e) {
    log("directory_ipeds_lookup_failed", { error: (e as Error).message });
  }

  const entries = slugEntries ?? await fetchSlugEntries(schoolId);
  const candidates = ipedsIdsForSlug(entries, schoolId);
  if (candidates.length > 1) {
    const byDomain = ipedsIdForSharedSlug(entries, schoolId, sourceUrl);
    if (!byDomain) {
      log("document_ipeds_id_unresolved_shared_slug", {
        candidates,
        directory_ipeds_id: directoryId,
      });
      return null;
    }
    if (directoryId && directoryId !== byDomain) {
      log("document_ipeds_id_conflict", {
        chosen_by_domain: byDomain,
        directory_ipeds_id: directoryId,
      });
    }
    return byDomain;
  }

  const choice = chooseDocumentIpedsId(directoryId, yamlIpedsId);
  if (choice.conflict || !choice.ipeds_id) {
    log(choice.conflict ? "document_ipeds_id_conflict" : "document_ipeds_id_unresolved", {
      directory_ipeds_id: directoryId,
      schools_yaml_ipeds_id: yamlIpedsId,
    });
  }
  return choice.ipeds_id;
}
