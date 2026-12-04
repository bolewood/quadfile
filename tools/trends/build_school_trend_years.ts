#!/usr/bin/env node
// PRD 041: build public.school_trend_years.
//
// A thin I/O shell. Every gate and every row comes from web/src/lib
// (trend-gates.ts, which calls c1-hub-gate.ts, acceptance-history.ts and
// campus-filings.ts), imported as TypeScript through ./register-ts.mjs, so
// the table holds the numbers the site's own code computes. Nothing here
// decides what a number is.
//
// Dry run is the default: it reads, builds, and writes a JSON report to
// scratch/trends/. --apply writes through the replace_school_trend_years RPC
// with the service-role key, one school per transaction.
//
//   node --import ./tools/trends/register-ts.mjs tools/trends/build_school_trend_years.ts \
//     --schools harvard,unc,earlham
//
// See tools/trends/README.md.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import {
  buildSchoolTrendRows,
  IPEDS_TREND_FIELDS,
  type IpedsHistoryFact,
  type ScorecardLevels,
  type SchoolTrendBuild,
  type TrendManifestDocument,
} from "../../web/src/lib/trend-gates.ts";
import { isHistoryCandidate, type BrowserCounts, type HistoryExtract } from "../../web/src/lib/acceptance-history.ts";
import { mergeFallbackValues, type MergeableArtifact } from "../../web/src/lib/extract-merge.ts";
import { isPublicParticipation, isPubliclyListedDocument } from "../../web/src/lib/public-documents.ts";
import {
  liveAliasSlugsFor,
  mergeAliasDocuments,
  resolveCanonicalSchoolId,
  type SchoolAliasRow,
} from "../../web/src/lib/school-alias.ts";
import retiredSchoolAliases from "../../web/src/data/school-redirects.json";
import type { SchoolTrendYearRow } from "../../web/src/lib/trend-years.ts";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const PAGE = 1000;
/** Oldest IPEDS year read; matches ACCEPTANCE_HISTORY_MIN_YEAR_START for CDS. */
const IPEDS_MIN_DATA_YEAR = 2018;

type Options = {
  schools: string[] | null;
  apply: boolean;
  delayMs: number;
  limit: number | null;
  out: string | null;
};

function parseOptions(argv: string[]): Options {
  const { values } = parseArgs({
    args: argv,
    options: {
      schools: { type: "string" },
      apply: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      "delay-ms": { type: "string", default: "1500" },
      limit: { type: "string" },
      out: { type: "string" },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log(
      "Usage: build_school_trend_years.ts [--schools a,b,c] [--limit N] [--delay-ms 1500] [--out path] [--dry-run | --apply]",
    );
    process.exit(0);
  }
  if (values.apply && values["dry-run"]) throw new Error("--apply and --dry-run are exclusive");
  const delayMs = Number(values["delay-ms"]);
  if (!Number.isFinite(delayMs) || delayMs < 0) throw new Error("--delay-ms must be a non-negative number");
  const limit = values.limit == null ? null : Number(values.limit);
  if (limit != null && (!Number.isInteger(limit) || limit <= 0)) throw new Error("--limit must be a positive integer");
  return {
    schools: values.schools ? values.schools.split(",").map((s) => s.trim()).filter(Boolean) : null,
    apply: Boolean(values.apply),
    delayMs,
    limit,
    out: values.out ?? null,
  };
}

// ── PostgREST ───────────────────────────────────────────────────────────────

type Rest = {
  get<T>(path: string): Promise<T>;
  rpc<T>(fn: string, body: unknown): Promise<T>;
};

function makeRest(baseUrl: string, key: string): Rest {
  const headers = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  async function request<T>(url: string, init: RequestInit): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(20_000) });
        if (res.ok) return (await res.json()) as T;
        const body = await res.text();
        // 4xx is the request's fault: retrying cannot help.
        if (res.status < 500) throw Object.assign(new Error(`HTTP ${res.status} ${url}: ${body}`), { fatal: true });
        lastError = new Error(`HTTP ${res.status} ${url}: ${body}`);
      } catch (error) {
        if ((error as { fatal?: boolean }).fatal) throw error;
        lastError = error;
      }
      await sleep(2_000 * 2 ** attempt);
    }
    throw lastError;
  }
  return {
    get: (path) => request(`${baseUrl}/rest/v1/${path}`, { method: "GET" }),
    rpc: (fn, body) => request(`${baseUrl}/rest/v1/rpc/${fn}`, { method: "POST", body: JSON.stringify(body) }),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const inList = (ids: string[]) => `in.(${ids.map((id) => `"${id.replace(/"/g, '\\"')}"`).join(",")})`;

