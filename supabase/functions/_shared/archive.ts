// One-school archive pipeline. Used by both archive-process (queue consumer,
// production cron) and discover (HTTP dev entry for resolver iteration).
// All the business logic for "resolve → download → SHA → upsert + upload"
// lives here; the callers are thin wrappers that handle their own invocation
// context and finally-block accounting.

import { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { quarantineReplacement } from "./quarantine.ts";
import { PDFDocument } from "npm:pdf-lib@1.17.1";
import {
  applyPinnedUrls,
  isSafeUrl,
  RefusedUrls,
  resolveCdsForSchool,
  ResolvedCandidate,
  ResolvedDocument,
  ResolveProbeData,
  ResolveResult,
  ResolvedSectionPackage,
  UNKNOWN_YEAR_SENTINEL,
  USER_AGENT,
} from "./resolve.ts";
import { inferHosting, inferWaf, type HostingInference } from "./hosting.ts";
import { HtmlRetentionError, isUnsniffedHtml } from "./html_admission.ts";
import { pdfViewerRawUrl, rejectableHtmlSourceOutcome } from "./html_source_guard.ts";
import {
  fetchHeldSources,
  fetchMostRecentDocumentForSchool,
  fileSourceArrival,
  recordRemoval,
  resolveInsertIpedsId,
  type SourceArrival,
} from "./db.ts";
import {
  buildSourcePath,
  extForResponse,
  isTruncatedWaybackPdf,
  MAX_SOURCE_BYTES,
  objectExists,
  sniffBytesForExt,
  SOURCES_BUCKET,
  uploadSource,
} from "./storage.ts";
import {
  authWallOutcome,
  downloadHttpStatusIsPermanent,
  outcomeForDownloadHttpStatus,
  ProbeOutcome,
} from "./probe_outcome.ts";

// Transient: worth retrying next tick or next cron. Counts against the
// MAX_ATTEMPTS budget in archive-process. Carries a typed
// ProbeOutcome category so archive-process can record it in
// archive_queue.last_outcome without string-matching.
export class TransientError extends Error {
  category: ProbeOutcome;
  constructor(message: string, category: ProbeOutcome = "transient") {
    super(message);
    this.name = "TransientError";
    this.category = category;
  }
}

// Only safe source reads can be retried locally after a refusal. Upload
// failures also use TransientError, but their outcome may be unknown.
export class DownloadError extends TransientError {}

// A held HTML original was not kept whole. Nothing was published, so the
// school's other files go on and the check is retried afterwards.
export class RetentionError extends TransientError {}

// Permanent: retrying cannot help. The row is marked failed_permanent and
// left for manual inspection. Carries a typed ProbeOutcome category
// (see probe_outcome.ts for the enum) so the failure mode is queryable.
export class PermanentError extends Error {
  category: ProbeOutcome;
  constructor(message: string, category: ProbeOutcome = "permanent_other", options?: ErrorOptions) {
    super(message, options);
    this.name = "PermanentError";
    this.category = category;
  }
}

export type ArchiveAction =
  | "held"
  | "inserted"
  | "refreshed"
  | "unchanged_verified"
  | "unchanged_repaired"
  | "marked_removed";

// Per-candidate outcome. ADR 0007 Stage B fans the archiver out into
// one cds_documents row per CDS-ish anchor found on a landing page
// (Lafayette-style multi-year archives), so a single school run can
// produce multiple CandidateOutcomes.
export interface CandidateOutcome {
  action: ArchiveAction;
  document_id: string | null;
  cds_year: string | null;
  source_sha256: string | null;
  resolved_url: string | null;
  storage_path: string | null;
  // Set when the arrival was held for review instead of filed. Nothing was
  // filed. The other fields refer to the document
  // as served (null when there is none), and the hold waits for an operator.
  held?: { hold_id: number | null; reason: string; new: boolean; incoming_sha256: string };
}

// Aggregate outcome for one archiveOneSchool call. `candidates` is the
// non-empty list of per-candidate outcomes on success, or a single
// marked_removed candidate on upstream_gone. `action` is a rollup:
// the action of the first candidate when all candidates took the same
// action, or the most specific one (inserted > refreshed >
// unchanged_repaired > unchanged_verified > marked_removed) when
// candidates differ — the log event only has room for one label.
//
// `outcome` is the structured ProbeOutcome the school-level attempt
// produced; see schoolOutcome. held_count and failed_count are for private
// logs: arrivals waiting for review, and files not archived.
// first_error is the first failure's message, or the refused page when no file
// failed; null after a complete check. For failed
// runs, archiveOneSchool throws and the caller (archive-process)
// reads the category from PermanentError/TransientError; this field
// is unused on the throw path.
export interface ArchiveOutcome {
  action: ArchiveAction;
  outcome: ProbeOutcome;
  held_count: number;
  failed_count: number;
  first_error: string | null;
  candidates: CandidateOutcome[];
  // Back-compat fields for callers that expected a single outcome.
  // Populated from candidates[0] when there is exactly one candidate,
  // and left null when there are multiple (consumers should iterate
  // `candidates` in that case).
  document_id: string | null;
  cds_year: string | null;
  source_sha256: string | null;
  resolved_url: string | null;
  storage_path: string | null;
}

// SchoolInput is the runtime shape passed into archiveOneSchool.
// `discovery_seed_url` is the URL the resolver fetches first (then walks
// up / probes well-known paths). `browse_url`, when set, is the
// human-friendly URL contributors use — distinct from the resolver
// seed so direct-PDF schools can still expose a browseable IR landing
// page to humans without confusing the resolver.
//
// PR 5 of the URL hint refactor renamed cds_url_hint → discovery_seed_url.
// archive_queue.cds_url_hint (the DB column) keeps its name as a
// denormalized cache; the rename happens at the boundary in
// archive-process and archive-enqueue.
export interface SchoolInput {
  // Set by the queue processor only, never from a request body.
  // A later file can fail locally even when only the first error is reported.
  onProcessorFault?: () => void;
  quarantine?: (capture: Promise<void>) => void | Promise<void>;
  school_id: string;
  school_name: string;
  discovery_seed_url: string;
  browse_url?: string;
  // IPEDS Unit ID (UNITID) from schools.yaml. Written to
  // cds_documents.ipeds_id at insert time so the Scorecard join in
  // cds_scorecard resolves without a separate backfill pass. Optional
  // because schools.yaml carries a small number of entries (mostly
  // verified_absent administrative offices) without a UNITID.
  ipeds_id?: string;
  // Operator pins from school_overrides.yaml (pinned_archive_urls): the file
  // to use for a year, in place of whatever the resolver chose for it.
  pinned_urls?: { url: string; year: string }[];
}

// Rollup precedence: when a multi-candidate school has a mix of
// actions, the log event's single `action` field reports the most
// specific one. Order here is "most meaningful" first.
const ACTION_PRIORITY: ArchiveAction[] = [
  "inserted",
  "refreshed",
  "held",
  "unchanged_repaired",
  "unchanged_verified",
  "marked_removed",
];

// Hosts whose download URLs are signed and expire within hours. A Dropbox
// share link (`dl=1`) redirects to `<id>.dl.dropboxusercontent.com/cd/0/get/...`,
// which stops working soon after, so the share link we requested is the
// lasting address of the file.
const EPHEMERAL_DOWNLOAD_HOST_SUFFIXES = [".dropboxusercontent.com"];

export function provenanceUrl(requestedUrl: string, finalUrl: string): string {
  let host: string;
  try {
    host = new URL(finalUrl).hostname.toLowerCase();
  } catch {
    return finalUrl;
  }
  const ephemeral = EPHEMERAL_DOWNLOAD_HOST_SUFFIXES.some((suffix) =>
    host === suffix.slice(1) || host.endsWith(suffix)
  );
  return ephemeral ? requestedUrl : finalUrl;
}

function rollupAction(candidates: CandidateOutcome[]): ArchiveAction {
  if (candidates.length === 0) {
    throw new Error("rollupAction called with empty candidates");
  }
  const present = new Set(candidates.map((c) => c.action));
  for (const a of ACTION_PRIORITY) {
    if (present.has(a)) return a;
  }
  return candidates[0].action;
}

// The school-level outcome when at least one candidate was archived, confirmed
// or held. In order: a refused address is http_403 whatever else landed, since
// it decides the cooldown; any other failure beside an archived or confirmed
// file is partial; otherwise the rolled-up action, with a clean check reported
// as checked_unchanged. A hold is never reported as unchanged.
export function schoolOutcome(
  candidates: CandidateOutcome[],
  failedCount: number,
  refused: boolean,
): ProbeOutcome {
  if (refused) return "http_403";
  const action = rollupAction(candidates);
  if (failedCount > 0 && candidates.some((c) => c.action !== "held")) return "partial";
  return action === "unchanged_verified" ? "checked_unchanged" : action;
}

// When all candidates in a multi-candidate run fail permanently,
// promote the most specific category (anything more specific than
// permanent_other) so the school-level error preserves diagnostic
// signal. If every candidate failed with permanent_other, that's
// what we surface. If the failures span categories (rare; auth-walled
// hosts usually fail uniformly), pick the first non-generic one.
const GENERIC_CATEGORIES: Set<ProbeOutcome> = new Set([
  "permanent_other",
  "transient",
]);

function pickAggregateCategory(categories: ProbeOutcome[]): ProbeOutcome {
  if (categories.length === 0) return "permanent_other";
  if (categories.includes("http_403")) return "http_403";
  const specific = categories.find((c) => !GENERIC_CATEGORIES.has(c));
  return specific ?? categories[0];
}

const DOWNLOAD_TIMEOUT_MS = 30_000;

// Feature flag for hosting-environment observations. The plan calls
// for this gate so the riskiest part of PR 4 (resolver writes a new
// row per probe) can be reverted without a code rollback if it
// causes problems in production. Default off; flip to "true" once
// the table has been migrated and a smoke test on a single school
// looks clean.
function hostingObservationsEnabled(): boolean {
  return (Deno.env.get("HOSTING_OBSERVATIONS_ENABLED") ?? "").toLowerCase() === "true";
}

// Record a single school_hosting_observations row. Best-effort: any
// error is swallowed and logged so observation failures never break
// archiving. The whole point of the env var is the safety net here.
async function recordHostingObservation(
  supabase: SupabaseClient,
  school: SchoolInput,
  probe: ResolveProbeData | undefined,
  resolvedDocs: { url: string }[] | undefined,
  outcome: ProbeOutcome,
  outcomeReason: string | null,
): Promise<void> {
  if (!hostingObservationsEnabled()) return;

  // Build the inferHosting input from whatever we have. archive.ts
  // is the natural orchestration point because it has both probe (from
  // resolver) and resolvedDocs (also from resolver). The hint URL is
  // always available from school.discovery_seed_url (renamed from
  // cds_url_hint in PR 5 of the URL hint refactor).
  const inference: HostingInference = inferHosting({
    hintUrl: school.discovery_seed_url,
    finalUrl: probe?.finalUrl,
    contentType: probe?.contentType,
    headers: probe?.headers,
    resolvedDocs,
    anchorCount: probe?.anchorCount,
    bodyLength: probe?.bodyLength,
  });

  // Truncate outcome_reason so a chatty error message doesn't bloat
  // the table. 200 chars matches the categoriseLegacyError pattern
  // window; longer is the underlying last_error in archive_queue.
  const reasonTrunc = outcomeReason && outcomeReason.length > 200
    ? outcomeReason.slice(0, 200)
    : outcomeReason;

  try {
    const { error } = await supabase
      .from("school_hosting_observations")
      .insert({
        school_id: school.school_id,
        observation_source: "resolver",
        seed_url: school.discovery_seed_url,
        origin_domain: inference.origin_domain,
        final_url_host: inference.final_url_host,
        cms: inference.cms,
        file_storage: inference.file_storage,
        auth_required: inference.auth_required,
        rendering: inference.rendering,
        waf: inference.waf,
        outcome,
        outcome_reason: reasonTrunc,
      });
    if (error) {
      console.log(JSON.stringify({
        ts: new Date().toISOString(),
        fn: "archive.ts",
        event: "hosting_observation_insert_failed",
        school_id: school.school_id,
        error: error.message,
      }));
    }
  } catch (e) {
    console.log(JSON.stringify({
      ts: new Date().toISOString(),
      fn: "archive.ts",
      event: "hosting_observation_threw",
      school_id: school.school_id,
      error: (e as Error).message,
    }));
  }
}

// ── #369: keep a year on the format it holds ──────────────────────────────
//
// Some pages list two full files for one year: a workbook and a PDF of the
// same report, or one file per campus. The resolver picks the first in page
// order, and archiving a different file swaps the document's source in place.
// NYU lists the workbook first, so the first run that reached its page moved
// four extracted years from PDF to workbook and lost values (2026-12-05).
//
// For a year that already has a live document, whatever its extraction
// status, put first the first file in page order with the format it holds.
// Only when no listed file has a known format (Drive or SharePoint links) is
// the held URL matched instead. The page's own pick stays behind it as the
// fallback, tried only when the held file is gone (404/410); a firewall page
// or any other failure leaves the year alone. Years with a pin, years with no
// document and years whose page no longer lists the held format keep the
// resolver's order. So only a change of format is stopped: a revision in the
// same format still comes through, under the same name or a new one, and a
// revision published only in the other format is missed. To move a year to
// the other format on purpose, pin it (pinned_archive_urls).

export interface HeldSource {
  cds_year: string;
  source_url: string | null;
  source_format: string | null;
}

type FormatFamily = "pdf" | "xlsx" | "docx";

export function urlFormatFamily(url: string | null | undefined): FormatFamily | null {
  if (!url) return null;
  let path: string;
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    return null;
  }
  if (path.endsWith(".pdf")) return "pdf";
  if (path.endsWith(".xlsx") || path.endsWith(".xls") || path.endsWith(".xlsm")) return "xlsx";
  if (path.endsWith(".docx") || path.endsWith(".doc")) return "docx";
  return null;
}

