// PRD 041: the I/O half of the school_trend_years builder.
//
// Reads PostgREST, assembles each school's inputs exactly as the hub's query
// layer does (web/src/lib/queries.ts), and hands them to the pure
// buildSchoolTrendRows() in web/src/lib/trend-gates.ts. Nothing here decides
// what a number is. The CLI is build_school_trend_years.ts; the tests
// (web/src/lib/trend-builder.test.ts) drive this module with a fake fetch.

import {
  buildSchoolTrendRows,
  IPEDS_ADMISSION_FIELDS,
  IPEDS_TREND_FIELDS,
  VERDICTS,
  VERIFIABLE_METRICS,
  type IpedsHistoryFact,
  type ScorecardLevelMetric,
  type ScorecardLevels,
  type SchoolTrendBuild,
  type StaleVerification,
  type TrendManifestDocument,
  type Verification,
} from "../../web/src/lib/trend-gates.ts";
import { isHistoryCandidate, type BrowserCounts, type HistoryExtract } from "../../web/src/lib/acceptance-history.ts";
import { mergeFallbackValues, type MergeableArtifact } from "../../web/src/lib/extract-merge.ts";
import {
  CANONICAL_MATCH_SELECT,
  newestSources,
  extractionMatchesSource,
  fromMatchRow,
  type SourceRow,
  type SourcedArtifact,
} from "../../web/src/lib/source-match.ts";
import { excludeHiddenQualityDocuments, isPublicParticipation } from "../../web/src/lib/public-documents.ts";
import {
  liveAliasSlugsFor,
  mergeAliasDocuments,
  resolveCanonicalSchoolId,
  type SchoolAliasRow,
} from "../../web/src/lib/school-alias.ts";
import { compareCdsYearDesc } from "../../web/src/lib/format.ts";
import { approvedTrends, cdsHistory, reviewedCells, type HistoryManifest } from "../../web/src/lib/cds-history.ts";
import { readFileSync } from "node:fs";
import retiredSchoolAliases from "../../web/src/data/school-redirects.json";
import type { SchoolTrendYearRow } from "../../web/src/lib/trend-years.ts";

/** PostgREST's max-rows on this project; also the page size for paged reads. */
export const PAGE = 1000;
/** Oldest IPEDS year read; matches ACCEPTANCE_HISTORY_MIN_YEAR_START for CDS. */
export const IPEDS_MIN_DATA_YEAR = 2018;

// ── School lists and public logs ────────────────────────────────────────────

/** Slugs from text separated by newlines or commas; blank entries dropped. Empty text gives []. */
export function parseSchoolList(text: string): string[] {
  return text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
}

/**
 * The --schools-file list (ops-page-refresh.yml writes one id per line). An
 * empty file means zero schools, never the full catalog.
 */
export function readSchoolsFile(path: string): string[] {
  return parseSchoolList(readFileSync(path, "utf8"));
}

/**
 * An error line for a public log: query strings removed (they carry school
 * ids, e.g. school_id=in.(...)) and the text cut short. The full error stays
 * in the local JSON report.
 */
export function redactError(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  // makeRest's "HTTP <status> <url>: <body>": the body can quote a key value, so drop it.
  const http = /HTTP (\d{3}) (\S+?):? /.exec(text + " ");
  if (http) return `HTTP ${http[1]} ${http[2].split("?")[0]}`;
  return text.split("\n")[0].replace(/\?\S*/g, "?…").slice(0, 200);
}

// ── Source checks ───────────────────────────────────────────────────────────

export const VERIFICATIONS_URL = new URL("./verified_values.jsonl", import.meta.url);