async function paged<T>(rest: Rest, path: string): Promise<T[]> {
  const out: T[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await rest.get<T[]>(`${path}&limit=${PAGE}&offset=${offset}`);
    out.push(...page);
    if (page.length < PAGE) return out;
    if (offset > 200_000) throw new Error(`pagination cap exceeded for ${path}`);
  }
}

// ── Alias crosswalk (the same index fetchLiveAliasContext builds) ───────────

type CrosswalkRow = SchoolAliasRow & { ipeds_id: string | null };
type Crosswalk = { all: CrosswalkRow[]; byAlias: Map<string, CrosswalkRow[]>; bySchoolId: Map<string, CrosswalkRow[]> };

async function loadCrosswalk(rest: Rest): Promise<Crosswalk> {
  const rows = await paged<CrosswalkRow>(
    rest,
    "institution_slug_crosswalk?select=school_id,alias,is_primary,ipeds_id&order=alias,ipeds_id",
  );
  const byAlias = new Map<string, CrosswalkRow[]>();
  const bySchoolId = new Map<string, CrosswalkRow[]>();
  for (const row of rows) {
    if (!row.alias || !row.school_id) continue;
    byAlias.set(row.alias, [...(byAlias.get(row.alias) ?? []), row]);
    bySchoolId.set(row.school_id, [...(bySchoolId.get(row.school_id) ?? []), row]);
  }
  return { all: rows, byAlias, bySchoolId };
}

function aliasContext(crosswalk: Crosswalk, schoolId: string): { aliases: string[]; ipedsId: string | null } {
  const owned = crosswalk.bySchoolId.get(schoolId) ?? [];
  const ipedsId = owned.find((row) => row.is_primary && row.ipeds_id)?.ipeds_id ?? owned.find((row) => row.ipeds_id)?.ipeds_id ?? null;
  const candidates = Array.from(new Set(owned.map((row) => row.alias).filter((a): a is string => Boolean(a) && a !== schoolId)));
  const rows = candidates.flatMap((alias) => crosswalk.byAlias.get(alias) ?? []);
  return { aliases: liveAliasSlugsFor(schoolId, rows, retiredSchoolAliases), ipedsId };
}

function canonicalId(crosswalk: Crosswalk, slug: string): string | null {
  if (retiredSchoolAliases.some((entry: { alias: string }) => entry.alias === slug)) return null;
  return resolveCanonicalSchoolId(slug, crosswalk.byAlias.get(slug) ?? []) ?? slug;
}

// ── Per-school reads ────────────────────────────────────────────────────────

const MANIFEST_COLUMNS =
  "document_id,school_id,school_name,ipeds_id,canonical_year,extraction_status,data_quality_flag,sub_institutional,source_storage_path,source_format,participation_status,removed_at";

type BrowserRow = {
  document_id: string | null;
  school_id: string | null;
  ipeds_id: string | null;
  canonical_year: string | null;
  sub_institutional: string | null;
  extraction_status?: string;
  applied: number | null;
  admitted: number | null;
  enrolled_first_year: number | null;
  ed_applicants: number | null;
  ed_admitted: number | null;
};

type ArtifactLite = MergeableArtifact & { schema_version: string | null };

const num = (v: unknown): number | null => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

async function readExtract(rest: Rest, documentId: string): Promise<HistoryExtract | null> {
  const cols = "id,producer,producer_version,schema_version,notes";
  const [canonical] = await rest.get<ArtifactLite[]>(
    `cds_artifacts?document_id=eq.${documentId}&kind=eq.canonical&order=created_at.desc&limit=1&select=${cols}`,
  );
  if (!canonical) return null;
  const [fallback] = await rest.get<ArtifactLite[]>(
    `cds_artifacts?document_id=eq.${documentId}&producer=eq.tier4_llm_fallback&order=created_at.desc&limit=1&select=${cols}`,
  );
  const notes = (canonical.notes ?? {}) as { schema_version?: string | null; markdown?: string | null };
  // Same shape fetchHistoryExtract (acceptance-history-data.ts) builds.
  return {
    values: mergeFallbackValues(canonical, fallback ?? null),
    schemaVersion: notes.schema_version ?? null,
    producer: canonical.producer ?? null,
    markdown: notes.markdown ?? null,
  };
}

type SchoolResult = {
  school_id: string;
  aliases: string[];
  ipeds_id: string | null;
  documents_public: number;
  documents_hidden: number;
  extracts_read: number;
  build: SchoolTrendBuild;
};