// The held file's URL first: a refresh replaces source_url but not
// source_format, so the label can name the previous file's format (Northern
// Michigan 2023-24 holds a PDF labelled xlsx; Mary Washington 2023-24 and
// 2024-25 hold workbooks labelled pdf_fillable; 2026-12-07). The label decides
// only when the URL has no file extension (Drive, SharePoint).
function heldFormatFamily(held: HeldSource): FormatFamily | null {
  const fromUrl = urlFormatFamily(held.source_url);
  if (fromUrl) return fromUrl;
  const fmt = held.source_format ?? "";
  if (fmt.startsWith("pdf")) return "pdf";
  if (fmt === "xlsx") return "xlsx";
  if (fmt === "docx") return "docx";
  return null; // html and the rest: no file format to match
}

const urlKey = (url: string) => url.split("#")[0];

// The single-document files listed for one year, with the resolver's
// alternates, in order and without repeats.
function yearPool(group: ResolvedCandidate[]): ResolvedDocument[] {
  const seen = new Set<string>();
  const pool: ResolvedDocument[] = [];
  for (const doc of group) {
    if (doc.candidate_kind === "section_package") continue;
    for (const d of [doc, ...(doc.same_year_alternates ?? [])]) {
      const key = urlKey(d.url);
      if (seen.has(key)) continue;
      seen.add(key);
      pool.push(d);
    }
  }
  return pool;
}

// True when some unpinned year lists more than one file, so the held-source
// read is worth one query.
export function hasYearChoices(docs: ResolvedCandidate[], pinnedYears: Set<string>): boolean {
  const byYear = groupByYear(docs);
  for (const [year, group] of byYear) {
    if (year === UNKNOWN_YEAR_SENTINEL || pinnedYears.has(year)) continue;
    if (yearPool(group).length > 1) return true;
  }
  return false;
}

function groupByYear(docs: ResolvedCandidate[]): Map<string, ResolvedCandidate[]> {
  const byYear = new Map<string, ResolvedCandidate[]>();
  for (const doc of docs) byYear.set(doc.cds_year, [...(byYear.get(doc.cds_year) ?? []), doc]);
  return byYear;
}

// A held year moves to another file only when its own file is gone.
export function heldYearStops(
  heldYears: Set<string>,
): (doc: ResolvedCandidate, e: PermanentError) => boolean {
  return (doc, e) => heldYears.has(doc.cds_year) && e.category !== "dead_url";
}

