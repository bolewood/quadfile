// The builder applies reviewed C1 answers through the same rule as the school
// page. Fictional school and filings; run from web/ (see vitest.config.ts).
import { expect, it, vi } from "vitest";

const history = vi.hoisted(() => ({}) as Record<string, Record<string, unknown>>);
vi.mock("../../web/src/data/cds-history.json", () => ({ default: history }));

import { buildSchool, makeRest } from "./trend-builder.ts";

const SCHOOL = "x-college", ID = "x-2022", SHA = "a".repeat(64);
const document = {
  document_id: ID, school_id: SCHOOL, school_name: "X College", ipeds_id: "100001", canonical_year: "2022-23",
  extraction_status: "extracted", data_quality_flag: null, sub_institutional: null, source_format: "pdf_flat",
  source_storage_path: `x/${SHA}.pdf`, participation_status: "published", removed_at: null,
};
const cells = { "C.101": 500, "C.102": 500, "C.104": 130, "C.105": 140, "C.107": 45, "C.108": 45, "C.116": 1000, "C.117": 270, "C.118": 90 };
const artifact = {
  id: "a", document_id: ID, kind: "canonical", producer: "tier4_docling", producer_version: "1", created_at: "2026-01-01T00:00:00Z",
  notes: {
    source_sha256: SHA, schema_version: "2025-26", markdown: null,
    values: Object.fromEntries(Object.entries(cells).map(([id, value]) => [id, { value: String(value) }])),
  },
};

const rest = makeRest("https://db.test", "key", {
  sleepImpl: async () => {},
  fetchImpl: (async (input: string) => {
    const url = new URL(input), table = url.pathname.split("/").pop();
    const first = Number(url.searchParams.get("offset") ?? 0) === 0;
    return Response.json(!first ? [] : table === "cds_manifest" ? [document]
      : table === "cds_artifacts" && url.searchParams.get("kind") !== "eq.cleaned" ? [artifact]
      : table === "cds_documents" ? [{ id: ID, source_sha256: SHA }] : []);
  }) as unknown as typeof fetch,
});

/** CDS values by metric, built with one reviewed topic; no argument means no review. */
const build = async (extra?: Record<string, unknown>) => {
  delete history[SCHOOL];
  const field = (value: number) => ({ value, status: "Reported" });
  if (extra) history[SCHOOL] = { [ID]: { year: "2022-23", pdf: SHA, edition: "b".repeat(64), topics: [{
    topic: "C1", period: "Fall 2022", pages: [1], path: null, reason: null, share: 0.18,
    fields: { applied: field(1000), admitted: field(180), enrolled: field(90) }, ...extra,
  }] } };
  const { build: result } = await buildSchool(rest, { byAlias: new Map(), bySchoolId: new Map() }, SCHOOL);
  return Object.fromEntries(result.rows.filter((r) => r.source === "cds").map((r) => [r.metric_key, r.value_numeric]));
};

it("applies a comparable review", async () => {
  expect(await build()).toMatchObject({ admitted: 270, admit_rate: 0.27 });
  expect(await build({})).toMatchObject({ applicants: 1000, admitted: 180, admit_rate: 0.18, enrolled_share: 0.5 });
});

it("writes no figure a review assigns to another fall", async () => {
  expect(await build({ period: "Fall 2021" })).toMatchObject({ applicants: null, admitted: null, admit_rate: null, enrolled_share: null });
});

it("writes no rate for a review that is not comparable or holds it", async () => {
  expect(await build({ share: null, reason: "Two classes share this table." })).toMatchObject({ admitted: 180, admit_rate: null, enrolled_share: null });
  expect(await build({ withhold: ["admit_rate"] })).toMatchObject({ admitted: 180, admit_rate: null, enrolled_share: 0.5 });
});