async function buildSchool(rest: Rest, crosswalk: Crosswalk, schoolId: string, delayMs: number): Promise<SchoolResult> {
  const { aliases, ipedsId: crosswalkIpeds } = aliasContext(crosswalk, schoolId);
  const slugs = [schoolId, ...aliases];

  const manifest = await rest.get<TrendManifestDocument[]>(
    `cds_manifest?school_id=${inList(slugs)}&select=${MANIFEST_COLUMNS}&order=canonical_year.desc`,
  );
  // Filter before the alias merge, as fetchSchoolDocuments does: a withdrawn
  // own filing must not win its year's slot over a public alias filing.
  const visible = manifest.filter((doc) => isPublicParticipation(doc) && isPubliclyListedDocument(doc));
  const documents = mergeAliasDocuments(schoolId, visible, crosswalkIpeds);
  const ipedsId = documents.find((doc) => doc.ipeds_id)?.ipeds_id ?? null;

  const browserRows = documents.length
    ? await rest.get<BrowserRow[]>(
        `school_browser_rows?school_id=${inList(slugs)}&sub_institutional=is.null` +
          "&select=document_id,school_id,ipeds_id,canonical_year,sub_institutional,applied,admitted,enrolled_first_year,ed_applicants,ed_admitted" +
          "&order=year_start.desc",
      )
    : [];
  const browserByDocument = new Map<string, BrowserCounts>();
  for (const row of mergeAliasDocuments(schoolId, browserRows, crosswalkIpeds)) {
    if (!row.document_id) continue;
    browserByDocument.set(row.document_id, {
      applied: num(row.applied),
      admitted: num(row.admitted),
      enrolled: num(row.enrolled_first_year),
      edApplicants: num(row.ed_applicants),
      edAdmitted: num(row.ed_admitted),
    });
  }

  const federalFacts = documents.length
    ? await rest.get<{ field_key: string; value_numeric: number | null; value_label: string | null; data_year: number }[]>(
        `school_facts_unified?school_id=eq.${encodeURIComponent(schoolId)}&select=field_key,value_numeric,value_label,data_year`,
      )
    : [];
  const ipedsHistory =
    documents.length && ipedsId
      ? await rest.get<IpedsHistoryFact[]>(
          `ipeds_facts?ipeds_id=eq.${ipedsId}&field_key=${inList(Object.keys(IPEDS_TREND_FIELDS))}` +
            `&public_visible=is.true&data_year=gte.${IPEDS_MIN_DATA_YEAR}` +
            "&select=field_key,data_year,collection_year,value_numeric,release_type,quality_flag,created_at",
        )
      : [];
  const [scorecard] =
    documents.length && ipedsId
      ? await rest.get<ScorecardLevels[]>(
          `scorecard_summary?ipeds_id=eq.${ipedsId}&select=scorecard_data_year,avg_net_price,earnings_10yr_median`,
        )
      : [];

  // One extract read per candidate document, one at a time: the production
  // database is small and back-to-back artifact reads have taken it down.
  const extracts = new Map<string, HistoryExtract | null>();
  for (const doc of documents.filter(isHistoryCandidate)) {
    extracts.set(doc.document_id as string, await readExtract(rest, doc.document_id as string));
    if (delayMs > 0) await sleep(delayMs);
  }

  const build = buildSchoolTrendRows({
    schoolId,
    documents,
    extracts,
    browserByDocument,
    federalFacts: federalFacts.map((f) => ({ ...f, value_numeric: num(f.value_numeric) })),
    ipedsHistory: ipedsHistory.map((f) => ({ ...f, value_numeric: num(f.value_numeric) })),
    scorecard: scorecard
      ? {
          scorecard_data_year: scorecard.scorecard_data_year,
          avg_net_price: num(scorecard.avg_net_price),
          earnings_10yr_median: num(scorecard.earnings_10yr_median),
        }
      : null,
  });
  return {
    school_id: schoolId,
    aliases,
    ipeds_id: ipedsId,
    documents_public: documents.length,
    documents_hidden: manifest.length - visible.length,
    extracts_read: extracts.size,
    build,
  };
}

async function catalogSchoolIds(rest: Rest, crosswalk: Crosswalk): Promise<string[]> {
  const rows = await paged<{ school_id: string }>(
    rest,
    "cds_manifest?select=school_id&participation_status=not.in.(withdrawn,verified_absent)&removed_at=is.null&order=school_id",
  );
  const ids = new Set<string>();
  for (const { school_id } of rows) {
    const canonical = canonicalId(crosswalk, school_id);
    if (canonical) ids.add(canonical);
  }
  return Array.from(ids).sort();
}

// ── Report ──────────────────────────────────────────────────────────────────

