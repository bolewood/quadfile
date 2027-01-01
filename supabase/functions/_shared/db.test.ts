import { assertEquals } from "jsr:@std/assert";
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import {
  fetchDirectoryIpedsId,
  fetchMostRecentDocumentForSchool,
  fileSourceArrival,
  pickMostRecentDocument,
  resolveInsertIpedsId,
} from "./db.ts";
import type { SchoolEntry } from "./schools.ts";
import { HTML_PRIVATE_BUCKET, sha256 } from "./html_private_storage.ts";
import { privateStorage } from "./html_private_storage.fixture.ts";

type Rows = Record<string, Array<Record<string, unknown>>>;

// Minimal PostgREST stand-in: from(table).select().eq(col, v).neq(col, v).limit(n).
function fakeClient(tables: Rows): SupabaseClient {
  return {
    from(table: string) {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      const q = {
        select: () => q,
        eq: (col: string, v: unknown) => {
          filters.push((r) => r[col] === v);
          return q;
        },
        neq: (col: string, v: unknown) => {
          filters.push((r) => r[col] !== v);
          return q;
        },
        limit: () =>
          Promise.resolve({
            data: (tables[table] ?? []).filter((r) => filters.every((f) => f(r))),
            error: null,
          }),
      };
      return q;
    },
  } as unknown as SupabaseClient;
}

const TABLES: Rows = {
  institution_directory: [
    { school_id: "bethel-university", ipeds_id: "173160" },
    { school_id: "bethel-university-tn", ipeds_id: "219718" },
    { school_id: "caltech", ipeds_id: "110404" },
    { school_id: "twin", ipeds_id: "1" },
    { school_id: "twin", ipeds_id: "2" },
  ],
  institution_slug_crosswalk: [
    { alias: "california-institute-of-technology", source: "scorecard", ipeds_id: "110404" },
    { alias: "gone", source: "redirect", ipeds_id: "999999" },
  ],
};

Deno.test("directory lookup keys each institution to its own slug", async () => {
  const c = fakeClient(TABLES);
  assertEquals(await fetchDirectoryIpedsId(c, "bethel-university"), "173160");
  assertEquals(await fetchDirectoryIpedsId(c, "bethel-university-tn"), "219718");
});

Deno.test("directory lookup follows live aliases, skips redirects, refuses ambiguity", async () => {
  const c = fakeClient(TABLES);
  assertEquals(await fetchDirectoryIpedsId(c, "california-institute-of-technology"), "110404");
  assertEquals(await fetchDirectoryIpedsId(c, "gone"), null);
  assertEquals(await fetchDirectoryIpedsId(c, "twin"), null);
  assertEquals(await fetchDirectoryIpedsId(c, "unknown"), null);
});

Deno.test("a wrong schools.yaml id never beats the directory", async () => {
  // The old path took the last duplicate slug (Tennessee) for Minnesota's files.
  assertEquals(await resolveInsertIpedsId(fakeClient(TABLES), "bethel-university", "219718", null, []), "173160");
});

Deno.test("missing schools.yaml id is filled from the directory, not a sibling", async () => {
  assertEquals(await resolveInsertIpedsId(fakeClient(TABLES), "caltech", null, null, []), "110404");
  assertEquals(await resolveInsertIpedsId(fakeClient(TABLES), "unknown", null, null, []), null);
  assertEquals(await resolveInsertIpedsId(fakeClient(TABLES), "unknown", "134130", null, []), "134130");
});

const e = (id: string, ipeds_id: string, domain: string) =>
  ({ id, name: id, ipeds_id, domain, scrape_policy: "unknown" }) as SchoolEntry;