export function orderByHeldSource(
  docs: ResolvedCandidate[],
  held: HeldSource[],
  pinnedYears: Set<string>,
): { docs: ResolvedCandidate[]; heldYears: Set<string>; moved: { cds_year: string; url: string }[] } {
  const heldByYear = new Map(held.map((h) => [h.cds_year, h]));
  const byYear = groupByYear(docs);
  const out: ResolvedCandidate[] = [];
  const heldYears = new Set<string>();
  const moved: { cds_year: string; url: string }[] = [];
  const done = new Set<string>();
  for (const doc of docs) {
    const year = doc.cds_year;
    if (done.has(year)) continue;
    done.add(year);
    const group = byYear.get(year)!;
    const h = heldByYear.get(year);
    if (year === UNKNOWN_YEAR_SENTINEL || pinnedYears.has(year) || !h) {
      out.push(...group);
      continue;
    }
    const pool = yearPool(group);
    const family = heldFormatFamily(h);
    const anyKnownFormat = pool.some((d) => urlFormatFamily(d.url) !== null);
    const match = family
      ? pool.find((d) => urlFormatFamily(d.url) === family)
      : !anyKnownFormat && h.source_url
      ? pool.find((d) => urlKey(d.url) === urlKey(h.source_url!))
      : undefined;
    if (!match) {
      out.push(...group);
      continue;
    }
    heldYears.add(year);
    if (urlKey(match.url) !== urlKey(group[0].url)) moved.push({ cds_year: year, url: match.url });
    const { same_year_alternates: _alternates, ...first } = match;
    out.push(first, ...group.filter((d) => urlKey(d.url) !== urlKey(match.url)));
  }
  return { docs: out, heldYears, moved };
}

// Archive candidates in order, one file per year. A second candidate for a
// year that already archived is a fallback (a direct-file hint beside the
// page's file for the same year, see mergeHintWithPageDocs) and is not
// fetched; it is tried only when the one before it failed permanently.
// Candidates with no known year are all tried. A PermanentError is reported
// and skipped; anything else propagates.
//
// stopYear, when it returns true for a failure, ends that year without
// trying its fallbacks (a year that keeps its held file, see
// orderByHeldSource). HTTP 403 always does: another file for the same year
// would be a way around the refusal.
//
// Once `refusal.seen()`, a queue retry would request the refused address
// again, so errors no longer end the run and every remaining file is still
// tried. A DownloadError is retried here instead, within RETRIES_AFTER_REFUSAL
// for the whole run, then reported. Any other error (a failed database write)
// is not retried, and the first one is thrown once the other files are done, so
// the check still fails. A RetentionError always waits for the other files too.
const RETRIES_AFTER_REFUSAL = 2; // the queue's three attempts allow two

export async function archiveOnePerYear<T>(
  docs: ResolvedCandidate[],
  archive: (doc: ResolvedCandidate) => Promise<T>,
  onPermanentError: (doc: ResolvedCandidate, error: PermanentError) => void,
  stopYear: (doc: ResolvedCandidate, error: PermanentError) => boolean = () => false,
  refusal: {
    seen: () => boolean;
    onTransientError: (doc: ResolvedCandidate, error: TransientError) => void;
  } = { seen: () => false, onTransientError: () => {} },
): Promise<T[]> {
  const outcomes: T[] = [];
  const archivedYears = new Set<string>(); // or given up on
  const settle = (doc: ResolvedCandidate) => {
    if (doc.cds_year !== UNKNOWN_YEAR_SENTINEL) archivedYears.add(doc.cds_year);
  };
  let retries = RETRIES_AFTER_REFUSAL;
  const attempt = async (doc: ResolvedCandidate): Promise<T> => {
    try {
      return await archive(doc);
    } catch (first) {
      if (!(first instanceof DownloadError) || !refusal.seen() || retries === 0) throw first;
      retries--;
      try {
        return await archive(doc);
      } catch (second) {
        if (second instanceof Error) second.message += ` (first try: ${first.message})`;
        throw second;
      }
    }
  };
  let firstError: { error: unknown } | null = null;
  for (const doc of docs) {
    if (archivedYears.has(doc.cds_year)) continue;
    try {
      outcomes.push(await attempt(doc));
      settle(doc);
    } catch (e) {
      if (e instanceof PermanentError) {
        onPermanentError(doc, e);
        const known = doc.cds_year !== UNKNOWN_YEAR_SENTINEL;
        if (known && (stopYear(doc, e) || e.category === "http_403")) settle(doc);
        continue;
      }
      if (!refusal.seen() && !(e instanceof RetentionError)) throw e;
      if (e instanceof DownloadError) refusal.onTransientError(doc, e);
      else firstError ??= { error: e };
      settle(doc);
    }
  }
  if (firstError) throw firstError.error;
  return outcomes;
}

export async function archiveOneSchool(
  supabase: SupabaseClient,
  school: SchoolInput,
): Promise<ArchiveOutcome> {
  const refused = new RefusedUrls();
  try {
    return await archiveSchool(supabase, school, refused);
  } catch (e) {
    // Anything but a PermanentError goes back on the queue, and the next
    // attempt would request the refused address again.
    if (e instanceof PermanentError || !refused.any) throw e;
    throw new PermanentError(
      `${(e as Error).message} (not retried: HTTP 403 in this check)`,
      "http_403",
      { cause: e },
    );
  }
}