/** One JSON object per line. Anything malformed throws, so a bad edit stops the build instead of releasing a held figure. */
export function parseVerifications(text: string): Verification[] {
  return text.split("\n").flatMap((line, i) => {
    if (line.trim() === "") return [];
    const bad = (why: string) => new Error(`verified_values.jsonl line ${i + 1}: ${why}`);
    let v: Verification;
    try {
      v = JSON.parse(line) as Verification;
    } catch {
      throw bad("not JSON");
    }
    for (const key of ["school_id", "document_id", "source_sha256", "extraction_version", "date"] as const) {
      if (typeof v[key] !== "string" || !v[key]) throw bad(`missing ${key}`);
    }
    for (const key of ["year_start", "stored_value", "issue"] as const) {
      if (!Number.isInteger(v[key])) throw bad(`${key} must be an integer`);
    }
    if (!VERIFIABLE_METRICS.includes(v.metric)) throw bad("metric must be applicants, admitted or enrolled");
    if (!VERDICTS.includes(v.verdict)) throw bad("unknown verdict");
    if (v.verdict === "file_matches_stored" && v.file_value !== v.stored_value) throw bad("file_matches_stored needs file_value = stored_value");
    // A proven bad count may have no replacement. This remains a negative
    // check even when stale, and suppresses the yield with its numerator.
    if (v.file_value_basis === "incomplete_enrollment") {
      if (v.verdict !== "stored_wrong" || v.metric !== "enrolled" || v.file_value !== null)
        throw bad("incomplete enrollment needs an enrolled hold without a replacement");
    } else if (v.verdict === "stored_wrong") {
      if (!Number.isInteger(v.file_value) || v.file_value === v.stored_value)
        throw bad("stored_wrong needs a different file_value");
      if (v.file_value_basis !== "printed_total" && v.file_value_basis !== "detail_sum")
        throw bad("stored_wrong needs file_value_basis: printed_total or detail_sum");
    }
    return [v];
  });
}

export function loadVerifications(): Verification[] {
  return parseVerifications(readFileSync(VERIFICATIONS_URL, "utf8"));
}

// ── PostgREST ───────────────────────────────────────────────────────────────

export type Rest = {
  get<T>(path: string): Promise<T>;
  rpc<T>(fn: string, body: unknown): Promise<T>;
};

/** Statuses worth retrying: rate limiting, request timeout, server errors. */
export function retryableStatus(status: number): boolean {
  return status === 429 || status === 408 || status >= 500;
}

export function makeRest(
  baseUrl: string,
  key: string,
  {
    fetchImpl = fetch,
    sleepImpl = sleep,
    attempts = 3,
  }: { fetchImpl?: typeof fetch; sleepImpl?: (ms: number) => Promise<void>; attempts?: number } = {},
): Rest {
  const headers = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  async function request<T>(url: string, init: RequestInit): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const res = await fetchImpl(url, { ...init, headers, signal: AbortSignal.timeout(20_000) });
        if (res.ok) return (await res.json()) as T;
        const body = await res.text();
        const error = new Error(`HTTP ${res.status} ${url}: ${body}`);
        // Other 4xx are the request's fault: retrying cannot help.
        if (!retryableStatus(res.status)) throw Object.assign(error, { fatal: true });
        lastError = error;
      } catch (error) {
        if ((error as { fatal?: boolean }).fatal) throw error;
        lastError = error;
      }
      if (attempt < attempts - 1) await sleepImpl(2_000 * 2 ** attempt);
    }
    throw lastError;
  }
  return {
    get: (path) => request(`${baseUrl}/rest/v1/${path}`, { method: "GET" }),
    rpc: (fn, body) => request(`${baseUrl}/rest/v1/rpc/${fn}`, { method: "POST", body: JSON.stringify(body) }),
  };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Encoded as one query value: an alias such as "w&m" would otherwise split the
// query string at "&" and PostgREST answers 400 (failed to parse filter).
const inList = (ids: readonly string[]) =>
  encodeURIComponent(`in.(${ids.map((id) => `"${id.replace(/"/g, '\\"')}"`).join(",")})`);

