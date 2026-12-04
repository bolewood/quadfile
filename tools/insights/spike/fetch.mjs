#!/usr/bin/env node
// Read-only data pull for the PRD 041 spike. Writes one bundle JSON to
// scratch/prd041-spike/ (gitignored); build.ts turns it into fact sheets.
//
//   node fetch.mjs corpus            # manifest, cds_fields, IPEDS, Scorecard for every CDS school
//   node fetch.mjs cohort cohort.json  # canonical + LLM-fallback artifacts for the 20 cohort schools
//   node fetch.mjs api cohort.json     # public /api/schools/{id}/facts, for the parity table
//
// Every response is cached (supabase-read.mjs), so a rerun makes no reads.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { get, getAll, inList, SCRATCH, stats } from "./supabase-read.mjs";

export const C1_FIELDS = [
  ...Array.from({ length: 30 }, (_, i) => `C.${101 + i}`),
  "C.1T01", "C.1T02", "C.1T03",
];
export const OTHER_FIELDS = ["C.901", "C.902", "C.903", "C.904", "C.905", "C.907", "C.914", "C.916", "B.2201", "B.2202", "B.2203", "H.211"];
const IPEDS_KEYS = [
  "applicants_total", "admissions_total", "open_admissions_policy", "sector", "degree_granting_status",
  "retention_rate_full_time", "total_price_in_state_on_campus", "total_price_out_of_state_on_campus",
];
const PUBLIC_EXCLUDED_STATUSES = ["withdrawn", "verified_absent"]; // queries.ts PUBLIC_EXCLUDED_STATUSES

const chunk = (xs, n) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

async function corpus() {
  const manifest = await getAll(
    "cds_manifest?select=document_id,school_id,school_name,ipeds_id,canonical_year,extraction_status,data_quality_flag,sub_institutional,source_storage_path,source_format" +
      `&canonical_year=gte.2019-20&removed_at=is.null&participation_status=not.in.(${PUBLIC_EXCLUDED_STATUSES.join(",")})` +
      "&order=document_id",
  );
  console.error(`manifest rows: ${manifest.length}`);
  const fields = await getAll(
    "cds_fields?select=document_id,school_id,ipeds_id,canonical_year,year_start,schema_version,producer,field_id,value_text,value_num" +
      `&field_id=in.(${[...C1_FIELDS, ...OTHER_FIELDS].join(",")})&year_start=gte.2019&sub_institutional=is.null&order=document_id,field_id`,
  );
  console.error(`cds_fields rows: ${fields.length}`);
  const browser = await getAll(
    "school_browser_rows?select=document_id,school_id,canonical_year,year_start,applied,admitted,enrolled_first_year&sub_institutional=is.null&order=document_id",
  );
  console.error(`browser rows: ${browser.length}`);
  const crosswalk = await getAll("institution_slug_crosswalk?select=school_id,alias,is_primary,ipeds_id&order=alias");
  const ipedsIds = [...new Set(manifest.map((r) => r.ipeds_id).filter(Boolean))].sort();
  console.error(`ipeds ids: ${ipedsIds.length}`);
  const directory = [];
  const scorecard = [];
  const ipeds = [];
  for (const ids of chunk(ipedsIds, 120)) {
    directory.push(...(await get(`institution_directory?select=ipeds_id,school_id,school_name,state,control,main_campus&ipeds_id=in.${inList(ids)}`)));
    scorecard.push(...(await get(
      `scorecard_summary?select=ipeds_id,scorecard_data_year,carnegie_basic,avg_net_price,earnings_10yr_median,enrollment&ipeds_id=in.${inList(ids)}`,
    )));
    ipeds.push(...(await getAll(
      "ipeds_facts?select=ipeds_id,field_key,data_year,collection_year,value_numeric,value_label,source_table,source_variable,source_title,release_type,public_visible" +
        `&ipeds_id=in.${inList(ids)}&field_key=in.(${IPEDS_KEYS.join(",")})&data_year=gte.2018&order=ipeds_id,field_key,data_year`,
    )));
  }
  console.error(`directory ${directory.length}, scorecard ${scorecard.length}, ipeds ${ipeds.length}`);
  return { fetched_at: new Date().toISOString(), manifest, fields, browser, crosswalk, directory, scorecard, ipeds };
}

const ARTIFACT_SELECT = [
  "id", "document_id", "kind", "producer", "producer_version", "schema_version", "created_at",
  "values:notes->values", "notes_schema_version:notes->>schema_version", "markdown:notes->>markdown",
  "base_artifact_id:notes->>base_artifact_id", "base_producer_version:notes->>base_producer_version",
  "markdown_sha256:notes->>markdown_sha256", "cleaner_version:notes->>cleaner_version",
].join(",");