async function archiveSchool(
  supabase: SupabaseClient,
  school: SchoolInput,
  refused: RefusedUrls,
): Promise<ArchiveOutcome> {
  // 1. Resolve the hint. Post-Stage-B the resolver returns docs[] —
  //    one CDS-ish anchor per historical year for schools that expose
  //    a multi-year landing page, one row for the direct-doc case.
  const result = await resolveCdsForSchool(
    school.discovery_seed_url,
    school.school_id,
    undefined,
    refused,
  );

  // Branch on the resolver's discriminated union. Each non-resolved
  // kind triggers an observation write before throwing so failure
  // probes show up in school_hosting_observations alongside successes.
  switch (result.kind) {
    case "resolved":
      break;
    case "upstream_gone":
      // upstream_gone is handled below by handleUpstreamGone which
      // returns ArchiveOutcome; observation is recorded inside that
      // path.
      return handleUpstreamGone(supabase, school, result);
    case "transient": {
      await recordHostingObservation(
        supabase, school, result.probe, undefined, "transient", result.reason,
      );
      throw new TransientError(`resolve transient: ${result.reason}`, "transient");
    }
    case "http_403": {
      await recordHostingObservation(
        supabase, school, result.probe, undefined, "http_403", result.reason,
      );
      throw new PermanentError(`resolve refused: ${result.reason}`, "http_403");
    }
    case "blocked_url": {
      // blocked_url has no probe (we never made the request). Skip the
      // observation — there's nothing to observe.
      throw new PermanentError(`resolve blocked: ${result.reason}`, "blocked_url");
    }
    case "unsupported_content": {
      await recordHostingObservation(
        supabase, school, result.probe, undefined, "wrong_content_type", result.reason,
      );
      throw new PermanentError(`resolve unsupported: ${result.reason}`, "wrong_content_type");
    }
    case "no_cds_found": {
      await recordHostingObservation(
        supabase, school, result.probe, undefined, "no_pdfs_found", result.reason,
      );
      throw new PermanentError(`resolve no cds found: ${result.reason}`, "no_pdfs_found");
    }
  }

  if (result.docs.length === 0) {
    school.onProcessorFault?.();
    throw new PermanentError(
      "resolver returned resolved kind with empty docs[]",
      "permanent_other",
    );
  }

  // 1b. Operator pins replace the resolver's choice for their year (a school
  //     that lists one file per campus; see applyPinnedUrls). Pins apply only
  //     once the resolver has found at least one document: the early exits
  //     above (nothing found, upstream gone) are unchanged.
  const docs = applyPinnedUrls(result.docs, school.pinned_urls ?? []);
  const pinnedUrls = new Set(
    docs.filter((d) => !result.docs.includes(d)).map((d) => d.url),
  );
  if (pinnedUrls.size > 0) {
    console.log(JSON.stringify({
      ts: new Date().toISOString(),
      fn: "archive.ts",
      event: "pinned_urls_applied",
      school_id: school.school_id,
      years: docs.filter((d) => pinnedUrls.has(d.url)).map((d) => d.cds_year),
    }));
  }

  // 1c. Keep each year on the format it holds (#369). One read per school,
  //     and only when some year lists more than one file.
  const pinnedYears = new Set(
    docs.filter((d) => pinnedUrls.has(d.url)).map((d) => d.cds_year),
  );
  let ordered = docs;
  let heldYears = new Set<string>();
  if (hasYearChoices(docs, pinnedYears)) {
    const held = await fetchHeldSources(supabase, school.school_id);
    const result = orderByHeldSource(docs, held, pinnedYears);
    ordered = result.docs;
    heldYears = result.heldYears;
    if (result.moved.length > 0) {
      console.log(JSON.stringify({
        ts: new Date().toISOString(),
        fn: "archive.ts",
        event: "held_source_kept",
        school_id: school.school_id,
        years: result.moved,
      }));
    }
  }

  // 2. Archive each candidate in order. PermanentError on one candidate
  //    (typically a 404 on a stale URL) is caught and skipped so the
  //    other candidates still land — e.g., Cornell's direct-PDF hint
  //    is stale but the well-known-paths fallback yields 17 valid years.
  //    TransientError still propagates school-level so the whole batch
  //    retries on the next run, unless an address was refused (see
  //    archiveOnePerYear). Processing is serial, not parallel:
  //    parallelism would race against the existing-row lookup and
  //    risk double-inserting rows for the same (school, cds_year)
  //    before either upload completes.
  //
  //    One file per year: see archiveOnePerYear.
  const skipped: { url: string; reason: string; category: ProbeOutcome }[] = [];
  const candidates = await archiveOnePerYear(
    ordered,
    (resolved) => archiveOneCandidate(supabase, school, resolved, { refused }),
    (resolved, e) => {
      skipped.push({
        url: resolved.url,
        reason: e.message,
        category: e.category,
      });
      if (pinnedUrls.has(resolved.url)) {
        // A skipped candidate is otherwise logged only when every candidate
        // fails. A dead pin leaves its year unrefreshed, so say so.
        console.log(JSON.stringify({
          ts: new Date().toISOString(),
          fn: "archive.ts",
          event: "pinned_url_failed",
          school_id: school.school_id,
          cds_year: resolved.cds_year,
          category: e.category,
          error: e.message,
        }));
      }
    },
    (resolved, e) => {
      if (!heldYearStops(heldYears)(resolved, e)) return false;
      console.log(JSON.stringify({
        ts: new Date().toISOString(),
        fn: "archive.ts",
        event: "held_source_unreachable",
        school_id: school.school_id,
        cds_year: resolved.cds_year,
        category: e.category,
        error: e.message,
      }));
      return true;
    },
    {
      seen: () => refused.any,
      onTransientError: (resolved, e) => {
        skipped.push({
          url: resolved.url,
          reason: e.message,
          category: e.category,
        });
      },
    },
  );

  // If ALL candidates failed permanently, surface as school-level
  // PermanentError so the queue row lands in failed_permanent instead
  // of silently succeeding with zero rows. Promote the most specific
  // category from the per-candidate failures so the aggregated error
  // doesn't lose its diagnostic value (e.g., 6 candidates all
  // auth_walled_microsoft → school-level outcome should be
  // auth_walled_microsoft, not permanent_other).
  if (candidates.length === 0) {
    const reasons = skipped.map((s) => `${s.url}: ${s.reason}`).join("; ");
    const picked = pickAggregateCategory(skipped.map((s) => s.category));
    // A generic failure has no useful cooldown of its own; a specific one
    // (dead_url) outranks a refused guess.
    const aggregate = refused.listed || (refused.any && GENERIC_CATEGORIES.has(picked))
      ? "http_403"
      : picked;
    await recordHostingObservation(
      supabase, school, result.probe, docs, aggregate, reasons,
    );
    throw new PermanentError(
      `all ${skipped.length} candidate(s) failed permanently: ${reasons}`,
      aggregate,
    );
  }

  // Every skipped file counts, even when another file was archived for its year:
  // the file the school lists was not read, so the check is not clean.
  const failedCount = skipped.length;
  const refusedPage = refused.firstListed ? `HTTP 403 (refused) at ${refused.firstListed}` : null;
  const first = candidates[0];
  const action = rollupAction(candidates);
  const outcome = schoolOutcome(candidates, failedCount, refused.listed);
  // Success path: record observation. resolvedDocs uses the resolver
  // outputs (not the candidates outcomes) so file_storage inference
  // sees ALL candidate URLs, including ones that got skipped due to
  // per-candidate transient errors.
  await recordHostingObservation(
    supabase, school, result.probe, docs, outcome, null,
  );
  return {
    action,
    outcome,
    held_count: candidates.filter((c) => c.action === "held").length,
    failed_count: failedCount,
    first_error: skipped[0]?.reason ?? refusedPage,
    candidates,
    // Back-compat single-candidate fields: populated only when the
    // school yielded one document. Multi-candidate callers should
    // iterate `candidates`.
    document_id: candidates.length === 1 ? first.document_id : null,
    cds_year: candidates.length === 1 ? first.cds_year : null,
    source_sha256: candidates.length === 1 ? first.source_sha256 : null,
    resolved_url: candidates.length === 1 ? first.resolved_url : null,
    storage_path: candidates.length === 1 ? first.storage_path : null,
  };
}

// Operator entry point: archive an explicit list of URLs for a school,
// bypassing the resolver entirely. Used by the manual-urls tooling that
// feeds Playwright-collected anchors directly into the archive pipeline
// when the resolver can't see them (JS-rendered IR pages).
//
// Each URL is treated as an independent candidate. URL→year parsing uses
// the same normalizeYear heuristic as the resolver; filenames are derived
// from the URL path. PermanentError on one candidate is caught and
// skipped (same semantics as the resolver-driven path), so one stale URL
// in the batch doesn't abandon the rest.
// Item accepted by archiveManualUrls: a URL and optional explicit cds_year.
// The caller (typically the Playwright URL collector) knows the year from
// the link text or surrounding page context, which is NOT recoverable from
// opaque share-viewer URLs like Box /s/<id> or Drive /file/d/<id>. If
// `year` is omitted, archiveManualUrls falls back to URL+filename parsing.
export interface ManualUrlItem {
  url: string;
  year?: string;
}

export async function archiveManualUrls(
  supabase: SupabaseClient,
  school: SchoolInput,
  items: (string | ManualUrlItem)[],
  // options.source_provenance lets callers tag the resulting
  // cds_documents row with the right provenance value. Mirror ingest
  // scripts pass 'mirror_college_transitions' (or similar); the
  // default undefined falls through to fileSourceArrival's
  // 'school_direct' default, which is correct for the existing
  // manual_urls.yaml / Playwright-collector call sites where the URLs
  // are the school's own-domain hosts.
  options: { source_provenance?: string } = {},
): Promise<ArchiveOutcome> {
  if (items.length === 0) {
    throw new PermanentError(
      "archiveManualUrls called with empty url list",
      "permanent_other",
    );
  }
  const { normalizeYear } = await import("./year.ts");
  const {
    UNKNOWN_YEAR_SENTINEL,
    rewriteShareUrl,
  } = await import("./resolve.ts");

  const refused = new RefusedUrls();
  const candidates: CandidateOutcome[] = [];
  const skipped: { url: string; reason: string; category: ProbeOutcome }[] = [];
  for (const raw of items) {
    const rawUrl = typeof raw === "string" ? raw : raw.url;
    const explicitYear = typeof raw === "string" ? null : (raw.year ?? null);

    // Rewrite share-viewer / Wayback toolbar URLs into raw-byte form
    // before handing to the downloader.
    const url = rewriteShareUrl(rawUrl);

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      skipped.push({
        url: rawUrl,
        reason: "invalid URL",
        category: "blocked_url",
      });
      continue;
    }
    const filename = decodeURIComponent(
      parsedUrl.pathname.split("/").filter(Boolean).pop() ?? "",
    );
    // Year precedence: explicit (from caller) → pre-rewrite URL → post-rewrite
    // URL → filename. Box/Drive opaque-id URLs yield nothing on their own,
    // so the explicit year is the authoritative source for those.
    const year =
      explicitYear ??
      normalizeYear(rawUrl) ??
      normalizeYear(url) ??
      normalizeYear(filename);
    try {
      candidates.push(await archiveOneCandidate(supabase, school, {
        candidate_kind: "single_document",
        url,
        cds_year: year ?? UNKNOWN_YEAR_SENTINEL,
        filename,
        is_section_file: false,
        is_test_artifact: false,
        discovered_via: "direct",
      }, { source_provenance: options.source_provenance, refused }));
    } catch (e) {
      if (e instanceof PermanentError) {
        skipped.push({
          url: rawUrl,
          reason: e.message,
          category: e.category,
        });
        continue;
      }
      // TransientError on one candidate in a manual batch should not
      // abort the whole batch. Mirror ingests submit multi-year URL
      // lists where one bad URL (malformed, temporary DNS blip) would
      // otherwise take down the other 5 legitimate years with it.
      // Treat as skip-and-continue, like PermanentError.
      if (e instanceof TransientError) {
        skipped.push({
          url: rawUrl,
          reason: e.message,
          category: e.category,
        });
        continue;
      }
      throw e;
    }
  }

  if (candidates.length === 0) {
    const reasons = skipped.map((s) => `${s.url}: ${s.reason}`).join("; ");
    throw new PermanentError(
      `all ${skipped.length} manual url(s) failed: ${reasons}`,
      pickAggregateCategory(skipped.map((s) => s.category)),
    );
  }

  const failedCount = skipped.length;
  const first = candidates[0];
  const action = rollupAction(candidates);
  const outcome = schoolOutcome(candidates, failedCount, refused.listed);
  return {
    action,
    outcome,
    held_count: candidates.filter((c) => c.action === "held").length,
    failed_count: failedCount,
    first_error: failedCount > 0 ? skipped[0].reason : null,
    candidates,
    document_id: candidates.length === 1 ? first.document_id : null,
    cds_year: candidates.length === 1 ? first.cds_year : null,
    source_sha256: candidates.length === 1 ? first.source_sha256 : null,
    resolved_url: candidates.length === 1 ? first.resolved_url : null,
    storage_path: candidates.length === 1 ? first.storage_path : null,
  };
}

