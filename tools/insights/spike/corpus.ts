// Turns the fetched bundle (fetch.mjs) into per-school inputs. Document
// listing follows fetchSchoolDocuments: own + live-alias rows, alias merge
// (school-alias.ts), hidden quality flags removed (public-documents.ts).

import { readFileSync } from "node:fs";
import { mergeAliasDocuments } from "../../../web/src/lib/school-alias.ts";
import { excludeHiddenQualityDocuments } from "../../../web/src/lib/public-documents.ts";
import { campusFiling, combinedFilingNote } from "../../../web/src/lib/campus-filings.ts";
import { academicYearStart, type BrowserCounts, type HistoryExtract } from "../../../web/src/lib/acceptance-history.ts";
import type { FieldValue } from "../../../web/src/lib/types.ts";
import { gatedC1Years, ipedsForFall, type IpedsRow } from "./c1.ts";
import { ipedsAdmissions } from "../../../web/src/lib/c1-hub-gate.ts";
import { readCdsYear, selectivityBand, type CdsYear, type PeerSchool, type RawSeries, type SchoolInput } from "./factsheet.ts";

export type Bundle = {
  manifest: any[];
  fields: any[];
  browser: any[];
  crosswalk: any[];
  directory: any[];
  scorecard: any[];
  ipeds: IpedsRow[];
};

export const loadBundle = (path: string): Bundle => JSON.parse(readFileSync(path, "utf8"));

export type Corpus = ReturnType<typeof indexCorpus>;

export function indexCorpus(b: Bundle) {
  const group = <T>(rows: T[], key: (r: T) => string | null) => {
    const m = new Map<string, T[]>();
    for (const r of rows) { const k = key(r); if (k == null) continue; (m.get(k) ?? m.set(k, []).get(k)!).push(r); }
    return m;
  };
  const fieldsByDoc = group(b.fields, (r: any) => r.document_id);
  const manifestBySchool = group(b.manifest, (r: any) => r.school_id);
  const ipedsById = group(b.ipeds, (r) => r.ipeds_id);
  const aliasesOf = group(b.crosswalk.filter((r: any) => r.alias !== r.school_id), (r: any) => r.school_id);
  const browserByDoc = new Map<string, BrowserCounts>(
    b.browser.map((r: any) => [r.document_id, { applied: r.applied, admitted: r.admitted, enrolled: r.enrolled_first_year }]),
  );
  const directory = new Map<string, any>(b.directory.map((r: any) => [r.ipeds_id, r]));
  const scorecard = new Map<string, any>(b.scorecard.map((r: any) => [r.ipeds_id, r]));
  const canonicalIds = new Set(b.crosswalk.filter((r: any) => r.is_primary).map((r: any) => r.school_id));
  return { b, fieldsByDoc, manifestBySchool, ipedsById, aliasesOf, browserByDoc, directory, scorecard, canonicalIds };
}

/** fetchSchoolDocuments without the network. */
export function schoolDocuments(c: Corpus, schoolId: string): any[] {
  // A campus whose filing belongs to another campus (campus-filings.ts `not_included`)
  // has its file hidden on the site, so it contributes no CDS series, here or as a peer.
  if (campusFiling(schoolId)?.kind === "not_included") return [];
  const aliases = (c.aliasesOf.get(schoolId) ?? []).map((r: any) => r.alias);
  const rows = [schoolId, ...aliases].flatMap((id) => c.manifestBySchool.get(id) ?? []);
  const ipedsId = (c.b.crosswalk.find((r: any) => r.school_id === schoolId && r.is_primary) ?? {}).ipeds_id ?? null;
  return excludeHiddenQualityDocuments(mergeAliasDocuments(schoolId, rows, ipedsId));
}

/** HistoryExtract rebuilt from cds_fields (no markdown; corpus peers only). */
export function extractFromFields(rows: any[]): HistoryExtract | null {
  if (!rows?.length) return null;
  const values: Record<string, FieldValue> = {};
  for (const r of rows) if (r.value_text != null) values[r.field_id] = { value: String(r.value_text) };
  return { values, schemaVersion: rows[0].schema_version ?? null, producer: rows[0].producer ?? null, markdown: null };
}

export function ipedsSeries(c: Corpus, ipedsId: string | null, key: string): RawSeries {
  return (c.ipedsById.get(ipedsId ?? "") ?? [])
    .filter((r) => r.field_key === key && r.value_numeric != null)
    .map((r) => ({ yearStart: r.data_year, value: r.value_numeric as number }))
    .sort((a, b) => a.yearStart - b.yearStart);
}

export function latestIpedsBand(c: Corpus, ipedsId: string | null): string | null {
  const rows = c.ipedsById.get(ipedsId ?? "") ?? [];
  const years = [...new Set(rows.filter((r) => r.field_key === "applicants_total").map((r) => r.data_year))].sort((a, b) => b - a);
  for (const y of years) {
    const { facts } = ipedsForFall(rows, y);
    const adm = ipedsAdmissions(facts as never, ipedsId);
    if (adm.applied && adm.admitted) return selectivityBand(adm.admitted / adm.applied, adm.openAdmission === true);
    if (adm.openAdmission) return selectivityBand(null, true);
  }
  return null;
}

/**
 * One school's input. `extractFor` supplies the extract per document:
 * artifacts for the cohort, cds_fields for corpus peers.
 */