// Shared slugs as they stand in schools.yaml. The directory owner of each slug
// is NOT always the institution whose files arrive.
const SHARED: SchoolEntry[] = [
  e("bethel-university", "150145", "betheluniversity.edu"),
  e("bethel-university", "173160", "bethel.edu"),
  e("bethel-university", "219718", "bethelu.edu"),
  e("columbia-college", "177065", "ccis.edu"),
  e("columbia-college", "217934", "columbiasc.edu"),
  e("westminster-college", "179946", "wcmo.edu"),
  e("westminster-college", "216807", "westminster.edu"),
  e("university-of-st-thomas", "174914", "stthomas.edu"),
  e("university-of-st-thomas", "227863", "stthom.edu"),
];
const SHARED_TABLES: Rows = {
  institution_directory: [
    { school_id: "bethel-university", ipeds_id: "173160" },
    { school_id: "columbia-college", ipeds_id: "177065" },
    { school_id: "westminster-college", ipeds_id: "216807" },
    { school_id: "university-of-st-thomas", ipeds_id: "174914" },
  ],
};

Deno.test("shared slugs are stamped by the source domain, not the directory owner", async () => {
  const c = fakeClient(SHARED_TABLES);
  const id = (slug: string, url: string) => resolveInsertIpedsId(c, slug, null, url, SHARED);
  assertEquals(await id("bethel-university", "https://www.bethel.edu/x/cds-2425.xlsx"), "173160");
  assertEquals(await id("columbia-college", "https://www.ccis.edu/_files/cds.pdf"), "177065");
  assertEquals(await id("westminster-college", "https://www.wcmo.edu/cds.pdf"), "179946");
  assertEquals(await id("university-of-st-thomas", "https://it.stthom.edu/wp-content/cds.pdf"), "227863");
  // Archive.org capture unwraps to the original host.
  assertEquals(
    await id("westminster-college", "https://web.archive.org/web/20250101000000id_/https://www.wcmo.edu/cds.pdf"),
    "179946",
  );
});

Deno.test("shared slug with no domain match writes NULL, never the directory owner", async () => {
  const c = fakeClient(SHARED_TABLES);
  assertEquals(
    await resolveInsertIpedsId(c, "westminster-college", null, "https://drive.google.com/file/d/abc", SHARED),
    null,
  );
  assertEquals(await resolveInsertIpedsId(c, "westminster-college", null, null, SHARED), null);
  // stthomas.edu must not match stthom.edu or the reverse by suffix accident.
  assertEquals(
    await resolveInsertIpedsId(c, "university-of-st-thomas", null, "https://www.notstthom.edu/x.pdf", SHARED),
    null,
  );
});

Deno.test("directory lookup returning an error falls back to the yaml id without throwing", async () => {
  const failing = {
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        neq: () => q,
        limit: () => Promise.resolve({ data: null, error: { message: "boom" } }),
      };
      return q;
    },
  } as unknown as SupabaseClient;
  assertEquals(await resolveInsertIpedsId(failing, "caltech", "110404", null, []), "110404");
});

Deno.test("pickMostRecentDocument: dated year beats unknown (text sort puts unknown first)", () => {
  const rows = [
    { id: "u", cds_year: "unknown" },
    { id: "a", cds_year: "2024-25" },
    { id: "b", cds_year: "2025-26" },
  ];
  assertEquals(pickMostRecentDocument(rows)?.id, "b");
});

Deno.test("pickMostRecentDocument: falls back to undated only when no dated row exists", () => {
  assertEquals(pickMostRecentDocument([{ id: "u", cds_year: "unknown" }])?.id, "u");
  assertEquals(pickMostRecentDocument([]), null);
});

Deno.test("fetchMostRecentDocumentForSchool: skips removed rows and picks newest dated", async () => {
  const rows = [
    { id: "u", school_id: "s", cds_year: "unknown", removed_at: null, sub_institutional: null },
    { id: "old", school_id: "s", cds_year: "2023-24", removed_at: null, sub_institutional: null },
    { id: "taken", school_id: "s", cds_year: "2025-26", removed_at: "2026-01-01", sub_institutional: null },
    { id: "other", school_id: "other-school", cds_year: "2026-27", removed_at: null, sub_institutional: null },
    { id: "sub", school_id: "s", cds_year: "2026-27", removed_at: null, sub_institutional: "law" },
    { id: "bad1", school_id: "s", cds_year: "5024-25", removed_at: null, sub_institutional: null },
    { id: "bad2", school_id: "s", cds_year: "2025-27", removed_at: null, sub_institutional: null },
  ];
  const client = {
    from() {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
        is: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
        order: () => q,
        then: (res: (v: unknown) => void) =>
          res({ data: rows.filter((r) => filters.every((f) => f(r))), error: null }),
      };
      return q;
    },
  } as unknown as SupabaseClient;
  assertEquals((await fetchMostRecentDocumentForSchool(client, "s"))?.id, "old");
});