interface DownloadedSectionPart {
  section: string;
  filename: string;
  source_url: string;
  final_url: string;
  sha256: string;
  storage_path: string;
  size_bytes: number;
  http_last_modified: string | null;
  bytes: Uint8Array;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const hashBuf = await crypto.subtle.digest("SHA-256", copy.buffer as ArrayBuffer);
  return Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// --- Shrinking-refresh guard ---
//
// A refresh replaces a document's current source with new bytes. When the
// new PDF is a fraction of a substantial current PDF it is almost always a
// section file, not a new edition: Utah's seed pointed at
// CDS_2022-2023-D.pdf, and refreshes swapped a complete 29-page 2022-23 CDS
// for 2-page Section A and D files (552 -> 26 fields). Hold those refreshes
// and keep the current source; an operator can still replace it on purpose.
export const SHRINK_GUARD_MIN_CURRENT_PAGES = 10;
export const SHRINK_GUARD_MIN_PAGE_RATIO = 0.4;

export function isShrinkingRefresh(
  currentPages: number | null,
  newPages: number | null,
): boolean {
  if (currentPages == null || newPages == null) return false;
  return currentPages >= SHRINK_GUARD_MIN_CURRENT_PAGES &&
    newPages < currentPages * SHRINK_GUARD_MIN_PAGE_RATIO;
}

export async function pdfPageCount(bytes: Uint8Array): Promise<number | null> {
  try {
    const pdf = await PDFDocument.load(bytes, {
      ignoreEncryption: true,
      updateMetadata: false,
    });
    return pdf.getPageCount();
  } catch {
    return null;
  }
}

async function storedPdfPageCount(
  supabase: SupabaseClient,
  storagePath: string,
): Promise<number | null> {
  if (!storagePath.toLowerCase().endsWith(".pdf")) return null;
  const { data, error } = await supabase.storage.from(SOURCES_BUCKET).download(storagePath);
  if (error || !data) return null;
  return await pdfPageCount(new Uint8Array(await data.arrayBuffer()));
}

// Returns the page counts when the refresh should be held, else null.
async function shrinkingRefreshHold(
  supabase: SupabaseClient,
  currentStoragePath: string | null | undefined,
  newBytes: Uint8Array,
): Promise<{ current_pages: number; new_pages: number } | null> {
  if (!currentStoragePath) return null;
  const newPages = await pdfPageCount(newBytes);
  if (newPages == null) return null;
  const currentPages = await storedPdfPageCount(supabase, currentStoragePath);
  if (!isShrinkingRefresh(currentPages, newPages)) return null;
  return { current_pages: currentPages as number, new_pages: newPages };
}

function logRefreshHeld(
  schoolId: string,
  documentId: string,
  cdsYear: string | null,
  sourceUrl: string,
  hold: { current_pages: number; new_pages: number },
): void {
  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    fn: "archive.ts",
    event: "refresh_held_shrinking",
    school_id: schoolId,
    document_id: documentId,
    cds_year: cdsYear,
    candidate_url: sourceUrl,
    ...hold,
  }));
}

const HTML_EARLY_STRIP_TAGS = [
  "script",
  "style",
  "noscript",
  "svg",
  "iframe",
  "head",
] as const;

const HTML_CHROME_STRIP_TAGS = [
  "nav",
  "footer",
  "aside",
] as const;