export function schoolInput(
  c: Corpus,
  schoolId: string,
  extractFor: (doc: any) => HistoryExtract | null,
): SchoolInput & { documents: any[] } {
  const documents = schoolDocuments(c, schoolId);
  const ipedsId = documents.find((d) => d.school_id === schoolId && d.ipeds_id)?.ipeds_id ?? documents[0]?.ipeds_id ??
    c.b.crosswalk.find((r: any) => r.school_id === schoolId && r.is_primary)?.ipeds_id ?? null;
  const extracts = new Map<string, HistoryExtract | null>(documents.map((d) => [d.document_id, extractFor(d)]));
  const ipeds = c.ipedsById.get(ipedsId ?? "") ?? [];
  const c1 = gatedC1Years({ schoolId, ipedsId, documents, extracts, browserByDocument: c.browserByDoc, ipeds });

  const cds: CdsYear[] = [];
  const seen = new Set<string>();
  for (const d of documents) {
    const ys = academicYearStart(d.canonical_year);
    if (ys == null || d.extraction_status !== "extracted" || d.sub_institutional != null || seen.has(d.canonical_year)) continue;
    const ex = extracts.get(d.document_id);
    if (!ex) continue;
    seen.add(d.canonical_year);
    cds.push({ year: d.canonical_year, yearStart: ys, documentId: d.document_id, schemaVersion: ex.schemaVersion, producer: ex.producer, values: ex.values });
  }
  const dir = c.directory.get(ipedsId ?? "");
  const sc = c.scorecard.get(ipedsId ?? "");
  return {
    schoolId,
    name: documents[0]?.school_name ?? dir?.school_name ?? schoolId,
    ipedsId,
    control: dir?.control === 1 ? "public" : "private",
    carnegie: sc?.carnegie_basic ?? null,
    c1,
    cds,
    ipeds: {
      retention: ipedsSeries(c, ipedsId, "retention_rate_full_time"),
      priceIn: ipedsSeries(c, ipedsId, "total_price_in_state_on_campus"),
      priceOut: ipedsSeries(c, ipedsId, "total_price_out_of_state_on_campus"),
    },
    scorecard: sc ? { release: sc.scorecard_data_year.replace("-", "–"), avgNetPrice: sc.avg_net_price, earnings10: sc.earnings_10yr_median } : null,
    combinedFilingNote: combinedFilingNote(schoolId),
    documents,
  };
}

/** Peer table for every canonical CDS school, read from cds_fields + IPEDS + Scorecard. */
export function buildPeers(c: Corpus): { peers: PeerSchool[]; inputs: Map<string, ReturnType<typeof schoolInput>> } {
  const peers: PeerSchool[] = [];
  const inputs = new Map<string, ReturnType<typeof schoolInput>>();
  const schoolIds = [...new Set(c.b.manifest.map((r: any) => r.school_id))].filter((id) => c.canonicalIds.has(id)).sort();
  for (const id of schoolIds) {
    const input = schoolInput(c, id, (d) => extractFromFields(c.fieldsByDoc.get(d.document_id) ?? []));
    inputs.set(id, input);
    if (!input.ipedsId) continue;
    const series: PeerSchool["series"] = {};
    const put = (key: string, y: number, v: number) => { (series[key] ??= {})[y] = v; };
    for (const y of input.c1) {
      if (y.status !== "shown" || y.applied == null || y.admitted == null) continue;
      put("cds:admit_rate", y.yearStart, y.admitted / y.applied);
      put("cds:applicants", y.yearStart, y.applied);
      if (y.enrolled != null) put("cds:enrolled_share", y.yearStart, y.enrolled / y.admitted);
    }
    const enrolledBy = new Map(input.c1.filter((y) => y.status === "shown" && y.enrolled != null).map((y) => [y.yearStart, y.enrolled as number]));
    for (const y of input.cds) {
      const r = readCdsYear(y, [], enrolledBy.get(y.yearStart) ?? null);
      if (r.sat != null) put("cds:sat_submit", y.yearStart, r.sat);
      if (r.act != null) put("cds:act_submit", y.yearStart, r.act);
      if (r.b22 != null) put("cds:retention", y.yearStart, r.b22);
      if (r.h211 != null) put("cds:need_grant", y.yearStart, r.h211);
    }
    for (const p of input.ipeds.retention) put("ipeds:retention", p.yearStart, p.value / 100);
    for (const p of input.ipeds.priceIn) { put("ipeds:sticker_price_in_state", p.yearStart, p.value); put("ipeds:sticker_price", p.yearStart, p.value); }
    for (const p of input.ipeds.priceOut) put("ipeds:sticker_price_out_of_state", p.yearStart, p.value);
    const levels: Record<string, number> = {};
    if (input.scorecard?.avgNetPrice) levels.net_price = input.scorecard.avgNetPrice;
    if (input.scorecard?.earnings10) levels.earnings_10yr = input.scorecard.earnings10;
    peers.push({ ipedsId: input.ipedsId, control: input.control, carnegie: input.carnegie, band: latestIpedsBand(c, input.ipedsId), series, levels });
  }
  return { peers, inputs };
}

/** Same-years windows available corpus-wide: CDS 2024-25→2025-26; IPEDS fall 2022→2024 (prices 2022-23→2024-25). */
export const PEER_WINDOWS: Record<string, [number, number]> = {
  "cds:admit_rate": [2024, 2025],
  "cds:applicants": [2024, 2025],
  "cds:enrolled_share": [2024, 2025],
  "cds:sat_submit": [2024, 2025],
  "cds:act_submit": [2024, 2025],
  "cds:retention": [2024, 2025],
  "cds:need_grant": [2024, 2025],
  "ipeds:retention": [2022, 2024],
  "ipeds:sticker_price": [2022, 2024],
  "ipeds:sticker_price_in_state": [2022, 2024],
  "ipeds:sticker_price_out_of_state": [2022, 2024],
};