Deno.test("pickMostRecentDocument: malformed years are ignored", () => {
  const rows = [
    { id: "a", cds_year: "5024-25" },
    { id: "b", cds_year: "2025-27" },
    { id: "c", cds_year: "2023-24" },
  ];
  assertEquals(pickMostRecentDocument(rows)?.id, "c");
});

// What record_source_arrival decides is tested in Postgres. These cover what the
// caller does with each answer: when it stores bytes and which writes it makes.
type Reply = Record<string, unknown> | Error;
const FILED = {
  document_id: "d",
  cds_year: "2025-26",
  source_sha256: "new",
  storage_path: "s/2025-26/new.pdf",
  source_url: "https://x.edu/old.pdf",
};
const FRESH = { action: "fresh", storage_path: FILED.storage_path };

async function arrive(
  replies: Reply[],
  opts: { objectMissing?: boolean; bumped?: number; sha?: string; storeError?: string; ext?: string; original?: Uint8Array } = {},
) {
  const steps: string[] = [];
  const rpcs: Record<string, unknown>[] = [];
  const bumps: { values: Record<string, unknown>; filters: Record<string, unknown> }[] = [];
  const kept = privateStorage(steps);
  const client = {
    rpc: (fn: string, args: Record<string, unknown>) => {
      steps.push(fn === "record_source_arrival" ? `${fn} stored=${args.p_stored}` : `${fn} ${args.p_bytes}`);
      rpcs.push(args);
      const reply = replies.shift() ?? new Error("unexpected call");
      return Promise.resolve(
        reply instanceof Error
          ? { data: null, error: { message: reply.message, code: "PGRST202" } }
          : { data: reply, error: null },
      );
    },
    storage: {
      getBucket: kept.getBucket,
      from: (bucket: string) => bucket === HTML_PRIVATE_BUCKET ? kept.from() : ({
        list: (_prefix: string, o: { search: string }) =>
          Promise.resolve({ data: opts.objectMissing ? [] : [{ name: o.search }], error: null }),
      }),
    },
    from: (table: string) => {
      const filters: Record<string, unknown> = {};
      const q: Record<string, unknown> = {
        update: (values: Record<string, unknown>) => (steps.push(`update ${table}`), bumps.push({ values, filters }), q),
        eq: (c: string, v: unknown) => (filters[c] = v, q),
        is: (c: string, v: unknown) => (filters[c] = v, q),
        in: (c: string, v: unknown) => (filters[c] = v, q),
        select: () => Promise.resolve({ data: Array(opts.bumped ?? 1).fill({ id: "d" }), error: null }),
        insert: () => (steps.push(`insert ${table}`), Promise.resolve({ error: null })),
      };
      return q;
    },
  } as unknown as SupabaseClient;
  const run = fileSourceArrival(
    client,
    {
      school_id: "s",
      school_name: "S College",
      cds_year: "2025-26",
      source_url: "https://x.edu/new.pdf",
      source_sha256: opts.sha ?? "new",
      ext: opts.ext ?? "pdf",
    },
    () => (steps.push("ipeds"), Promise.resolve("1")),
    (path) => {
      steps.push(`store ${path}`);
      return opts.storeError ? Promise.reject(new Error(opts.storeError)) : Promise.resolve();
    },
    opts.original,
  );
  const [result, error] = await run.then((r) => [r, null] as const, (e: Error) => [null, e.message] as const);
  return { result, error, steps, rpcs, bumps };
}

Deno.test("arrival: a new year is stored only after the database says so, then filed in one call", async () => {
  const { result, steps, rpcs } = await arrive([FRESH, { action: "inserted", ...FILED }]);
  assertEquals(result?.action, "inserted");
  assertEquals(steps, [
    "record_source_arrival stored=false",
    "ipeds",
    "store s/2025-26/new.pdf",
    "record_source_arrival stored=true",
  ]);
  assertEquals([rpcs[1].p_ipeds_id, rpcs[1].p_source_provenance], ["1", "school_direct"]);
  // Both calls describe the same evidence, or the retry could not match its reservation.
  const evidence = ({ p_stored: _s, p_ipeds_id: _i, ...rest }: Record<string, unknown>) => rest;
  assertEquals(evidence(rpcs[0]), evidence(rpcs[1]));
});