/** Cohort documents: extracted, 2019-20 or later, for each school and its live aliases. */
function cohortDocuments(corpus, schoolIds) {
  const ids = [];
  for (const schoolId of schoolIds) {
    const aliases = corpus.crosswalk.filter((r) => r.school_id === schoolId).map((r) => r.alias);
    for (const d of corpus.manifest) {
      if (![schoolId, ...aliases].includes(d.school_id)) continue;
      if (d.extraction_status !== "extracted" || !/^\d{4}-\d{2}$/.test(d.canonical_year)) continue;
      ids.push(d.document_id);
    }
  }
  return [...new Set(ids)];
}

async function extraFederal(corpus, schoolIds) {
  // Schools with no CDS rows in the corpus (Goshen): federal facts only.
  const known = new Set(corpus.directory.map((r) => r.ipeds_id));
  const ids = [...new Set(corpus.crosswalk.filter((r) => schoolIds.includes(r.school_id) && r.ipeds_id && !known.has(r.ipeds_id)).map((r) => r.ipeds_id))];
  if (!ids.length) return { directory: [], scorecard: [], ipeds: [] };
  return {
    directory: await get(`institution_directory?select=ipeds_id,school_id,school_name,state,control,main_campus&ipeds_id=in.${inList(ids)}`),
    scorecard: await get(`scorecard_summary?select=ipeds_id,scorecard_data_year,carnegie_basic,avg_net_price,earnings_10yr_median,enrollment&ipeds_id=in.${inList(ids)}`),
    ipeds: await getAll(
      "ipeds_facts?select=ipeds_id,field_key,data_year,collection_year,value_numeric,value_label,source_table,source_variable,source_title,release_type,public_visible" +
        `&ipeds_id=in.${inList(ids)}&field_key=in.(${IPEDS_KEYS.join(",")})&data_year=gte.2018&order=ipeds_id,field_key,data_year`,
    ),
  };
}

async function cohort(documentIds) {
  const artifacts = {};
  for (const id of documentIds) {
    // One read per document, canonical and LLM fallback together, 6 s apart.
    const rows = await get(
      `cds_artifacts?select=${ARTIFACT_SELECT}&document_id=eq.${id}&or=(kind.eq.canonical,producer.eq.tier4_llm_fallback)&order=created_at.desc`,
      { gapMs: 6000, artifact: true },
    );
    artifacts[id] = rows;
    process.stderr.write(".");
  }
  process.stderr.write("\n");
  return { fetched_at: new Date().toISOString(), artifacts };
}

/** Public facts API (the site's own reading) for the parity table. Cached; 1 s apart. */
async function apiParity(schoolIds) {
  const out = {};
  const file = join(SCRATCH, "api-facts.json");
  for (const id of schoolIds) {
    let res = null;
    for (let attempt = 0; attempt < 3 && !res; attempt++) {
      try { res = await fetch(`https://www.quadfile.org/api/schools/${id}/facts`); }
      catch { await new Promise((r) => setTimeout(r, 10000)); }
    }
    const body = res?.ok ? await res.json() : null;
    out[id] = body
      ? Object.fromEntries((body.facts ?? []).filter((f) => ["applicants", "admitted", "enrolled_first_year", "acceptance_rate"].includes(f.key))
        .map((f) => [f.key, { value: f.value, canonical_year: f.source?.canonical_year ?? null }]))
      : { error: res?.status ?? "network" };
    await new Promise((r) => setTimeout(r, 1000));
  }
  writeFileSync(file, JSON.stringify(out, null, 1));
}

const mode = process.argv[2];
mkdirSync(SCRATCH, { recursive: true });
if (mode === "corpus") {
  writeFileSync(join(SCRATCH, "corpus.json"), JSON.stringify(await corpus()));
} else if (mode === "cohort") {
  const schoolIds = JSON.parse(readFileSync(process.argv[3], "utf8")).map((r) => r.school_id);
  const corpus = JSON.parse(readFileSync(join(SCRATCH, "corpus.json"), "utf8"));
  const docs = cohortDocuments(corpus, schoolIds);
  console.error(`cohort documents: ${docs.length}`);
  const federal = await extraFederal(corpus, schoolIds);
  writeFileSync(join(SCRATCH, "cohort-artifacts.json"), JSON.stringify({ ...(await cohort(docs)), federal }));
} else if (mode === "api") {
  await apiParity(JSON.parse(readFileSync(process.argv[3], "utf8")).map((r) => r.school_id));
} else {
  console.error("usage: node fetch.mjs corpus | cohort cohort.json");
  process.exit(2);
}
console.error(`network reads ${stats.network} (artifacts ${stats.artifactNetwork}), cached ${stats.cached}`);