function stripTagBlocks(html: string, tags: readonly string[]): string {
  let out = html;
  for (const tag of tags) {
    out = out.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "gi"), "");
  }
  return out;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function extractHtmlFragment(bytes: Uint8Array): string {
  const raw = new TextDecoder("utf-8").decode(bytes)
    .replace(/<!doctype[^>]*>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  // Strip script/style/svg/head before matching <main>/<body> so strings inside
  // inline scripts cannot terminate a container match early.
  const withoutEarly = stripTagBlocks(raw, HTML_EARLY_STRIP_TAGS);
  const mainMatches = [...withoutEarly.matchAll(/<main\b[^>]*>([\s\S]*?)<\/main>/gi)];
  let picked = "";
  if (mainMatches.length === 1 && /<(?:table|h[1-6]|p|li)\b/i.test(mainMatches[0][1])) {
    picked = mainMatches[0][1];
  } else {
    const bodyMatch = withoutEarly.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
    picked = bodyMatch ? bodyMatch[1] : withoutEarly;
  }
  return stripTagBlocks(picked, HTML_CHROME_STRIP_TAGS)
    .replace(/<\/?(?:html|head|body|main|article)\b[^>]*>/gi, "")
    .trim();
}

export function buildHtmlBundle(
  parts: Pick<DownloadedSectionPart, "section" | "final_url" | "bytes">[],
): Uint8Array {
  const sectionsHtml = parts.map((part) => {
    const fragment = extractHtmlFragment(part.bytes);
    return `<section data-cds-section="${escapeHtmlAttr(part.section)}" data-source-url="${escapeHtmlAttr(part.final_url)}">\n${fragment}\n</section>`;
  }).join("\n\n");
  const doc = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Common Data Set</title></head>
<body>
<main>
${sectionsHtml}
</main>
</body>
</html>
`;
  return new TextEncoder().encode(doc);
}

export async function buildPdfBundle(
  parts: Pick<DownloadedSectionPart, "section" | "final_url" | "bytes">[],
): Promise<Uint8Array> {
  const merged = await PDFDocument.create({ updateMetadata: false });
  for (const part of parts) {
    let pdf: PDFDocument;
    try {
      pdf = await PDFDocument.load(part.bytes, { updateMetadata: false });
    } catch (e) {
      throw new PermanentError(
        `section ${part.section} is not a mergeable PDF (${part.final_url}): ${(e as Error).message}`,
        "wrong_content_type",
      );
    }
    const copied = await merged.copyPages(pdf, pdf.getPageIndices());
    for (const page of copied) merged.addPage(page);
  }
  return await merged.save();
}

function packageSourceNotes(
  pkg: ResolvedSectionPackage,
  parts: DownloadedSectionPart[],
  bundleSha256: string,
): Record<string, unknown> {
  return {
    source_package: {
      kind: "section_package",
      assembled_at: new Date().toISOString(),
      bundle_sha256: bundleSha256,
      section_count: parts.length,
      sections: parts.map((p) => p.section),
      package_filename: pkg.filename,
      parts: parts.map((p, index) => ({
        sort_order: index + 1,
        section: p.section,
        filename: p.filename,
        source_url: p.source_url,
        final_url: p.final_url,
        sha256: p.sha256,
        storage_path: p.storage_path,
        size_bytes: p.size_bytes,
        source_http_last_modified: p.http_last_modified,
      })),
    },
  };
}

async function effectiveIpedsIdForSchool(
  supabase: SupabaseClient,
  school: SchoolInput,
  sourceUrl: string | null,
): Promise<string | null> {
  return await resolveInsertIpedsId(
    supabase,
    school.school_id,
    school.ipeds_id ?? null,
    sourceUrl,
  );
}

async function archiveSectionPackage(
  supabase: SupabaseClient,
  school: SchoolInput,
  pkg: ResolvedSectionPackage,
  options: { source_provenance?: string; refused?: RefusedUrls } = {},
): Promise<CandidateOutcome> {
  const expectedExt: "pdf" | "html" = /\.html$/i.test(pkg.filename) ? "html" : "pdf";
  const parts: DownloadedSectionPart[] = [];
  for (const part of pkg.parts) {
    const downloaded = await downloadWithCaps(part.url, part.parent_subpage_url, options.refused);
    const authCategory = authWallOutcome(downloaded.finalUrl);
    if (authCategory) {
      throw new PermanentError(
        `auth-walled: section ${part.section} for ${part.url} redirected to ${downloaded.finalUrl}`,
        authCategory,
      );
    }
    const ext = extForResponse(downloaded.contentType, downloaded.finalUrl, downloaded.bytes);
    if (expectedExt === "pdf" && isTruncatedWaybackPdf(downloaded.finalUrl, downloaded.bytes)) {
      throw new PermanentError(
        `truncated Wayback PDF (missing %%EOF) at ${downloaded.finalUrl}`,
        "wrong_content_type",
      );
    }
    if (ext !== expectedExt) {
      throw new PermanentError(
        `section ${part.section} is ${ext ?? "unknown"}, expected ${expectedExt} at ${downloaded.finalUrl}`,
        "wrong_content_type",
      );
    }
    if (ext === "html") {
      const rejectOutcome = rejectableHtmlSourceOutcome(
        downloaded.bytes,
        downloaded.finalUrl,
        { requireTables: false },
      );
      if (rejectOutcome) {
        throw new PermanentError(
          `rejecting non-CDS HTML section ${part.section} at ${downloaded.finalUrl}: ${rejectOutcome}`,
          rejectOutcome,
        );
      }
    }
    const storagePath = buildSourcePath(
      school.school_id,
      pkg.cds_year,
      downloaded.sha256,
      ext,
    );
    parts.push({
      section: part.section,
      filename: part.filename,
      source_url: part.url,
      final_url: downloaded.finalUrl,
      sha256: downloaded.sha256,
      storage_path: storagePath,
      size_bytes: downloaded.bytes.byteLength,
      http_last_modified: downloaded.httpLastModified,
      bytes: downloaded.bytes,
    });
  }

  // One page served for every section is a single file, not a package.
  if (expectedExt === "html" && new Set(parts.map((p) => p.sha256)).size === 1) {
    const [page] = parts;
    const rejectOutcome = rejectableHtmlSourceOutcome(page.bytes, page.final_url);
    if (rejectOutcome) {
      throw new PermanentError(
        `rejecting non-CDS HTML source at ${page.final_url}: ${rejectOutcome}`,
        rejectOutcome,
      );
    }
    return await fileCandidate(supabase, school, {
      cds_year: pkg.cds_year,
      source_url: page.final_url,
      source_sha256: page.sha256,
      ext: expectedExt,
      source_provenance: options.source_provenance,
      source_http_last_modified: page.http_last_modified,
    }, page.bytes);
  }

  const bundleBytes = expectedExt === "html"
    ? buildHtmlBundle(parts)
    : await buildPdfBundle(parts);
  const sourceUrl = parts[0]?.final_url ?? pkg.url;
  if (expectedExt === "html") {
    const bundleRejectOutcome = rejectableHtmlSourceOutcome(bundleBytes, sourceUrl);
    if (bundleRejectOutcome) {
      throw new PermanentError(
        `rejecting non-CDS HTML bundle for ${pkg.filename} (${sourceUrl}): ${bundleRejectOutcome}`,
        bundleRejectOutcome,
      );
    }
  }
  const bundleSha256 = await sha256Hex(bundleBytes);
  return await fileCandidate(
    supabase,
    school,
    {
      cds_year: pkg.cds_year,
      source_url: sourceUrl,
      source_sha256: bundleSha256,
      ext: expectedExt,
      source_provenance: options.source_provenance,
      source_http_last_modified: null,
      notes: packageSourceNotes(pkg, parts, bundleSha256),
      parts: parts.map((p, index) => ({
        storage_path: p.storage_path,
        sha256: p.sha256,
        notes: {
          sort_order: index + 1,
          section: p.section,
          filename: p.filename,
          source_url: p.source_url,
          final_url: p.final_url,
          size_bytes: p.size_bytes,
          source_http_last_modified: p.http_last_modified,
        },
      })),
    },
    bundleBytes,
    parts,
  );
}

// Files one downloaded candidate and reports it. Nothing is uploaded until the
// database says the year is new (see fileSourceArrival).
async function fileCandidate(
  supabase: SupabaseClient,
  school: SchoolInput,
  arrival: Omit<SourceArrival, "school_id" | "school_name">,
  bytes: Uint8Array,
  parts: DownloadedSectionPart[] = [],
): Promise<CandidateOutcome> {
  const source = { ...arrival, school_id: school.school_id, school_name: school.school_name };
  const filed = await fileSourceArrival(
    supabase,
    source,
    // The directory decides the UNITID (schools.yaml is the fallback); see
    // resolveInsertIpedsId. No sibling-document inheritance.
    () => effectiveIpedsIdForSchool(supabase, school, arrival.source_url),
    async (path) => {
      for (const p of parts) {
        await ensureObjectUploaded(supabase, p.storage_path, p.bytes, arrival.ext);
      }
      await ensureObjectUploaded(supabase, path, bytes, arrival.ext);
    },
    arrival.parts ? undefined : bytes,
  ).catch((e) => {
    if (!(e instanceof HtmlRetentionError)) throw e;
    console.log(JSON.stringify({
      ts: new Date().toISOString(),
      fn: "archive.ts",
      event: "html_retention_failed",
      school_id: school.school_id,
      cds_year: arrival.cds_year,
      error: e.message,
    }));
    throw new RetentionError(`HTML for ${arrival.cds_year} is held but not kept: ${e.message}`);
  });
  if (filed.action === "object_missing") {
    school.onProcessorFault?.();
    throw new PermanentError(
      `stored source ${filed.storage_path} is missing or unreadable; it needs an operator repair`,
    );
  }
  const outcome = {
    document_id: filed.document_id,
    cds_year: filed.cds_year ?? arrival.cds_year,
    source_sha256: filed.source_sha256,
    resolved_url: arrival.source_url,
    storage_path: filed.storage_path,
  };
  if (filed.action !== "held") return { action: filed.action, ...outcome };

  if (school.quarantine && filed.reason === "different_bytes" && filed.hold_id) {
    try {
      await school.quarantine(quarantineReplacement(supabase, filed.hold_id, source, [
        bytes, ...parts.map((p) => p.bytes),
      ]));
    } catch {
      console.warn("quarantine_write_unconfirmed");
    }
  }

  // Tell the reviewer when the new file looks like one section of the old one.
  if (filed.new && filed.reason === "different_bytes" && filed.document_id &&
      filed.storage_path?.endsWith(".pdf") && arrival.ext === "pdf") {
    const pages = await shrinkingRefreshHold(supabase, filed.storage_path, bytes);
    if (pages) {
      logRefreshHeld(school.school_id, filed.document_id, arrival.cds_year, arrival.source_url, pages);
    }
  }
  return {
    action: "held",
    ...outcome,
    held: {
      hold_id: filed.hold_id,
      reason: filed.reason,
      new: filed.new,
      incoming_sha256: arrival.source_sha256,
    },
  };
}

// Archive a single resolved candidate. Shared by archiveOneSchool for
// both the single-candidate direct-doc path and the multi-candidate
// landing-page fan-out. This is the body of the pre-Stage-B
// archiveOneSchool lifted as-is; the outer function just loops.
export async function archiveOneCandidate(
  supabase: SupabaseClient,
  school: SchoolInput,
  resolved: ResolvedCandidate,
  // options.source_provenance propagates into the arrival. Defaults to undefined (→ 'school_direct'
  // via db.ts default), which is correct for the resolver-driven path
  // that archiveOneSchool uses. Mirror ingests pass
  // { source_provenance: 'mirror_college_transitions' } through
  // archiveManualUrls. options.refused holds the addresses this check may not
  // request again.
  options: { source_provenance?: string; refused?: RefusedUrls } = {},
): Promise<CandidateOutcome> {
  if (resolved.candidate_kind === "section_package") {
    return archiveSectionPackage(supabase, school, resolved, options);
  }

  // Download with a hard memory + wall clock cap.
  const { bytes, sha256, contentType, finalUrl, httpLastModified } =
    await downloadThroughPdfViewer(
      resolved.url,
      (u) => downloadWithCaps(u, resolved.parent_subpage_url, options.refused),
    );

  const authCategory = authWallOutcome(finalUrl);
  if (authCategory) {
    throw new PermanentError(
      `auth-walled: download for ${resolved.url} redirected to ${finalUrl}`,
      authCategory,
    );
  }

  // extForResponse tries content-type → URL suffix → magic-byte sniff.
  // The magic-byte path is what rescues Google Drive (serves everything
  // as application/octet-stream) and any other host whose download
  // endpoint doesn't set a canonical Content-Type.
  if (isTruncatedWaybackPdf(finalUrl, bytes)) {
    throw new PermanentError(
      `truncated Wayback PDF (missing %%EOF) at ${finalUrl}`,
      "wrong_content_type",
    );
  }
  let ext = extForResponse(contentType, finalUrl, bytes);
  if (!ext) {
    throw new PermanentError(
      `unknown content type for ${finalUrl}: ${contentType || "(none)"}, bytes do not match PDF/XLSX/DOCX magic`,
      "wrong_content_type",
    );
  }
  // The bytes outrank a binary label, so HTML cannot be filed as another format.
  if (ext !== "html" && isUnsniffedHtml(bytes)) ext = "html";

  if (ext === "html") {
    const rejectOutcome = rejectableHtmlSourceOutcome(bytes, finalUrl);
    if (rejectOutcome) {
      throw new PermanentError(
        `rejecting non-CDS HTML source at ${finalUrl}: ${rejectOutcome}`,
        rejectOutcome,
      );
    }
  }

  // Use the post-redirect URL when persisting provenance. A school may
  // rewrite its hint to a short CDN URL that 302s to the real file; we
  // want to remember the final location, not the entry point. Signed
  // download hosts are the exception (see provenanceUrl).
  const sourceUrl = provenanceUrl(resolved.url, finalUrl);
  return await fileCandidate(supabase, sourceUrl === finalUrl ? school : { ...school, quarantine: undefined }, {
    cds_year: resolved.cds_year,
    source_url: sourceUrl,
    source_sha256: sha256,
    ext,
    source_provenance: options.source_provenance,
    source_http_last_modified: httpLastModified,
  }, bytes);
}

async function handleUpstreamGone(
  supabase: SupabaseClient,
  school: SchoolInput,
  result: Extract<ResolveResult, { kind: "upstream_gone" }>,
): Promise<ArchiveOutcome> {
  const mostRecent = await fetchMostRecentDocumentForSchool(
    supabase,
    school.school_id,
  );
  if (mostRecent) {
    await recordRemoval(supabase, mostRecent.id, result.reason);
  }
  const candidate: CandidateOutcome = {
    action: "marked_removed",
    document_id: mostRecent?.id ?? null,
    cds_year: mostRecent?.cds_year ?? null,
    source_sha256: null,
    resolved_url: null,
    storage_path: null,
  };
  await recordHostingObservation(
    supabase,
    school,
    result.probe,
    undefined,
    "dead_url", // upstream_gone is the dead-url failure mode
    result.reason,
  );
  return {
    action: "marked_removed",
    outcome: "marked_removed",
    held_count: 0,
    failed_count: 0,
    first_error: null,
    candidates: [candidate],
    document_id: candidate.document_id,
    cds_year: candidate.cds_year,
    source_sha256: null,
    resolved_url: null,
    storage_path: null,
  };
}

async function ensureObjectUploaded(
  supabase: SupabaseClient,
  path: string,
  bytes: Uint8Array,
  ext: string,
): Promise<void> {
  if (await objectExists(supabase, path)) return;
  try {
    await uploadSource(supabase, path, bytes, ext);
  } catch (e) {
    throw new TransientError((e as Error).message, "transient");
  }
}

export interface DownloadResult {
  bytes: Uint8Array;
  sha256: string;
  contentType: string;
  finalUrl: string;
  // HTTP Last-Modified header from the source server, parsed to ISO 8601.
  // Null when the host doesn't emit one (e.g., Google Drive, dynamic CDN
  // pages) or when the header doesn't parse as a valid date. Persisted
  // to cds_documents.source_http_last_modified for freshness audits and
  // PRD 019's change-intelligence layer.
  httpLastModified: string | null;
}

// Markers Cloudflare and Imperva inject into challenge response bodies.
// When the WAF response code is anything (200, 403, 503) but the body
// contains one of these strings, the response is a bot challenge — not
// a real document. Detected against the lowercased first 8 KB of body
// bytes. Patterns are deliberately broad enough to catch both the
// classic "Just a moment..." page and the cf-mitigated header path,
// and the Imperva equivalent. False-positive risk is low because real
// CDS PDFs are binary and don't contain these phrases.
const BOT_CHALLENGE_BODY_MARKERS = [
  "just a moment",
  "checking your browser",
  "attention required",
  "cf-mitigated",
  "cf-chl-",
  "__cf_chl_",
  "incapsula incident",
  "verify you are human",
];

// Returns a bot-challenge waf signal name when the response shows a WAF
// fingerprint (header) AND the body matches a known challenge marker.
// Both signals are required: a WAF-fronted PDF is fine on its own; a
// challenge-shaped body without WAF headers is suspicious but ambiguous.
function detectBotChallenge(
  resp: Response,
  bytes: Uint8Array,
): "cloudflare" | "imperva" | null {
  const headers: Record<string, string> = {};
  resp.headers.forEach((v, k) => {
    headers[k.toLowerCase()] = v;
  });
  const waf = inferWaf(headers);
  if (waf !== "cloudflare" && waf !== "imperva") return null;

  // Check the first ~8 KB only. Challenge HTML is small; real PDFs/XLSX
  // start with magic bytes that won't decode cleanly as text — irrelevant
  // because we look for ASCII markers regardless.
  const sniff = bytes.subarray(0, Math.min(bytes.length, 8192));
  let bodyText: string;
  try {
    bodyText = new TextDecoder("utf-8", { fatal: false })
      .decode(sniff)
      .toLowerCase();
  } catch {
    return null;
  }

  for (const marker of BOT_CHALLENGE_BODY_MARKERS) {
    if (bodyText.includes(marker)) return waf;
  }
  // Header-only signal: cf-mitigated: challenge is the canonical
  // Cloudflare bot-challenge response header even when the body is
  // unparseable. inferWaf already saw cf-ray; check the explicit
  // mitigation marker too.
  if ((headers["cf-mitigated"] ?? "").toLowerCase() === "challenge") {
    return waf;
  }
  return null;
}

// Downloads `url`; when the answer is a PDF.js viewer page standing in for
// a .pdf (see pdfViewerRawUrl), downloads the file the page names instead.
// One hop only. The result keeps the page's URL as finalUrl: that is the
// link a reader can open, and the one the school's page lists.
export async function downloadThroughPdfViewer(
  url: string,
  download: (url: string) => Promise<DownloadResult>,
): Promise<DownloadResult> {
  const first = await download(url);
  const rawUrl = pdfViewerRawUrl(first.bytes, first.finalUrl);
  if (!rawUrl) return first;

  const raw = await download(rawUrl);
  const authCategory = authWallOutcome(raw.finalUrl);
  if (authCategory) {
    throw new PermanentError(
      `auth-walled: file named by PDF viewer page at ${first.finalUrl} redirected to ${raw.finalUrl}`,
      authCategory,
    );
  }
  if (new URL(raw.finalUrl).host !== new URL(first.finalUrl).host) {
    throw new PermanentError(
      `PDF viewer page at ${first.finalUrl} names a file that redirects off its host, to ${raw.finalUrl}`,
      "wrong_content_type",
    );
  }
  if (sniffBytesForExt(raw.bytes) !== "pdf") {
    throw new PermanentError(
      `PDF viewer page at ${first.finalUrl} names ${rawUrl}, which is not a PDF`,
      "wrong_content_type",
    );
  }
  console.log(JSON.stringify({
    event: "pdf_viewer_unwrapped",
    page_url: first.finalUrl,
    raw_url: raw.finalUrl,
  }));
  return { ...raw, finalUrl: first.finalUrl };
}

function throwIfRefused(url: string, refused: RefusedUrls): void {
  if (!refused.has(url)) return;
  refused.add(url);
  throw new PermanentError(
    `not requested again after HTTP 403 in this check: ${url}`,
    "http_403",
  );
}

const SHAREPOINT_MAX_HOPS = 10;

// SharePoint anonymous share links hand out a FedAuth cookie on the first
// 302 and only serve the file when it comes back. fetch(redirect:"follow")
// drops Set-Cookie between hops, so for *.sharepoint.com we walk the chain
// by hand, carrying cookies set by the same host. The first off-host hop
// (login.microsoftonline.com, an auth wall) ends the walk and is fetched
// without cookies exactly as before, so authWallOutcome still sees it.
async function walkCookieHops(
  startUrl: string,
  jar: Map<string, string>,
  signal: AbortSignal,
  refused: RefusedUrls,
): Promise<{ resp: Response; finalUrl: string }> {
  let current = startUrl;
  for (let hop = 0; hop <= SHAREPOINT_MAX_HOPS; hop++) {
    throwIfRefused(current, refused);
    const host = new URL(current).host;
    const headers: Record<string, string> = { "User-Agent": USER_AGENT };
    if (jar.size > 0) {
      headers["Cookie"] = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    const resp = await fetch(current, { headers, signal, redirect: "manual" });
    for (const line of resp.headers.getSetCookie()) {
      const pair = line.split(";")[0];
      const eq = pair.indexOf("=");
      if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    const location = resp.headers.get("location");
    if (resp.status < 300 || resp.status >= 400 || !location) {
      return { resp, finalUrl: current };
    }
    await resp.body?.cancel();
    const next = new URL(location, current).toString();
    if (!isSafeUrl(next)) {
      throw new PermanentError(
        `download redirect target blocked as unsafe URL: ${next}`,
        "blocked_url",
      );
    }
    if (new URL(next).host !== host) {
      throwIfRefused(next, refused);
      const off = await fetch(next, {
        headers: { "User-Agent": USER_AGENT },
        signal,
        redirect: "follow",
      });
      return { resp: off, finalUrl: off.url };
    }
    current = next;
  }
  throw new PermanentError(
    `download redirected more than ${SHAREPOINT_MAX_HOPS} times at ${startUrl}`,
    "permanent_other",
  );
}

async function fetchWithSharePointCookies(
  startUrl: string,
  signal: AbortSignal,
  refused: RefusedUrls,
  warmUrl?: string,
): Promise<{ resp: Response; finalUrl: string }> {
  const jar = new Map<string, string>();
  if (
    warmUrl &&
    isSafeUrl(warmUrl) &&
    new URL(warmUrl).hostname.toLowerCase() === new URL(startUrl).hostname.toLowerCase()
  ) {
    const warmed = await walkCookieHops(warmUrl, jar, signal, refused);
    await warmed.resp.body?.cancel();
    if (warmed.resp.status === 403) {
      refused.add(warmUrl, warmed.finalUrl);
      throw new PermanentError(
        `download HTTP 403 (refused) at ${warmUrl}`,
        "http_403",
      );
    }
  }
  return await walkCookieHops(startUrl, jar, signal, refused);
}

export async function downloadWithCaps(
  url: string,
  warmUrl?: string,
  refused: RefusedUrls = new RefusedUrls(),
): Promise<DownloadResult> {
  if (!isSafeUrl(url)) {
    // Resolver should already have rejected this, but double-check at the
    // actual download boundary so there is no single-point-of-failure in
    // SSRF defense.
    throw new PermanentError(`download blocked unsafe URL: ${url}`, "blocked_url");
  }

  throwIfRefused(url, refused);

  let resp: Response;
  let finalUrl: string;
  try {
    const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
    if (new URL(url).hostname.toLowerCase().endsWith(".sharepoint.com")) {
      ({ resp, finalUrl } = await fetchWithSharePointCookies(url, signal, refused, warmUrl));
    } else {
      resp = await fetch(url, {
        headers: { "User-Agent": USER_AGENT },
        signal,
        redirect: "follow",
      });
      finalUrl = resp.url;
    }
  } catch (e) {
    if (e instanceof PermanentError) throw e;
    throw new DownloadError(`download fetch failed: ${(e as Error).message}`, "transient");
  }

  if (!isSafeUrl(finalUrl)) {
    throw new PermanentError(
      `download redirect target blocked as unsafe URL: ${finalUrl}`,
      "blocked_url",
    );
  }

  if (!resp.ok) {
    const outcome = outcomeForDownloadHttpStatus(resp.status);
    if (outcome === "http_403") refused.add(url, finalUrl);
    const msg = outcome === "http_403"
      ? `download HTTP 403 (refused) at ${url}`
      : resp.status === 405
      ? `download HTTP ${resp.status} blocked for automated requests (works in a browser) at ${url}`
      : outcome === "bot_challenge"
      ? `download HTTP ${resp.status} bot challenge at ${url}`
      : `download HTTP ${resp.status} at ${url}`;
    if (downloadHttpStatusIsPermanent(outcome)) {
      throw new PermanentError(msg, outcome);
    }
    throw new DownloadError(msg, outcome);
  }

  const contentType = resp.headers.get("content-type") ?? "";

  // Preflight on Content-Length so a 5 GB file bounces early with a clean
  // permanent error instead of burning wall clock on a doomed download.
  const contentLength = resp.headers.get("content-length");
  if (contentLength) {
    const n = parseInt(contentLength, 10);
    if (!Number.isNaN(n) && n > MAX_SOURCE_BYTES) {
      throw new PermanentError(
        `file exceeds ${MAX_SOURCE_BYTES} bytes (Content-Length ${n}) at ${url}`,
        "file_too_large",
      );
    }
  }

  const reader = resp.body?.getReader();
  if (!reader) throw new DownloadError(`no response body at ${url}`, "transient");

  // Wrap the streaming read in try/catch/finally. A mid-stream abort
  // (timeout signal, connection reset) would otherwise surface as a raw
  // DOMException, bypassing the TransientError/PermanentError classifier
  // that the queue worker's retry logic depends on. Also cancels the
  // reader in all exit paths so the connection is released promptly.
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_SOURCE_BYTES) {
        throw new PermanentError(
          `file exceeds ${MAX_SOURCE_BYTES} bytes (streamed) at ${url}`,
          "file_too_large",
        );
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof PermanentError) throw e;
    throw new DownloadError(`download read failed: ${(e as Error).message}`, "transient");
  } finally {
    try { await reader.cancel(); } catch { /* ignore */ }
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  // Bot-challenge detection runs against the assembled body before SHA
  // and any storage write. A WAF challenge response that we mistook for
  // a real document would (a) get a sha256 that's stable across attempts
  // (the challenge HTML rarely changes) and (b) propagate downstream as
  // a "successful" archive of garbage bytes. Catching it here is the
  // right boundary: zero bytes get stored, zero artifacts get written,
  // and the failure is classified specifically enough that the operator
  // notification path can target it.
  const wafChallenge = detectBotChallenge(resp, bytes);
  if (wafChallenge) {
    throw new PermanentError(
      `${wafChallenge} bot challenge at ${finalUrl} (HTTP ${resp.status})`,
      "bot_challenge",
    );
  }

  const hashBuf = await crypto.subtle.digest("SHA-256", bytes);
  const hashBytes = new Uint8Array(hashBuf);
  const sha256 = Array.from(hashBytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  // Parse HTTP Last-Modified to ISO 8601. RFC 7231 dates round-trip
  // through `new Date(str).toISOString()` cleanly; an invalid header
  // value yields NaN and we drop it. Many hosts (Google Drive's
  // usercontent endpoint, dynamic CDN pages) emit no Last-Modified
  // at all — null is the correct value there.
  const lastModRaw = resp.headers.get("last-modified");
  let httpLastModified: string | null = null;
  if (lastModRaw) {
    const parsed = new Date(lastModRaw);
    if (!Number.isNaN(parsed.getTime())) {
      httpLastModified = parsed.toISOString();
    }
  }

  return {
    bytes,
    sha256,
    contentType,
    finalUrl,
    httpLastModified,
  };
}