Deno.test("arrival: a hold stores nothing and touches no document", async () => {
  const { result, steps } = await arrive([
    { action: "held", ...FILED, source_sha256: "old", hold_id: 7, reason: "different_bytes", new: true },
  ]);
  assertEquals([result?.action, result?.source_sha256], ["held", "old"]);
  assertEquals(steps, ["record_source_arrival stored=false"]);
});

Deno.test("arrival: a hold against another arrival has no document, before or after the upload", async () => {
  const competing = {
    action: "held", reason: "competing_arrival", hold_id: null, new: false, cds_year: "2025-26",
    document_id: null, source_sha256: null, storage_path: null,
  };
  for (const replies of [[competing], [FRESH, competing]]) {
    const { result, error, bumps } = await arrive([...replies]);
    assertEquals([error, result?.action, result?.document_id, bumps.length], [null, "held", null, 0]);
  }
});

Deno.test("arrival: the replay after a lost reply is unchanged, and the check is one conditional update", async () => {
  const { result, steps, bumps } = await arrive([{ action: "unchanged", ...FILED }]);
  assertEquals(result?.action, "unchanged_verified");
  assertEquals(steps, ["record_source_arrival stored=false", "update cds_documents"]);
  assertEquals(Object.keys(bumps[0].values).sort(), ["last_verified_at", "source_url"]);
  assertEquals(bumps[0].values.source_url, "https://x.edu/new.pdf");
  assertEquals(bumps[0].filters, {
    id: "d",
    source_sha256: "new",
    source_url: "https://x.edu/old.pdf",
    source_provenance: "school_direct",
    participation_status: ["published", "verified_partial"],
    removed_at: null,
    source_gone_at: null,
    data_quality_flag: null,
  });
});

Deno.test("arrival: the same file listed for another year keeps its filed address", async () => {
  const { bumps } = await arrive([{ action: "unchanged", ...FILED, cds_year: "unknown" }]);
  assertEquals(bumps[0].values.source_url, "https://x.edu/old.pdf");
});

Deno.test("arrival: a document changed during the check is not reported as verified", async () => {
  const { error } = await arrive([{ action: "unchanged", ...FILED }], { bumped: 0 });
  assertEquals(error, "bumpVerified: the document changed during the check; retry");
});

Deno.test("arrival: a missing stored object is reported, not repaired", async () => {
  const { result, steps } = await arrive([{ action: "unchanged", ...FILED }], { objectMissing: true });
  assertEquals(result?.action, "object_missing");
  assertEquals(steps, ["record_source_arrival stored=false"]);
});

Deno.test("arrival: no fallback writes when the function is missing, storage fails or filing aborts", async () => {
  const missing = await arrive([new Error("no function")]);
  assertEquals([missing.error, missing.steps.length], ["record_source_arrival: no function", 1]);
  const storage = await arrive([FRESH], { storeError: "storage down" });
  assertEquals([storage.error, storage.rpcs.length], ["storage down", 1]);
  const aborted = await arrive([FRESH, new Error("event insert failed")]);
  assertEquals([aborted.error, aborted.rpcs.length], ["record_source_arrival: event insert failed", 2]);
  for (const r of [missing, storage, aborted]) {
    assertEquals(r.steps.filter((s) => /^(insert|update) /.test(s)), []);
  }
});

const PENDING = {
  action: "held", reason: "html_pending", html_upload_id: "00000000-0000-4000-8000-000000000001", hold_id: null, new: true,
  document_id: null, cds_year: "2025-26", source_sha256: null, storage_path: null,
};
const ORIGINAL = new TextEncoder().encode("<table>fictional</table>");
const HTML = { ext: "html", original: ORIGINAL, sha: await sha256(ORIGINAL) };
const KEPT = [
  "bucket html-admission-private", "private upload upsert=false", "private download", `html_admission_received ${ORIGINAL.length}`,
];