/** Every row of a query, page by page. The path's order must end in a unique column. */
export async function paged<T>(rest: Rest, path: string): Promise<T[]> {
  const out: T[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await rest.get<T[]>(`${path}&limit=${PAGE}&offset=${offset}`);
    out.push(...page);
    if (page.length < PAGE) return out;
    if (offset > 200_000) throw new Error(`pagination cap exceeded for ${path}`);
  }
}

/**
 * A one-school read expected to stay well under PostgREST's row cap. A full
 * page means the server may have cut the result short, so fail loudly
 * instead of building from a truncated list.
 */
export async function getUnpaged<T>(rest: Rest, path: string): Promise<T[]> {
  const rows = await rest.get<T[]>(path);
  if (rows.length >= PAGE) {
    throw new Error(`${rows.length} rows from ${path.split("?")[0]}: at or over the ${PAGE}-row cap, possibly truncated`);
  }
  return rows;
}

// ── Alias crosswalk (the same index fetchLiveAliasContext builds) ───────────

type CrosswalkRow = SchoolAliasRow & { ipeds_id: string | null };
export type Crosswalk = { byAlias: Map<string, CrosswalkRow[]>; bySchoolId: Map<string, CrosswalkRow[]> };

export async function loadCrosswalk(rest: Rest): Promise<Crosswalk> {
  const rows = await paged<CrosswalkRow>(
    rest,
    "institution_slug_crosswalk?select=school_id,alias,is_primary,ipeds_id&order=alias,ipeds_id,school_id",
  );
  const byAlias = new Map<string, CrosswalkRow[]>();
  const bySchoolId = new Map<string, CrosswalkRow[]>();
  for (const row of rows) {
    if (!row.alias || !row.school_id) continue;
    byAlias.set(row.alias, [...(byAlias.get(row.alias) ?? []), row]);
    bySchoolId.set(row.school_id, [...(bySchoolId.get(row.school_id) ?? []), row]);
  }
  return { byAlias, bySchoolId };
}

export function aliasContext(crosswalk: Crosswalk, schoolId: string): { aliases: string[]; ipedsId: string | null } {
  const owned = crosswalk.bySchoolId.get(schoolId) ?? [];
  const ipedsId = owned.find((row) => row.is_primary && row.ipeds_id)?.ipeds_id ?? owned.find((row) => row.ipeds_id)?.ipeds_id ?? null;
  const candidates = Array.from(new Set(owned.map((row) => row.alias).filter((a): a is string => Boolean(a) && a !== schoolId)));
  const rows = candidates.flatMap((alias) => crosswalk.byAlias.get(alias) ?? []);
  return { aliases: liveAliasSlugsFor(schoolId, rows, retiredSchoolAliases), ipedsId };
}

/** The slug that serves a manifest school_id; null for a retired alias. */
export function canonicalId(crosswalk: Crosswalk, slug: string): string | null {
  if (retiredSchoolAliases.some((entry: { alias: string }) => entry.alias === slug)) return null;
  return resolveCanonicalSchoolId(slug, crosswalk.byAlias.get(slug) ?? []) ?? slug;
}

// ── Per-school reads ────────────────────────────────────────────────────────

const MANIFEST_COLUMNS =
  "document_id,school_id,school_name,ipeds_id,canonical_year,extraction_status,data_quality_flag,sub_institutional,source_storage_path,source_format,participation_status,removed_at,source_url";

type BrowserRow = {
  document_id: string | null;
  school_id: string | null;
  ipeds_id: string | null;
  canonical_year: string | null;
  sub_institutional: string | null;
  applied: number | null;
  admitted: number | null;
  enrolled_first_year: number | null;
  ed_applicants: number | null;
  ed_admitted: number | null;
};

const num = (v: unknown): number | null => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

type Extract = HistoryExtract & { producerVersion: string | null };

/** Every canonical read another file than the document holds now (#712). */
export const OTHER_FILE = "other_file";

const OLDER_CANONICAL_PAGE = 100;

/**
 * The newest canonical that read the document's current file (#712), as the
 * site picks it (queries.ts currentCanonical).
 */