function summarize(results: SchoolResult[]) {
  const rows: SchoolTrendYearRow[] = results.flatMap((r) => r.build.rows);
  const count = (key: (row: SchoolTrendYearRow) => string) => {
    const out: Record<string, number> = {};
    for (const row of rows) out[key(row)] = (out[key(row)] ?? 0) + 1;
    return Object.fromEntries(Object.entries(out).sort());
  };
  const years = results.flatMap((r) => r.build.years.map((y) => ({ school_id: r.school_id, ...y })));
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
    // Years /acceptance-rate shows that the hub gate withholds (or the reverse).
    c1_suppressed_but_on_acceptance_history: years.filter((y) => y.inAcceptanceHistory && y.historyAgrees == null),
    c1_shown_but_not_on_acceptance_history: years.filter((y) => !y.inAcceptanceHistory && y.historyAgrees == null &&
      results.find((r) => r.school_id === y.school_id)?.build.rows.some(
        (row) => row.source === "cds" && row.metric_key === "applicants" && row.academic_year === y.year && row.gate_status === "passed",
      )),
  };
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  const baseUrl = (process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
  if (!baseUrl) throw new Error("Set SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL).");
  const key = options.apply
    ? process.env.SUPABASE_SERVICE_ROLE_KEY
    : process.env.SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!key) {
    throw new Error(
      options.apply
        ? "--apply needs SUPABASE_SERVICE_ROLE_KEY."
        : "A dry run reads with the anon key: set SUPABASE_ANON_KEY (or NEXT_PUBLIC_SUPABASE_ANON_KEY).",
    );
  }
  const rest = makeRest(baseUrl, key);
  const crosswalk = await loadCrosswalk(rest);

  let schoolIds: string[];
  if (options.schools) {
    schoolIds = [];
    for (const slug of options.schools) {
      const canonical = canonicalId(crosswalk, slug);
      if (!canonical) console.warn(`skip ${slug}: retired alias`);
      else if (!crosswalk.byAlias.has(canonical)) {
        // Not an error (a school can have documents before it has a crosswalk
        // row), but a mistyped slug would otherwise build zero rows silently.
        console.warn(`warning: ${slug} is not in institution_slug_crosswalk; check the slug`);
        schoolIds.push(canonical);
      } else {
        if (canonical !== slug) console.warn(`${slug} is an alias of ${canonical}; building ${canonical}`);
        schoolIds.push(canonical);
      }
    }
    schoolIds = Array.from(new Set(schoolIds));
  } else {
    schoolIds = await catalogSchoolIds(rest, crosswalk);
  }
  const fullCatalog = !options.schools && options.limit == null;
  if (options.limit != null) schoolIds = schoolIds.slice(0, options.limit);

  console.log(`${options.apply ? "APPLY" : "DRY RUN"}: ${schoolIds.length} school(s)`);
  const results: SchoolResult[] = [];
  const failures: { school_id: string; error: string }[] = [];
  for (const [i, schoolId] of schoolIds.entries()) {
    try {
      const result = await buildSchool(rest, crosswalk, schoolId, options.delayMs);
      results.push(result);
      if (options.apply) {
        await rest.rpc("replace_school_trend_years", { p_school_id: schoolId, p_rows: result.build.rows });
      }
      const passed = result.build.rows.filter((r) => r.gate_status === "passed").length;
      console.log(
        `[${i + 1}/${schoolIds.length}] ${schoolId}: ${result.build.rows.length} rows (${passed} passed), ` +
          `${result.documents_public} public docs, ${result.extracts_read} extracts`,
      );
    } catch (error) {
      failures.push({ school_id: schoolId, error: String(error) });
      console.error(`[${i + 1}/${schoolIds.length}] ${schoolId}: FAILED ${String(error)}`);
    }
  }

  let pruned: number | null = null;
  if (options.apply && fullCatalog) {
    if (failures.length > 0) console.warn(`not pruning: ${failures.length} school(s) failed`);
    else pruned = await rest.rpc<number>("prune_school_trend_years", { p_keep_school_ids: schoolIds });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const out = options.out ?? join(ROOT, "scratch", "trends", `school_trend_years-${stamp}.json`);
  await mkdir(dirname(out), { recursive: true });
  const report = {
    generated_at: new Date().toISOString(),
    mode: options.apply ? "apply" : "dry-run",
    full_catalog: fullCatalog,
    pruned,
    summary: summarize(results),
    failures,
    schools: results,
  };
  await writeFile(out, `${JSON.stringify(report, null, 2)}\n`);
  const s = report.summary;
  console.log(
    `rows ${s.rows} (passed ${s.passed}, suppressed ${s.suppressed}); ` +
      `C1 vs /acceptance-rate: ${s.c1_differs_from_acceptance_history.length} differ, ` +
      `${s.c1_suppressed_but_on_acceptance_history.length} withheld here but shown there, ` +
      `${s.c1_shown_but_not_on_acceptance_history.length} shown here only; failures ${failures.length}`,
  );
  console.log(`report: ${out}`);
  if (failures.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