Deno.test("arrival: pending HTML is kept privately and never stored, filed or bumped", async () => {
  const { result, steps, rpcs, bumps } = await arrive([PENDING, PENDING, { complete: true }], HTML);
  assertEquals([result?.action, result?.document_id, bumps.length], ["held", null, 0]);
  assertEquals(steps, ["record_source_arrival stored=false", "ipeds", "record_source_arrival stored=false", ...KEPT]);
  assertEquals([rpcs[0].p_html_bytes, rpcs[1].p_sha256], [ORIGINAL.length, HTML.sha]);
  assertEquals([rpcs[2].p_id, rpcs[2].p_ipeds_id], [PENDING.html_upload_id, "1"]);
});

Deno.test("arrival: the same pending version must accept the resolved institution before upload", async () => {
  for (const changed of [new Error("lost"), FRESH, { ...PENDING, html_upload_id: "other" }, { ...PENDING, reason: "restricted" }]) {
    const { steps, rpcs, result } = await arrive([PENDING, changed], HTML);
    assertEquals(result, null);
    assertEquals(steps, ["record_source_arrival stored=false", "ipeds", "record_source_arrival stored=false"]);
    assertEquals(rpcs[1], { ...rpcs[0], p_ipeds_id: "1" });
  }
});

Deno.test("arrival: the exact size is reserved before an HTML upload, and a PDF sends none", async () => {
  const big = await arrive([new Error("capacity")], { ...HTML, original: new Uint8Array(4 * 1024 * 1024 + 1) });
  assertEquals([big.rpcs[0].p_html_bytes, big.steps], [4 * 1024 * 1024 + 1, ["record_source_arrival stored=false"]]);
  const pdf = await arrive([new Error("halt")], { ...HTML, ext: "pdf" });
  assertEquals("p_html_bytes" in pdf.rpcs[0], false);
});

Deno.test("arrival: pending HTML that cannot be kept fails without a fallback", async () => {
  for (const opts of [{ ...HTML, original: undefined }, { ...HTML, ext: "pdf" }]) {
    const { error, steps } = await arrive([PENDING], opts);
    assertEquals([error, steps], ["this arrival cannot be retained", ["record_source_arrival stored=false"]]);
  }
  for (const reply of [{ complete: false }, new Error("down"), {}]) {
    const { result, steps } = await arrive([PENDING, PENDING, reply], HTML);
    assertEquals([result, steps.filter((s) => /^(store|insert|update)/.test(s))], [null, []]);
  }
});

Deno.test("arrival: HTML with admission off, and any other hold, make no admission call", async () => {
  const off = await arrive([FRESH, { action: "inserted", ...FILED }], HTML);
  assertEquals([off.result?.action, off.rpcs.length, off.steps.length], ["inserted", 2, 4]);
  // Only the reason decides, even if an id is present.
  const other = await arrive([{ ...PENDING, reason: "different_bytes" }], HTML);
  assertEquals([other.result?.action, other.steps], ["held", ["record_source_arrival stored=false"]]);
});

Deno.test("arrival: admission turned on during an upload keeps the original and files nothing", async () => {
  const logs: string[] = [];
  const previous = console.log;
  console.log = (line) => logs.push(line);
  try {
    const { result, steps, rpcs } = await arrive([FRESH, PENDING, { complete: true }], HTML);
    assertEquals([result?.action, rpcs.at(-1)?.p_ipeds_id], ["held", "1"]);
    // The institution is looked up once, so the original is kept under the id it was filed with.
    assertEquals(steps, [
      "record_source_arrival stored=false", "ipeds", "store s/2025-26/new.pdf", "record_source_arrival stored=true",
      ...KEPT,
    ]);
  } finally {
    console.log = previous;
  }
  // The alarm says that an object is exposed. Which one is for the private work list to say.
  assertEquals(logs.map((l) => JSON.parse(l).stored_before_hold), [true]);
  for (const s of ["storage_path", "new.pdf", HTML.sha, "html_upload_id", PENDING.html_upload_id]) {
    assertEquals(logs[0].includes(s), false, s);
  }
});