async function currentCanonical(rest: Rest, documentId: string): Promise<MergeableArtifact | typeof OTHER_FILE | null> {
  const cols = "id,producer,producer_version,notes,created_at";
  const order = "order=created_at.desc,id.desc";
  const [newest] = await rest.get<(MergeableArtifact & { created_at: string })[]>(
    `cds_artifacts?document_id=eq.${documentId}&kind=eq.canonical&${order}&limit=1&select=${cols}`,
  );
  if (!newest) return null;
  const [doc] = await rest.get<{ source_sha256: string | null }[]>(
    `cds_documents?id=eq.${documentId}&select=source_sha256`,
  );
  const matches = (canonical: SourcedArtifact) =>
    extractionMatchesSource(canonical, doc?.source_sha256, (createdAt) =>
      newestSources((from, to) =>
        rest.get<SourceRow[]>(
          `cds_artifacts?document_id=eq.${documentId}&kind=eq.source&created_at=lte.${encodeURIComponent(createdAt)}` +
            `&${order}&offset=${from}&limit=${to - from + 1}&select=sha256,created_at`,
        ),
      ),
    );
  if (await matches(newest)) return newest;
  for (let offset = 0; ; offset += OLDER_CANONICAL_PAGE) {
    const rows = await rest.get<(Record<string, unknown> & { id: string })[]>(
      `cds_artifacts?document_id=eq.${documentId}&kind=eq.canonical&${order}&limit=${OLDER_CANONICAL_PAGE}` +
        `&offset=${offset}&select=${CANONICAL_MATCH_SELECT}`,
    );
    for (const row of rows) {
      if (row.id === (newest as { id?: string }).id || !(await matches(fromMatchRow(row)))) continue;
      const [full] = await rest.get<MergeableArtifact[]>(`cds_artifacts?id=eq.${row.id}&select=${cols}`);
      return full ?? null;
    }
    if (rows.length < OLDER_CANONICAL_PAGE) return OTHER_FILE;
  }
}

/** The extract fetchHistoryExtract (acceptance-history-data.ts) builds: merged values, notes.schema_version, producer, markdown. */
export async function readExtract(rest: Rest, documentId: string): Promise<Extract | typeof OTHER_FILE | null> {
  const cols = "id,producer,producer_version,notes,created_at";
  const canonical = await currentCanonical(rest, documentId);
  if (!canonical || canonical === OTHER_FILE) return canonical;
  const [fallback] = await rest.get<MergeableArtifact[]>(
    `cds_artifacts?document_id=eq.${documentId}&producer=eq.tier4_llm_fallback&order=created_at.desc,id.desc&limit=1&select=${cols}`,
  );
  const notes = (canonical.notes ?? {}) as { schema_version?: string | null; markdown?: string | null };
  return {
    values: mergeFallbackValues(canonical, fallback ?? null),
    schemaVersion: notes.schema_version ?? null,
    producer: canonical.producer ?? null,
    producerVersion: canonical.producer_version ?? null,
    markdown: notes.markdown ?? null,
  };
}

/**
 * The documents a hub lists for a school, in fetchSchoolDocuments' order of
 * operations: drop takedowns (ADR 0008) and removed rows, merge alias slugs,
 * then drop quality-hidden filings.
 */
export function publicSchoolDocuments(
  schoolId: string,
  manifest: TrendManifestDocument[],
  canonicalIpedsId: string | null,
): TrendManifestDocument[] {
  // PostgREST's order=canonical_year.desc is text order, which puts "unknown"
  // above "2025-26" (#651). Never trust the read order: real years newest
  // first, then sentinels, with document_id as a stable tie-break.
  return excludeHiddenQualityDocuments(
    mergeAliasDocuments(schoolId, manifest.filter(isPublicParticipation), canonicalIpedsId),
  ).sort(byCdsYearDesc);
}

/** Real CDS years newest first, "unknown" and malformed years last, then document_id. */
export function byCdsYearDesc<T extends { canonical_year: string | null; document_id: string | null }>(a: T, b: T): number {
  return compareCdsYearDesc(a.canonical_year, b.canonical_year) || (a.document_id ?? "").localeCompare(b.document_id ?? "");
}

/**
 * Projected counts by document, as the hub reads them: alias-merged browser
 * rows (fetchSchoolBrowserHubRows), kept only for documents the page serves
 * (servedFacts).
 */
export function servedBrowserCounts(
  schoolId: string,
  browserRows: BrowserRow[],
  documents: TrendManifestDocument[],
  canonicalIpedsId: string | null,
): Map<string, BrowserCounts> {
  const served = new Set(documents.map((doc) => doc.document_id).filter(Boolean));
  const out = new Map<string, BrowserCounts>();
  // year_start.desc puts null-year ("unknown") rows first in Postgres; order
  // by canonical year here so the map's insertion order matches the hub's.
  for (const row of [...mergeAliasDocuments(schoolId, browserRows, canonicalIpedsId)].sort(byCdsYearDesc)) {
    if (!row.document_id || !served.has(row.document_id)) continue;
    out.set(row.document_id, {
      applied: num(row.applied),
      admitted: num(row.admitted),
      enrolled: num(row.enrolled_first_year),
      edApplicants: num(row.ed_applicants),
      edAdmitted: num(row.ed_admitted),
    });
  }
  return out;
}

export type SchoolResult = {
  school_id: string;
  aliases: string[];
  ipeds_id: string | null;
  documents_public: number;
  documents_hidden: number;
  extracts_read: number;
  build: SchoolTrendBuild;
};

export async function buildSchool(
  rest: Rest,
  crosswalk: Crosswalk,
  schoolId: string,
  {
    delayMs = 0,
    sleepImpl = sleep,
    verifications = loadVerifications(),
  }: { delayMs?: number; sleepImpl?: (ms: number) => Promise<void>; verifications?: readonly Verification[] } = {},
): Promise<SchoolResult> {
  const { aliases, ipedsId: crosswalkIpeds } = aliasContext(crosswalk, schoolId);
  const slugs = [schoolId, ...aliases];

  const manifest = await getUnpaged<TrendManifestDocument>(
    rest,
    `cds_manifest?school_id=${inList(slugs)}&select=${MANIFEST_COLUMNS}&order=canonical_year.desc,document_id`,
  );
  // Text order lists "unknown" first; publicSchoolDocuments re-sorts with compareCdsYearDesc.
  const documents = publicSchoolDocuments(schoolId, manifest, crosswalkIpeds);
  const ipedsId = documents.find((doc) => doc.ipeds_id)?.ipeds_id ?? null;
  const has = documents.length > 0;

  const browserRows = has
    ? await getUnpaged<BrowserRow>(
        rest,
        `school_browser_rows?school_id=${inList(slugs)}&sub_institutional=is.null` +
          "&select=document_id,school_id,ipeds_id,canonical_year,sub_institutional,applied,admitted,enrolled_first_year,ed_applicants,ed_admitted" +
          "&order=year_start.desc,document_id",
      )
    : [];
  const browserByDocument = servedBrowserCounts(schoolId, browserRows, documents, crosswalkIpeds);

  const federalFacts = has
    ? await getUnpaged<{ field_key: string; value_numeric: number | null; value_label: string | null; data_year: number }>(
        rest,
        `school_facts_unified?school_id=eq.${encodeURIComponent(schoolId)}&select=field_key,value_numeric,value_label,data_year`,
      )
    : [];
  const ipedsHistory =
    has && ipedsId
      ? await getUnpaged<IpedsHistoryFact>(
          rest,
          `ipeds_facts?ipeds_id=eq.${ipedsId}&field_key=${inList([...Object.keys(IPEDS_TREND_FIELDS), ...IPEDS_ADMISSION_FIELDS])}` +
            `&public_visible=is.true&data_year=gte.${IPEDS_MIN_DATA_YEAR}` +
            "&select=field_key,data_year,collection_year,value_numeric,release_type,quality_flag,created_at",
        )
      : [];
  const [scorecard] =
    has && ipedsId
      ? await rest.get<ScorecardLevels[]>(
          `scorecard_summary?ipeds_id=eq.${ipedsId}&select=*`,
        )
      : [];

  // PRD 050: each Scorecard level carries its own period, joined on the row's release.
  const periods = scorecard?.release_id
    ? await getUnpaged<{ column_name: ScorecardLevelMetric; period_label: string }>(
        rest,
        `scorecard_field_provenance?release_id=eq.${encodeURIComponent(scorecard.release_id)}` +
          `&column_name=${inList(["avg_net_price", "earnings_10yr_median"])}&select=column_name,period_label`,
      )
    : [];

  // One extract read per candidate document, one at a time: the production
  // database is small and back-to-back artifact reads have taken it down.
  const extracts = new Map<string, Extract | null>();
  for (const doc of documents.filter(isHistoryCandidate)) {
    const id = doc.document_id as string;
    const extract = await readExtract(rest, id);
    if (extract === OTHER_FILE) {
      // #712: counts as pending, and its projected counts came from that read.
      doc.extraction_status = "extraction_pending";
      browserByDocument.delete(id);
    } else {
      extracts.set(id, extract && {
        ...extract,
        values: reviewedCells(doc as TrendManifestDocument & HistoryManifest, extract.values),
      });
    }
    if (delayMs > 0) await sleepImpl(delayMs);
  }

  const checks = verifications.filter((check) => slugs.includes(check.school_id));
  const checked = Array.from(new Set(checks.map((check) => check.document_id)));
  const sources = checked.length
    ? await getUnpaged<{ id: string; source_sha256: string | null }>(rest, `cds_documents?id=${inList(checked)}&select=id,source_sha256`)
    : [];

  const build = buildSchoolTrendRows({
    verifications: checks,
    sourceSha256: new Map(sources.map((doc) => [doc.id, doc.source_sha256])),
    schoolId,
    documents,
    extracts,
    browserByDocument,
    federalFacts: federalFacts.map((f) => ({ ...f, value_numeric: num(f.value_numeric) })),
    ipedsHistory: ipedsHistory.map((f) => ({ ...f, value_numeric: num(f.value_numeric) })),
    scorecard: scorecard
      ? {
          scorecard_data_year: scorecard.scorecard_data_year,
          release_id: scorecard.release_id,
          is_current_release: scorecard.is_current_release,
          avg_net_price: num(scorecard.avg_net_price),
          earnings_10yr_median: num(scorecard.earnings_10yr_median),
          periods: Object.fromEntries(periods.map((p) => [p.column_name, p.period_label])),
        }
      : null,
  });
  build.rows = approvedTrends(build.rows, cdsHistory(schoolId, documents as (TrendManifestDocument & HistoryManifest)[]));
  return {
    school_id: schoolId,
    aliases,
    ipeds_id: ipedsId,
    documents_public: documents.length,
    documents_hidden: manifest.length - documents.length,
    extracts_read: extracts.size,
    build,
  };
}

/**
 * Every canonical school with a public filing. Paged on (school_id,
 * document_id): ordering on school_id alone ties across many rows per school,
 * and Postgres may then return a page boundary differently on each request,
 * skipping a school that the full-catalog prune would then delete.
 */
export async function catalogSchoolIds(rest: Rest, crosswalk: Crosswalk): Promise<string[]> {
  const rows = await paged<{ school_id: string }>(
    rest,
    "cds_manifest?select=school_id&participation_status=not.in.(withdrawn,verified_absent)&removed_at=is.null&order=school_id,document_id",
  );
  const ids = new Set<string>();
  for (const { school_id } of rows) {
    const canonical = canonicalId(crosswalk, school_id);
    if (canonical) ids.add(canonical);
  }
  return Array.from(ids).sort();
}

// ── Run ─────────────────────────────────────────────────────────────────────

export function summarize(results: SchoolResult[]) {
  const rows: SchoolTrendYearRow[] = results.flatMap((r) => r.build.rows);
  const count = (key: (row: SchoolTrendYearRow) => string) => {
    const out: Record<string, number> = {};
    for (const row of rows) out[key(row)] = (out[key(row)] ?? 0) + 1;
    return Object.fromEntries(Object.entries(out).sort());
  };
  const years = results.flatMap((r) => r.build.years.map((y) => ({ school_id: r.school_id, ...y })));
  const passedApplicants = new Set(
    rows
      .filter((row) => row.source === "cds" && row.metric_key === "applicants" && row.gate_status === "passed")
      .map((row) => `${row.school_id}|${row.academic_year}`),
  );
  return {
    schools: results.length,
    rows: rows.length,
    passed: rows.filter((r) => r.gate_status === "passed").length,
    suppressed: rows.filter((r) => r.gate_status === "suppressed").length,
    by_metric_status: count((r) => `${r.metric_key}|${r.source}|${r.gate_status}`),
    by_reason: count((r) => `${r.metric_key}|${r.gate_reason}`),
    cds_years: years.length,
    // Years where the hub gate kept a number different from /acceptance-rate's
    // (the gate preferred the projected row, which IPEDS corroborated). These
    // are existing surface differences the table makes visible, not new ones.
    c1_differs_from_acceptance_history: years.filter((y) => y.historyAgrees === false),
    // Years /acceptance-rate shows that the hub gate withholds, and the reverse.
    c1_suppressed_but_on_acceptance_history: years.filter((y) => y.inAcceptanceHistory && y.historyAgrees == null),
    c1_shown_but_not_on_acceptance_history: years.filter(
      (y) => !y.inAcceptanceHistory && passedApplicants.has(`${y.school_id}|${y.year}`),
    ),
  };
}

export type RunOptions = {
  /** Requested slugs, or null for the full catalog. */
  schools: string[] | null;
  apply: boolean;
  delayMs: number;
  limit: number | null;
  /**
   * Public-log mode (ops-page-refresh.yml): no line names a school. The
   * per-school progress lines and slug warnings become counts; the report
   * still lists every school.
   */
  quiet?: boolean;
  /** Source checks; defaults to the checked-in verified_values.jsonl. */
  verifications?: readonly Verification[];
  log?: (line: string) => void;
  warn?: (line: string) => void;
  sleepImpl?: (ms: number) => Promise<void>;
};

export async function runBuild(rest: Rest, options: RunOptions) {
  const log = options.log ?? console.log;
  const warn = options.warn ?? console.warn;
  const quiet = Boolean(options.quiet);

  // An empty list is zero schools: never the full catalog, never a prune.
  if (options.schools && options.schools.length === 0) {
    log(`${options.apply ? "APPLY" : "DRY RUN"}: 0 school(s)`);
    return {
      generated_at: new Date().toISOString(),
      mode: options.apply ? "apply" : "dry-run",
      full_catalog: false,
      pruned: null,
      summary: summarize([]),
      failures: [] as { school_id: string; error: string }[],
      stale_verifications: [] as StaleVerification[],
      schools: [] as SchoolResult[],
    };
  }

  const crosswalk = await loadCrosswalk(rest);

  let schoolIds: string[];
  if (options.schools) {
    schoolIds = [];
    const slugNotes = { retired: 0, notInCrosswalk: 0, aliases: 0 };
    for (const slug of options.schools) {
      const canonical = canonicalId(crosswalk, slug);
      if (!canonical) {
        slugNotes.retired++;
        if (!quiet) warn(`skip ${slug}: retired alias`);
        continue;
      }
      if (!crosswalk.byAlias.has(canonical)) {
        // Not an error (a school can have documents before it has a crosswalk
        // row), but a mistyped slug would otherwise build zero rows silently.
        slugNotes.notInCrosswalk++;
        if (!quiet) warn(`warning: ${slug} is not in institution_slug_crosswalk; check the slug`);
      } else if (canonical !== slug) {
        slugNotes.aliases++;
        if (!quiet) warn(`${slug} is an alias of ${canonical}; building ${canonical}`);
      }
      schoolIds.push(canonical);
    }
    schoolIds = Array.from(new Set(schoolIds));
    if (quiet && (slugNotes.retired || slugNotes.notInCrosswalk || slugNotes.aliases)) {
      warn(
        `slugs: ${slugNotes.retired} retired alias(es) skipped, ${slugNotes.aliases} alias(es) built as their school, ` +
          `${slugNotes.notInCrosswalk} not in institution_slug_crosswalk`,
      );
    }
  } else {
    schoolIds = await catalogSchoolIds(rest, crosswalk);
  }
  const fullCatalog = !options.schools && options.limit == null;
  if (options.limit != null) schoolIds = schoolIds.slice(0, options.limit);

  // Read once, before any write: a malformed file stops the run here.
  const verifications = options.verifications ?? loadVerifications();

  log(`${options.apply ? "APPLY" : "DRY RUN"}: ${schoolIds.length} school(s)`);
  const results: SchoolResult[] = [];
  const failures: { school_id: string; error: string }[] = [];
  for (const [i, schoolId] of schoolIds.entries()) {
    try {
      const result = await buildSchool(rest, crosswalk, schoolId, {
        delayMs: options.delayMs,
        sleepImpl: options.sleepImpl,
        verifications,
      });
      if (options.apply) {
        await rest.rpc("replace_school_trend_years", { p_school_id: schoolId, p_rows: result.build.rows });
      }
      results.push(result);
      const passed = result.build.rows.filter((r) => r.gate_status === "passed").length;
      if (!quiet) {
        log(
          `[${i + 1}/${schoolIds.length}] ${schoolId}: ${result.build.rows.length} rows (${passed} passed), ` +
            `${result.documents_public} public docs, ${result.extracts_read} extracts`,
        );
      }
    } catch (error) {
      failures.push({ school_id: schoolId, error: String(error) });
      if (quiet) warn(`[${i + 1}/${schoolIds.length}] FAILED ${redactError(error)}`);
      else warn(`[${i + 1}/${schoolIds.length}] ${schoolId}: FAILED ${String(error)}`);
    }
  }

  // Prune only after a complete, error-free full-catalog apply: a school
  // missing from the list for any other reason would lose its rows.
  let pruned: number | null = null;
  if (options.apply && fullCatalog) {
    if (failures.length > 0) warn(`not pruning: ${failures.length} school(s) failed`);
    else pruned = await rest.rpc<number>("prune_school_trend_years", { p_keep_school_ids: schoolIds });
  }

  // A full-catalog run also catches a check whose school no longer builds at all (renamed, removed).
  const staleVerifications: StaleVerification[] = [
    ...results.flatMap((r) => r.build.staleVerifications ?? []),
    ...(fullCatalog
      ? verifications
          .filter((v) => !results.some((r) => [r.school_id, ...r.aliases].includes(v.school_id)) && !failures.some((f) => f.school_id === v.school_id))
          .map((v) => ({ ...v, why: "school not built" }))
      : []),
  ];
  if (staleVerifications.length > 0) {
    warn(`${staleVerifications.length} stale verification(s): a stale stored_wrong or wrong_document stays held, a stale match leaves the gate's decision; see stale_verifications in the report`);
  }

  return {
    generated_at: new Date().toISOString(),
    mode: options.apply ? "apply" : "dry-run",
    full_catalog: fullCatalog,
    pruned,
    summary: summarize(results),
    failures,
    stale_verifications: staleVerifications,
    schools: results,
  };
}
