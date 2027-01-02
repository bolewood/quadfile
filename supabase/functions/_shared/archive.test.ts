import { assertEquals, assertFalse, assertRejects } from "jsr:@std/assert";
import { PDFDocument } from "npm:pdf-lib@1.17.1";
import {
  buildHtmlBundle,
  buildPdfBundle,
  DownloadError,
  type DownloadResult,
  downloadThroughPdfViewer,
  downloadWithCaps,
  extractHtmlFragment,
  isShrinkingRefresh,
  pdfPageCount,
  PermanentError,
  TransientError,
  archiveManualUrls,
  archiveOneCandidate,
  archiveOnePerYear,
  archiveOneSchool,
  hasYearChoices,
  heldYearStops,
  orderByHeldSource,
  schoolOutcome,
} from "./archive.ts";
import { HTML_PRIVATE_BUCKET } from "./html_private_storage.ts";
import { privateStorage } from "./html_private_storage.fixture.ts";

async function pdfWithPageSizes(
  sizes: [number, number][],
): Promise<Uint8Array> {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  for (const [width, height] of sizes) {
    pdf.addPage([width, height]);
  }
  return await pdf.save();
}

async function bundleParts() {
  return [
    {
      section: "A",
      final_url: "https://example.edu/a.pdf",
      bytes: await pdfWithPageSizes([[101, 201], [102, 202]]),
    },
    {
      section: "B",
      final_url: "https://example.edu/b.pdf",
      bytes: await pdfWithPageSizes([[301, 401]]),
    },
  ];
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    copy.buffer as ArrayBuffer,
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

Deno.test("section package bundling produces repeatable bytes and SHA", async () => {
  const parts = await bundleParts();
  const first = await buildPdfBundle(parts);

  // pdf-lib metadata timestamps have one-second precision. Crossing that
  // boundary ensures this catches accidental metadata generation.
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  const second = await buildPdfBundle(parts);

  assertEquals(second, first);
  assertEquals(await sha256Hex(second), await sha256Hex(first));
});

Deno.test("section package bundling preserves page order and count", async () => {
  const bundled = await buildPdfBundle(await bundleParts());
  const pdf = await PDFDocument.load(bundled, { updateMetadata: false });

  assertEquals(pdf.getPageCount(), 3);
  assertEquals(
    pdf.getPages().map((page) => [page.getWidth(), page.getHeight()]),
    [[101, 201], [102, 202], [301, 401]],
  );
});

Deno.test("section package bundle omits generated PDF dates", async () => {
  const bundled = await buildPdfBundle(await bundleParts());
  const pdf = await PDFDocument.load(bundled, { updateMetadata: false });
  const raw = new TextDecoder().decode(bundled);

  assertEquals(pdf.getCreationDate(), undefined);
  assertEquals(pdf.getModificationDate(), undefined);
  assertFalse(raw.includes("CreationDate"));
  assertFalse(raw.includes("ModDate"));
});

Deno.test("invalid section input maps to wrong_content_type", async () => {
  const error = await assertRejects(
    () =>
      buildPdfBundle([{
        section: "A",
        final_url: "https://example.edu/not-a-pdf.pdf",
        bytes: new TextEncoder().encode("not a PDF"),
      }]),
    PermanentError,
  );

  assertEquals(error.category, "wrong_content_type");
});

Deno.test("isShrinkingRefresh holds a section file replacing a full CDS", () => {
  // Utah 2022-23: complete 29-page CDS vs 2-page Section A / D files.
  assertEquals(isShrinkingRefresh(29, 2), true);
  assertEquals(isShrinkingRefresh(29, 11), true);
});

Deno.test("isShrinkingRefresh allows normal re-publications", () => {
  assertEquals(isShrinkingRefresh(29, 28), false); // minor edit
  assertEquals(isShrinkingRefresh(29, 12), false); // at the 40% line
  assertEquals(isShrinkingRefresh(29, 45), false); // grew
  assertEquals(isShrinkingRefresh(6, 1), false); // current file too small to judge
  assertEquals(isShrinkingRefresh(null, 2), false); // unknown current pages
  assertEquals(isShrinkingRefresh(29, null), false); // new file not a readable PDF
});

Deno.test("pdfPageCount counts pages and returns null for non-PDF bytes", async () => {
  const sizes: [number, number][] = [[100, 100], [100, 100], [100, 100]];
  assertEquals(await pdfPageCount(await pdfWithPageSizes(sizes)), 3);
  assertEquals(await pdfPageCount(new TextEncoder().encode("<html></html>")), null);
});

// ── archiveOnePerYear: a second candidate for a year is a fallback ──────────

function yearDoc(url: string, year: string) {
  return {
    candidate_kind: "single_document" as const,
    url,
    cds_year: year,
    filename: url.split("/").pop() ?? "",
    is_section_file: false,
    is_test_artifact: false,
    discovered_via: "landing" as const,
  };
}

Deno.test("archiveOnePerYear: the second file for a year is not fetched once the first archived", async () => {
  const docs = [yearDoc("https://e.edu/page-2024.pdf", "2024-25"), yearDoc("https://e.edu/hint-2024.pdf", "2024-25"), yearDoc("https://e.edu/2023.pdf", "2023-24")];
  const fetched: string[] = [];
  const outcomes = await archiveOnePerYear(docs, (d) => { fetched.push(d.url); return Promise.resolve(d.url); }, () => {});
  assertEquals(fetched, ["https://e.edu/page-2024.pdf", "https://e.edu/2023.pdf"]);
  assertEquals(outcomes, fetched);
});

Deno.test("archiveOnePerYear: the second file is the fallback when the first fails permanently", async () => {
  const docs = [yearDoc("https://e.edu/page-2024.pdf", "2024-25"), yearDoc("https://e.edu/hint-2024.pdf", "2024-25")];
  const failed: string[] = [];
  const outcomes = await archiveOnePerYear(
    docs,
    (d) => d.url.includes("page") ? Promise.reject(new PermanentError("404")) : Promise.resolve(d.url),
    (d) => failed.push(d.url),
  );
  assertEquals(outcomes, ["https://e.edu/hint-2024.pdf"]);
  assertEquals(failed, ["https://e.edu/page-2024.pdf"]);
});

Deno.test("archiveOnePerYear: files with no known year are all tried, and other errors propagate", async () => {
  const unknown = [yearDoc("https://e.edu/a.pdf", "unknown"), yearDoc("https://e.edu/b.pdf", "unknown")];
  assertEquals(await archiveOnePerYear(unknown, (d) => Promise.resolve(d.url), () => {}), ["https://e.edu/a.pdf", "https://e.edu/b.pdf"]);
  await assertRejects(() => archiveOnePerYear(unknown, () => Promise.reject(new Error("timeout")), () => {}), Error, "timeout");
});

// ── orderByHeldSource: an extracted year keeps the file it holds (#369) ─────

const XLSX_2024 = "https://nyu.example.edu/cds/CDS_2024-2025.xlsx";
const PDF_2024 = "https://nyu.example.edu/cds/CDS_2024-2025-1.pdf";

// The NYU page shape: the workbook first, the PDF as its alternate.
function bothFormats(year = "2024-25", xlsx = XLSX_2024, pdf = PDF_2024) {
  return { ...yearDoc(xlsx, year), same_year_alternates: [yearDoc(pdf, year)] };
}

const heldPdf = { cds_year: "2024-25", source_url: PDF_2024, source_format: "pdf_flat" };

Deno.test("orderByHeldSource: an extracted PDF year fetches its PDF, the workbook behind it", () => {
  const r = orderByHeldSource([bothFormats(), yearDoc("https://nyu.example.edu/cds/2023.pdf", "2023-24")], [heldPdf], new Set());
  assertEquals(r.docs.map((d) => d.url), [PDF_2024, XLSX_2024, "https://nyu.example.edu/cds/2023.pdf"]);
  assertEquals([...r.heldYears], ["2024-25"]);
  assertEquals(r.moved, [{ cds_year: "2024-25", url: PDF_2024 }]);
});

Deno.test("orderByHeldSource: matches on format when the held URL is not on the page", () => {
  const renamed = { ...heldPdf, source_url: "https://nyu.example.edu/old/CDS_2024-2025.pdf" };
  const r = orderByHeldSource([bothFormats()], [renamed], new Set());
  assertEquals(r.docs[0].url, PDF_2024);
  // The label decides only when the held URL has no file extension.
  const asXlsx = { cds_year: "2024-25", source_url: "https://nyu.example.edu/old/x", source_format: "xlsx" };
  assertEquals(orderByHeldSource([bothFormats()], [asXlsx], new Set()).docs[0].url, XLSX_2024);
});

Deno.test("orderByHeldSource: a stale format label loses to the held file's URL", () => {
  // A refresh replaced the file but not source_format (Northern Michigan 2023-24).
  const stale = { ...heldPdf, source_format: "xlsx" };
  assertEquals(orderByHeldSource([bothFormats()], [stale], new Set()).docs[0].url, PDF_2024);
});

Deno.test("orderByHeldSource: a workbook year stays on its workbook", () => {
  const held = { cds_year: "2024-25", source_url: XLSX_2024, source_format: "xlsx" };
  const r = orderByHeldSource([bothFormats()], [held], new Set());
  assertEquals(r.docs.map((d) => d.url), [XLSX_2024]);
  assertEquals([...r.heldYears], ["2024-25"]);
  assertEquals(r.moved, []);
});

Deno.test("orderByHeldSource: page order for a new year, a pinned year, or a held format the page dropped", () => {
  const docs = [bothFormats()];
  assertEquals(orderByHeldSource(docs, [], new Set()).docs, docs);
  assertEquals(orderByHeldSource(docs, [heldPdf], new Set(["2024-25"])).docs, docs);
  const heldDocx = { cds_year: "2024-25", source_url: "https://nyu.example.edu/cds/CDS_2024-2025.docx", source_format: "docx" };
  const r = orderByHeldSource(docs, [heldDocx], new Set());
  assertEquals(r.docs, docs);
  assertEquals(r.heldYears.size, 0);
});

Deno.test("orderByHeldSource: a same-format revision under a new name, listed first, is taken", () => {
  const revised = "https://nyu.example.edu/cds/CDS_2024-2025-revised.pdf";
  const docs = [{ ...yearDoc(revised, "2024-25"), same_year_alternates: [yearDoc(XLSX_2024, "2024-25"), yearDoc(PDF_2024, "2024-25")] }];
  const r = orderByHeldSource(docs, [heldPdf], new Set());
  assertEquals(r.docs[0].url, revised);
  assertEquals(r.moved, []);
});

Deno.test("orderByHeldSource: the held URL decides only when no listed file has a known format", () => {
  const a = "https://drive.example.com/uc?id=aaa";
  const b = "https://drive.example.com/uc?id=bbb";
  const held = { cds_year: "2024-25", source_url: b, source_format: null };
  const docs = [{ ...yearDoc(a, "2024-25"), same_year_alternates: [yearDoc(b, "2024-25")] }];
  const r = orderByHeldSource(docs, [held], new Set());
  assertEquals(r.docs.map((d) => d.url), [b, a]);
  assertEquals([...r.heldYears], ["2024-25"]);
});

Deno.test("hasYearChoices: only an unpinned year with two files is worth the read", () => {
  assertFalse(hasYearChoices([yearDoc(PDF_2024, "2024-25")], new Set()));
  assertEquals(hasYearChoices([bothFormats()], new Set()), true);
  assertFalse(hasYearChoices([bothFormats()], new Set(["2024-25"])));
  // A hint beside the page's file is a choice too.
  assertEquals(hasYearChoices([yearDoc(XLSX_2024, "2024-25"), yearDoc(PDF_2024, "2024-25")], new Set()), true);
});

Deno.test("archiveOnePerYear: a held file that is gone falls back to the page's file", async () => {
  const { docs, heldYears } = orderByHeldSource([bothFormats()], [heldPdf], new Set());
  const outcomes = await archiveOnePerYear(
    docs,
    (d) => d.url === PDF_2024 ? Promise.reject(new PermanentError("404", "dead_url")) : Promise.resolve(d.url),
    () => {},
    heldYearStops(heldYears),
  );
  assertEquals(outcomes, [XLSX_2024]);
});

Deno.test("archiveOnePerYear: a firewall page on the held file leaves the year alone", async () => {
  const { docs, heldYears } = orderByHeldSource([bothFormats()], [heldPdf], new Set());
  const fetched: string[] = [];
  const outcomes = await archiveOnePerYear(
    docs,
    (d) => {
      fetched.push(d.url);
      return d.url === PDF_2024 ? Promise.reject(new PermanentError("405", "bot_challenge")) : Promise.resolve(d.url);
    },
    () => {},
    heldYearStops(heldYears),
  );
  assertEquals(fetched, [PDF_2024]);
  assertEquals(outcomes, []);
});

const VIEWER_PAGE = `<!doctype html>
<html dir="ltr"><head><title>PDF.js viewer</title>
<script src="/src/pdfjs/build/pdf.mjs" type="module"></script>
<script>
  const PDF_URL = "https://archive.example.edu/files/ir/cds2014.pdf?__raw=1";
</script></head><body></body></html>`;

function downloaded(url: string, body: string, contentType: string): DownloadResult {
  return {
    bytes: new TextEncoder().encode(body),
    sha256: `sha-of-${url}`,
    contentType,
    finalUrl: url,
    httpLastModified: null,
  };
}

Deno.test("downloadThroughPdfViewer: a viewer page is replaced by the file it names, under the page's URL", async () => {
  const fetched: string[] = [];
  const result = await downloadThroughPdfViewer(
    "https://archive.example.edu/files/ir/cds2014.pdf",
    (url) => {
      fetched.push(url);
      return Promise.resolve(
        url.endsWith("__raw=1")
          ? downloaded(url, "%PDF-1.4 body", "application/pdf")
          : downloaded(url, VIEWER_PAGE, "text/html; charset=utf-8"),
      );
    },
  );
  assertEquals(fetched, [
    "https://archive.example.edu/files/ir/cds2014.pdf",
    "https://archive.example.edu/files/ir/cds2014.pdf?__raw=1",
  ]);
  assertEquals(result.finalUrl, "https://archive.example.edu/files/ir/cds2014.pdf");
  assertEquals(result.contentType, "application/pdf");
  assertEquals(result.sha256, "sha-of-https://archive.example.edu/files/ir/cds2014.pdf?__raw=1");
});

Deno.test("downloadThroughPdfViewer: a real PDF is returned as downloaded, with one fetch", async () => {
  let fetches = 0;
  const result = await downloadThroughPdfViewer(
    "https://www.example.edu/cds.pdf",
    (url) => {
      fetches++;
      return Promise.resolve(downloaded(url, "%PDF-1.7 const PDF_URL = \"x.pdf\"; pdfjs", "application/pdf"));
    },
  );
  assertEquals(fetches, 1);
  assertEquals(result.sha256, "sha-of-https://www.example.edu/cds.pdf");
});

Deno.test("downloadThroughPdfViewer: refuses a named file that redirects off the page's host or to a login", async () => {
  const landing = async (finalUrl: string) =>
    await assertRejects(
      () =>
        downloadThroughPdfViewer(
          "https://archive.example.edu/files/ir/cds2014.pdf",
          (url) =>
            Promise.resolve(
              url.endsWith("__raw=1")
                ? { ...downloaded(url, "%PDF-1.4 body", "application/pdf"), finalUrl }
                : downloaded(url, VIEWER_PAGE, "text/html"),
            ),
        ),
      PermanentError,
    );
  assertEquals((await landing("https://cdn.example.com/cds2014.pdf")).category, "wrong_content_type");
  assertEquals(
    (await landing("https://login.microsoftonline.com/common/oauth2/authorize")).category,
    "auth_walled_microsoft",
  );
});

Deno.test("downloadThroughPdfViewer: follows one hop only, and refuses a named file that is not a PDF", async () => {
  let fetches = 0;
  const error = await assertRejects(
    () =>
      downloadThroughPdfViewer(
        "https://archive.example.edu/files/ir/cds2014.pdf",
        (url) => {
          fetches++;
          return Promise.resolve(downloaded(url, VIEWER_PAGE, "text/html"));
        },
      ),
    PermanentError,
  );
  assertEquals(fetches, 2);
  assertEquals(error.category, "wrong_content_type");
});

Deno.test("extractHtmlFragment & buildHtmlBundle strip chrome, unwrap nested <main>, and stay deterministic", async () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  const partA = enc(`<!doctype html>
<html>
  <head><script>var bad = "</main>";</script><style>.x{}</style></head>
  <body>
    <header><nav><a href="/home">NavLink</a></nav></header>
    <main><article><h1>Section A</h1><p>College Info</p></article></main>
    <footer>Copyright</footer>
  </body>
</html>`);
  const partC = enc(`<!doctype html>
<html>
  <body>
    <main><h2>Section C</h2><table><tr><td>Applied</td><td>4,500</td></tr></table></main>
    <aside>Sidebar note</aside>
  </body>
</html>`);

  const fragA = extractHtmlFragment(partA);
  assertFalse(fragA.includes("NavLink"));
  assertFalse(fragA.includes("Copyright"));
  assertFalse(fragA.includes("<script"));
  assertFalse(fragA.includes("<main"));
  assertEquals(fragA.includes("<h1>Section A</h1>"), true);

  const parts = [
    { section: "A", final_url: "https://example.edu/a.html", bytes: partA },
    { section: "C", final_url: "https://example.edu/c.html", bytes: partC },
  ];
  const bundle1 = buildHtmlBundle(parts);
  const bundle2 = buildHtmlBundle(parts);
  assertEquals(await sha256Hex(bundle1), await sha256Hex(bundle2));

  const htmlOut = new TextDecoder().decode(bundle1);
  assertEquals((htmlOut.match(/<main>/g) ?? []).length, 1);
  assertEquals((htmlOut.match(/<\/main>/g) ?? []).length, 1);
  assertEquals(htmlOut.includes('data-cds-section="A"'), true);
  assertEquals(htmlOut.includes('data-cds-section="C"'), true);
  assertEquals(htmlOut.includes("4,500"), true);
  assertFalse(htmlOut.includes("Sidebar note"));
});

Deno.test("downloadWithCaps: HTTP 403 is a refusal, HTTP 405 a bot challenge", async () => {
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = (() => {
      const res = new Response("Forbidden", { status: 403 });
      Object.defineProperty(res, "url", { value: "https://example.edu/cds.pdf" });
      return Promise.resolve(res);
    }) as typeof fetch;
    const err403 = await assertRejects(
      () => downloadWithCaps("https://example.edu/cds.pdf"),
      PermanentError,
      "download HTTP 403 (refused) at https://example.edu/cds.pdf",
    );
    assertEquals(err403.category, "http_403");

    globalThis.fetch = (() => {
      const res = new Response("Method Not Allowed", { status: 405 });
      Object.defineProperty(res, "url", { value: "https://example.edu/cds.pdf" });
      return Promise.resolve(res);
    }) as typeof fetch;
    const err405 = await assertRejects(
      () => downloadWithCaps("https://example.edu/cds.pdf"),
      PermanentError,
      "download HTTP 405 blocked for automated requests (works in a browser) at https://example.edu/cds.pdf",
    );
    assertEquals(err405.category, "bot_challenge");
  } finally {
    globalThis.fetch = realFetch;
  }
});

// One candidate through the real download and filing code, with the network,
// Storage and record_source_arrival faked. Returns every write in order.
async function fileThrough(
  candidate: Record<string, unknown>,
  files: Record<string, Uint8Array>,
  replies: Record<string, unknown>[],
  objects: string[] = [],
  contentType = "application/pdf",
) {
  const steps: string[] = [];
  const rpcs: Record<string, unknown>[] = [];
  const kept = privateStorage(steps);
  const table: Record<string, unknown> = {};
  for (const m of ["update", "eq", "is", "in", "neq"]) table[m] = () => table;
  table.limit = () => Promise.resolve({ data: [{ ipeds_id: "1" }], error: null });
  table.select = (cols: string) =>
    cols === "id" ? (steps.push("bump"), Promise.resolve({ data: [{ id: "d" }], error: null })) : table;
  const client = {
    from: () => table,
    rpc: (fn: string, args: Record<string, unknown>) => {
      steps.push(fn === "record_source_arrival" ? `rpc ${args.p_stored}` : fn);
      rpcs.push(args);
      return Promise.resolve({ data: replies.shift(), error: null });
    },
    storage: {
      getBucket: kept.getBucket,
      from: (bucket: string) => bucket === HTML_PRIVATE_BUCKET ? kept.from() : ({
        list: (prefix: string, o: { search: string }) =>
          Promise.resolve({ data: objects.includes(`${prefix}/${o.search}`) ? [{ name: o.search }] : [], error: null }),
        upload: (path: string) => (steps.push(`upload ${path}`), Promise.resolve({ error: null })),
        download: () => Promise.resolve({ data: null, error: { message: "none" } }),
      }),
    },
  } as unknown as Parameters<typeof archiveOneCandidate>[0];
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    const bytes = files[url];
    const response = bytes
      ? new Response(bytes.slice().buffer as ArrayBuffer, { headers: { "content-type": contentType } })
      : new Response("", { status: 404 });
    Object.defineProperty(response, "url", { value: url });
    return Promise.resolve(response);
  }) as typeof fetch;
  try {
    const outcome = await archiveOneCandidate(
      client,
      { school_id: "s", school_name: "S College", discovery_seed_url: "https://x.edu/" },
      candidate as unknown as Parameters<typeof archiveOneCandidate>[2],
    );
    return { outcome, steps, rpcs };
  } catch (error) {
    return { error, steps, rpcs };
  } finally {
    globalThis.fetch = realFetch;
  }
}

const SINGLE = { candidate_kind: "single_document", url: "https://x.edu/cds.pdf", cds_year: "2025-26", filename: "cds.pdf" };
const PACKAGE = {
  candidate_kind: "section_package",
  url: "https://x.edu/",
  cds_year: "2025-26",
  filename: "package.pdf",
  parts: ["A", "B"].map((section) => ({ section, filename: `${section}.pdf`, url: `https://x.edu/${section}.pdf` })),
};
const HELD = {
  action: "held", hold_id: 7, reason: "different_bytes", new: false,
  document_id: "d", cds_year: "2025-26", source_sha256: "old", storage_path: "s/2025-26/old.pdf",
};

Deno.test("archiveOneCandidate: different bytes are held before any upload, single file or section package", async () => {
  const one = await pdfWithPageSizes([[101, 201]]);
  const two = await pdfWithPageSizes([[301, 401]]);
  const files = { "https://x.edu/cds.pdf": one, "https://x.edu/A.pdf": one, "https://x.edu/B.pdf": two };
  for (const candidate of [SINGLE, PACKAGE]) {
    const { outcome, steps, rpcs } = await fileThrough(candidate, files, [HELD]);
    assertEquals(steps, ["rpc false"]);
    assertEquals([outcome?.action, outcome?.source_sha256], ["held", "old"]);
    assertEquals(outcome?.held, {
      hold_id: 7, reason: "different_bytes", new: false, incoming_sha256: rpcs[0].p_sha256 as string,
    });
  }
});

Deno.test("archiveOneCandidate: a hold with no document is reported without looking for its file", async () => {
  const files = { "https://x.edu/cds.pdf": await pdfWithPageSizes([[101, 201]]) };
  const { outcome, steps } = await fileThrough(SINGLE, files, [{
    ...HELD, reason: "competing_arrival", new: true, document_id: null, source_sha256: null, storage_path: null,
  }]);
  assertEquals(steps, ["rpc false"]);
  assertEquals([outcome?.document_id, outcome?.storage_path, outcome?.held?.new], [null, null, true]);
});

Deno.test("archiveOneCandidate: a new package stores its parts and bundle, then files them in one call", async () => {
  const files = {
    "https://x.edu/A.pdf": await pdfWithPageSizes([[101, 201]]),
    "https://x.edu/B.pdf": await pdfWithPageSizes([[301, 401]]),
  };
  const filed = { document_id: "d", cds_year: "2025-26", source_sha256: "n", storage_path: "bundle", source_url: "u" };
  const { outcome, steps, rpcs } = await fileThrough(PACKAGE, files, [
    { action: "fresh", storage_path: "bundle" },
    { action: "inserted", ...filed },
  ]);
  const parts = rpcs[1].p_parts as { storage_path: string; notes: Record<string, unknown> }[];
  assertEquals(outcome?.action, "inserted");
  assertEquals(steps, ["rpc false", ...parts.map((p) => `upload ${p.storage_path}`), "upload bundle", "rpc true"]);
  assertEquals(parts.map((p) => [p.notes.sort_order, p.notes.section]), [[1, "A"], [2, "B"]]);
});

Deno.test("archiveOneCandidate: a missing stored object skips the candidate instead of restoring it", async () => {
  const files = { "https://x.edu/cds.pdf": await pdfWithPageSizes([[101, 201]]) };
  const unchanged = { ...HELD, action: "unchanged", source_url: "https://x.edu/cds.pdf" };
  const gone = await fileThrough(SINGLE, files, [unchanged]);
  assertEquals([gone.error instanceof PermanentError, gone.steps], [true, ["rpc false"]]);
  const there = await fileThrough(SINGLE, files, [unchanged], ["s/2025-26/old.pdf"]);
  assertEquals([there.outcome?.action, there.steps], ["unchanged_verified", ["rpc false", "bump"]]);
});

// ── HTTP 403 and truthful school outcomes, through the real pipeline ────────

const REPLY = { hold_id: 1, reason: "different_bytes", new: false, document_id: "d", source_sha256: "s", storage_path: "s/y/old.pdf", source_url: "u" };

// One school check with the network, Storage and record_source_arrival faked.
// A site entry is a status, a list of statuses in turn, HTML, or "pdf".
// `filing` answers record_source_arrival for a year: an action, or an error.
async function checkSchool(
  seed: string,
  site: Record<string, number | number[] | string>,
  filing: (year: string) => string | Error | Record<string, unknown> = () => "unchanged",
  run?: (client: Parameters<typeof archiveOneSchool>[0], school: Parameters<typeof archiveOneSchool>[1]) => ReturnType<typeof archiveOneSchool>,
) {
  const requested: string[] = [];
  const filed: string[] = [];
  const kept = privateStorage();
  const table: Record<string, unknown> = {};
  for (const m of ["update", "eq", "is", "in", "neq", "order", "not"]) table[m] = () => table;
  table.limit = () => Promise.resolve({ data: [{ ipeds_id: "1" }], error: null });
  table.select = (cols: string) =>
    cols === "id" ? Promise.resolve({ data: [{ id: "d" }], error: null }) : table;
  const client = {
    from: () => table,
    rpc: (_fn: string, args: Record<string, unknown>) => {
      const year = String(args.p_cds_year);
      filed.push(year);
      const reply = filing(year);
      if (typeof reply === "object" && !(reply instanceof Error)) return Promise.resolve({ data: reply, error: null });
      return Promise.resolve(
        reply instanceof Error
          ? { data: null, error: { message: reply.message } }
          : { data: { ...REPLY, action: reply, cds_year: year }, error: null },
      );
    },
    storage: {
      getBucket: kept.getBucket,
      from: (bucket: string) =>
        bucket === HTML_PRIVATE_BUCKET ? kept.from() : ({ list: () => Promise.resolve({ data: [{ name: "old.pdf" }], error: null }) }),
    },
  } as unknown as Parameters<typeof archiveOneSchool>[0];
  const pdf = await pdfWithPageSizes([[100, 100]]);
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    let page = site[url] ?? 404;
    let response: Response;
    if (url.endsWith("schools.yaml")) response = new Response("schools: []");
    else if (url.endsWith("school_overrides.yaml")) response = new Response("overrides: []");
    else {
      requested.push(url);
      if (Array.isArray(page)) page = page.length > 1 ? page.shift()! : page[0];
      response = page === "pdf" || page === 200
        ? new Response(pdf.slice().buffer as ArrayBuffer, { headers: { "content-type": "application/pdf" } })
        : typeof page === "number"
        ? new Response("", { status: page })
        : new Response(page, { headers: { "content-type": "text/html" } });
    }
    Object.defineProperty(response, "url", { value: url });
    return Promise.resolve(response);
  }) as typeof fetch;
  const school = { school_id: "synthetic-college", school_name: "Synthetic College", discovery_seed_url: seed };
  try {
    const outcome = await (run ?? archiveOneSchool)(client, school);
    return { outcome, error: undefined, requested, filed };
  } catch (error) {
    return { outcome: undefined, error: error as Error & { category?: string }, requested, filed };
  } finally {
    globalThis.fetch = realFetch;
  }
}

const SEED = "https://synthetic.example.edu/cds/";
const fileFor = (y: string) => `${SEED}CDS_${y}.pdf`;
const [Y22, Y23, Y24] = ["2022-2023", "2023-2024", "2024-2025"].map(fileFor);
const PAGE = [Y24, Y23, Y22].map((u) => `<a href="${u}">Common Data Set</a>`).join("");
const times = (list: string[], url: string) => list.filter((u) => u === url).length;

Deno.test("archiveOneSchool: a refused landing page is permanent, with no second request", async () => {
  const { error, requested } = await checkSchool(SEED, { [SEED]: 403 });
  assertEquals([error instanceof PermanentError, error?.category, requested], [true, "http_403", [SEED]]);
});

Deno.test("archiveOneSchool: a refused file leaves the other years and decides the outcome", async () => {
  const { outcome, requested, filed } = await checkSchool(SEED, { [SEED]: PAGE, [Y24]: 403, [Y23]: "pdf", [Y22]: "pdf" });
  assertEquals([outcome?.outcome, outcome?.action, outcome?.failed_count], ["http_403", "unchanged_verified", 1]);
  assertEquals(outcome?.first_error, `download HTTP 403 (refused) at ${Y24}`);
  assertEquals([times(requested, Y24), filed], [1, ["2023-24", "2022-23"]]);
});

Deno.test("archiveOneSchool: a transient error after a refusal is retried in the check, not on the queue", async () => {
  const back = await checkSchool(SEED, { [SEED]: PAGE, [Y24]: 403, [Y23]: [503, 200], [Y22]: "pdf" });
  assertEquals([back.outcome?.outcome, back.outcome?.failed_count, times(back.requested, Y24)], ["http_403", 1, 1]);
  const down = await checkSchool(SEED, { [SEED]: PAGE, [Y24]: 403, [Y23]: 503, [Y22]: "pdf" });
  assertEquals([down.outcome?.failed_count, times(down.requested, Y23), times(down.requested, Y24)], [2, 2, 1]);
  assertEquals(down.filed, ["2022-23"]);
});

Deno.test("archiveOneSchool: without a refusal a transient error still goes back to the queue", async () => {
  const { error, requested } = await checkSchool(SEED, { [SEED]: PAGE, [Y24]: 503, [Y23]: "pdf", [Y22]: "pdf" });
  assertEquals([error instanceof TransientError, requested], [true, [SEED, Y24]]);
});

Deno.test("archiveOneSchool: a failed database write after a refusal fails the check, once, with its own message", async () => {
  const { error, requested, filed } = await checkSchool(
    SEED,
    { [SEED]: PAGE, [Y24]: 403, [Y23]: "pdf", [Y22]: "pdf" },
    (year) => year === "2023-24" ? new Error("connection reset") : "unchanged",
  );
  assertEquals([error instanceof PermanentError, error?.category], [true, "http_403"]);
  assertEquals(error?.message, "record_source_arrival: connection reset (not retried: HTTP 403 in this check)");
  assertEquals([times(requested, Y23), filed], [1, ["2023-24", "2022-23"]]); // not repeated; the other year still ran
});

Deno.test("archiveOneSchool: a failed database write without a refusal stays retryable", async () => {
  const { error } = await checkSchool(SEED, { [SEED]: PAGE, [Y24]: "pdf" }, () => new Error("connection reset"));
  assertEquals([error instanceof PermanentError, error instanceof TransientError], [false, false]);
});

Deno.test("archiveOneSchool: a refused guess does not relabel a hinted file that was confirmed", async () => {
  const { outcome, requested } = await checkSchool(Y24, { [SEED]: 403, [Y24]: "pdf" });
  assertEquals([outcome?.outcome, outcome?.failed_count, requested], ["checked_unchanged", 0, [SEED, Y24]]);
  const gone = await checkSchool(Y24, { [SEED]: 403 });
  assertEquals(gone.error?.category, "dead_url");
  const down = await checkSchool(Y24, { [SEED]: 403, [Y24]: 503 });
  assertEquals([down.error instanceof PermanentError, down.error?.category], [true, "http_403"]); // no queue retry
});

Deno.test("archiveOneSchool: holds, missed years and clean checks are told apart", async () => {
  const all = { [SEED]: PAGE, [Y24]: "pdf", [Y23]: "pdf", [Y22]: "pdf" };
  const clean = await checkSchool(SEED, all);
  assertEquals([clean.outcome?.outcome, clean.outcome?.action, clean.outcome?.first_error], ["checked_unchanged", "unchanged_verified", null]);
  const held = await checkSchool(SEED, all, (y) => y === "2024-25" ? "held" : "unchanged");
  assertEquals([held.outcome?.outcome, held.outcome?.held_count], ["held", 1]);
  const missed = await checkSchool(SEED, { ...all, [Y22]: 404 });
  assertEquals([missed.outcome?.outcome, missed.outcome?.failed_count], ["partial", 1]);
});

Deno.test("archiveOneSchool: a refused linked page is named although every listed file was confirmed", async () => {
  const sub = "https://synthetic.example.edu/cds/2023-24";
  const page = `<a href="${sub}">Common Data Set 2023-24</a><a href="https://synthetic.example.edu/cds/2024-25">Common Data Set 2024-25</a>`;
  const { outcome } = await checkSchool(SEED, {
    [SEED]: page, [sub]: 403, "https://synthetic.example.edu/cds/2024-25": `<a href="${Y24}">Common Data Set</a>`, [Y24]: "pdf",
  });
  assertEquals([outcome?.outcome, outcome?.failed_count, outcome?.first_error], ["http_403", 0, `HTTP 403 (refused) at ${sub}`]);
});

Deno.test("archiveOneSchool: a listed file that failed is a miss even when a fallback saved its year", async () => {
  const hint = "https://synthetic.example.edu/ir/cds/CDS_2024-2025.pdf";
  const listed = "https://synthetic.example.edu/ir/cds/CDS_2024-2025-v2.pdf";
  const { outcome, requested } = await checkSchool(hint, {
    "https://synthetic.example.edu/ir/cds/": `<a href="${listed}">Common Data Set 2024-25</a>`, [hint]: "pdf",
  });
  assertEquals(requested.slice(1), [listed, hint]);
  assertEquals([outcome?.outcome, outcome?.failed_count, outcome?.first_error], ["partial", 1, `download HTTP 404 at ${listed}`]);
});

Deno.test("schoolOutcome: refusal, then partial, then the action", () => {
  const c = (action: string) => ({ action }) as unknown as Parameters<typeof schoolOutcome>[0][number];
  assertEquals(schoolOutcome([c("inserted")], 1, true), "http_403");
  assertEquals(schoolOutcome([c("inserted")], 1, false), "partial");
  assertEquals(schoolOutcome([c("inserted"), c("held")], 0, false), "inserted");
  assertEquals(schoolOutcome([c("held")], 1, false), "held"); // nothing was archived or confirmed
  assertEquals(schoolOutcome([c("held")], 1, true), "http_403");
  assertEquals(schoolOutcome([c("inserted"), c("held")], 1, false), "partial");
  assertEquals(schoolOutcome([c("unchanged_verified"), c("held")], 1, false), "partial");
  assertEquals(schoolOutcome([c("unchanged_verified"), c("held")], 0, false), "held");
  assertEquals(schoolOutcome([c("unchanged_verified")], 0, false), "checked_unchanged");
  assertEquals(schoolOutcome([c("unchanged_verified")], 1, false), "partial");
});

Deno.test("archiveOnePerYear: a refused file ends its year; another file would go around the refusal", async () => {
  const fetched: string[] = [];
  await archiveOnePerYear(
    [yearDoc("https://e.edu/a.pdf", "2024-25"), yearDoc("https://e.edu/b.pdf", "2024-25"), yearDoc("https://e.edu/c.pdf", "2023-24")],
    (d) => {
      fetched.push(d.url);
      return d.url.endsWith("a.pdf") ? Promise.reject(new PermanentError("403", "http_403")) : Promise.resolve(d.url);
    },
    () => {},
  );
  assertEquals(fetched, ["https://e.edu/a.pdf", "https://e.edu/c.pdf"]);
});

Deno.test("archiveOnePerYear: after a refusal every file is tried, with two retries in all", async () => {
  const docs = ["a", "b", "c", "d"].map((n, i) => yearDoc(`https://e.edu/${n}.pdf`, `202${i}-2${i + 1}`));
  const fetched: string[] = [];
  const reported: string[] = [];
  await archiveOnePerYear(docs, (d) => {
    fetched.push(d.filename);
    return Promise.reject(new DownloadError("503"));
  }, () => {}, () => false, { seen: () => true, onTransientError: (_d, e) => reported.push(e.message) });
  assertEquals(fetched, ["a.pdf", "a.pdf", "b.pdf", "b.pdf", "c.pdf", "d.pdf"]);
  assertEquals(reported, ["503 (first try: 503)", "503 (first try: 503)", "503", "503"]);
});

Deno.test("archiveOnePerYear: never retry or swallow an uncertain upload after a refusal", async () => {
  let writes = 0;
  await assertRejects(
    () => archiveOnePerYear([yearDoc(Y23, "2023-24")], () => {
      writes++;
      return Promise.reject(new TransientError("upload interrupted"));
    }, () => {}, () => false, { seen: () => true, onTransientError: () => {} }),
    TransientError, "upload interrupted",
  );
  assertEquals(writes, 1);
});

Deno.test("archiveManualUrls: a refused address listed twice is requested once", async () => {
  const { outcome, requested } = await checkSchool(SEED, { [Y24]: 403, [Y23]: "pdf" }, undefined, (client, school) =>
    archiveManualUrls(client, school, [Y24, `${Y24}#page=2`, Y23]));
  assertEquals([outcome?.outcome, outcome?.failed_count, requested], ["http_403", 2, [Y24, Y23]]);
});

Deno.test("archiveOneSchool: a direct file is requested once after a refused parent page, and its own 403 is final", async () => {
  const { error, requested } = await checkSchool(Y24, { [SEED]: 403, [Y24]: 403 });
  assertEquals([error?.category, requested], ["http_403", [SEED, Y24]]);
});

Deno.test("archiveOneSchool: dead links beside a refusal are http_403, in either order", async () => {
  for (const [first, last] of [[404, 403], [403, 404]]) {
    const { error, requested } = await checkSchool(SEED, { [SEED]: PAGE, [Y24]: first, [Y23]: 404, [Y22]: last });
    assertEquals([error instanceof PermanentError, error?.category], [true, "http_403"]);
    assertEquals(requested, [SEED, Y24, Y23, Y22]);
  }
});

Deno.test("archiveOneCandidate: a refused section ends its package; the sections after it are not requested", async () => {
  const { error, requested, filed } = await checkSchool(SEED, { "https://x.edu/A.pdf": 403, "https://x.edu/B.pdf": "pdf" }, undefined,
    async (client, school) => {
      await archiveOneCandidate(client, school, PACKAGE as unknown as Parameters<typeof archiveOneCandidate>[2]);
      throw new Error("the package was archived");
    });
  assertEquals([error?.category, requested, filed], ["http_403", ["https://x.edu/A.pdf"], []]);
});

Deno.test("archiveOneSchool: a refused file behind a PDF viewer page is http_403, once", async () => {
  const raw = `${Y24}?__raw=1`;
  const viewer = VIEWER_PAGE.replace("https://archive.example.edu/files/ir/cds2014.pdf?__raw=1", raw);
  const { outcome, requested } = await checkSchool(SEED, { [SEED]: PAGE, [Y24]: viewer, [raw]: 403, [Y23]: "pdf", [Y22]: 404 });
  assertEquals([outcome?.outcome, outcome?.failed_count, times(requested, raw)], ["http_403", 2, 1]);
});

// ── HTML admission, through the real pipeline ───────────────────────────────

const PENDING_HTML = {
  action: "held", reason: "html_pending", html_upload_id: "00000000-0000-4000-8000-000000000001", hold_id: null, new: true,
  document_id: null, cds_year: "2025-26", source_sha256: null, storage_path: null,
};
const KEPT_HTML = [
  "bucket html-admission-private", "private upload upsert=false", "private download", "html_admission_received",
];
const CDS_TABLE = "<table><tr><th>Common Data Set</th><td>123</td></tr></table>";
const text = (s: string) => new TextEncoder().encode(s);
const latin = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

Deno.test("archiveOneCandidate: HTML under a binary label is filed as HTML, so it meets the gate", async () => {
  const page = `<html><body>${CDS_TABLE}</body></html>`;
  const disguised = [CDS_TABLE, `<!--${"x".repeat(600)}-->${page}`, `\xff${page}`, `\x1c${page}`, `\xff\xfe${page}`];
  for (const type of ["application/pdf", "application/octet-stream", "application/vnd.ms-excel"]) {
    for (const body of disguised) {
      const files = { [SINGLE.url]: latin(body) };
      const on = await fileThrough(SINGLE, files, [PENDING_HTML, PENDING_HTML, { complete: true }], [], type);
      assertEquals([on.outcome?.held?.reason, on.rpcs[0].p_ext], ["html_pending", "html"]);
      assertEquals(on.steps, ["rpc false", "rpc false", ...KEPT_HTML]);
      // Admission off: still filed, under its true format.
      const off = await fileThrough(SINGLE, files, [{ action: "fresh", storage_path: "p" }, { ...HELD, action: "inserted" }], [], type);
      assertEquals([off.outcome?.action, off.steps], ["inserted", ["rpc false", "upload p", "rpc true"]]);
    }
  }
});

Deno.test("archiveOneCandidate: genuine binaries keep their label", async () => {
  const cases: [string, string, string][] = [
    ["<br /><b>Warning</b>: stray output\n%PDF-1.4\n%%EOF", "application/pdf", "pdf"],
    ["\n%PDF-1.4\n%%EOF", "application/pdf", "pdf"],
    ["\x09\x08\x10\x00\x00\x06\x05\x00", "application/vnd.ms-excel", "xls"], // workbook stream without OLE2
    ['<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Workbook><Table ss:A="1"/></Workbook>', "application/vnd.ms-excel", "xls"],
    ["PK\x03\x04<html>", "application/pdf", "xlsx"],
  ];
  for (const [body, type, ext] of cases) {
    const { rpcs } = await fileThrough(SINGLE, { [SINGLE.url]: latin(body) }, [HELD], [], type);
    assertEquals(rpcs[0].p_ext, ext, body);
  }
});

const HTML_PACKAGE = {
  ...PACKAGE, filename: "package.html",
  parts: ["A", "C"].map((section) => ({ section, filename: `${section}.html`, url: `https://x.edu/${section}.html` })),
};

Deno.test("archiveOneCandidate: one page served for every section is a single file; distinct sections stay a package", async () => {
  const [a, c] = ["A", "C"].map((s) => text(`<html><body>${s}${CDS_TABLE}</body></html>`));
  const same = await fileThrough(HTML_PACKAGE, { "https://x.edu/A.html": a, "https://x.edu/C.html": a },
    [PENDING_HTML, PENDING_HTML, { complete: true }], [], "text/html");
  assertEquals([same.rpcs[0].p_parts, same.rpcs[0].p_sha256], [[], await sha256Hex(a)]);
  assertEquals(same.steps, ["rpc false", "rpc false", ...KEPT_HTML]);
  const both = await fileThrough(HTML_PACKAGE, { "https://x.edu/A.html": a, "https://x.edu/C.html": c }, [HELD], [], "text/html");
  assertEquals([(both.rpcs[0].p_parts as unknown[]).length, both.steps], [2, ["rpc false"]]);
  // A package is never kept as one original, even if the reply asks for it.
  const wrong = await fileThrough(HTML_PACKAGE, { "https://x.edu/A.html": a, "https://x.edu/C.html": c }, [PENDING_HTML], [], "text/html");
  assertEquals([wrong.error instanceof TransientError, wrong.steps], [true, ["rpc false"]]);
});

Deno.test("archiveOneSchool: a failed HTML retention leaves the other years and is reported for a retry", async () => {
  const site = { [SEED]: PAGE, [Y24]: CDS_TABLE, [Y23]: "pdf", [Y22]: "pdf" };
  const filing = (received: Error | Record<string, unknown>) => (year: string) =>
    year === "2024-25" ? PENDING_HTML : year === "undefined" ? received : "unchanged";
  const failed = await checkSchool(SEED, site, filing(new Error("secret text")));
  assertEquals(failed.filed, ["2024-25", "2024-25", "undefined", "2023-24", "2022-23"]);
  assertEquals([failed.error instanceof TransientError, failed.error?.message],
    [true, "HTML for 2024-25 is held but not kept: html_admission_received: error"]);
  const kept = await checkSchool(SEED, site, filing({ complete: true }));
  assertEquals([kept.outcome?.outcome, kept.outcome?.held_count, kept.outcome?.failed_count], ["held", 1, 0]);
  const manual = await checkSchool(SEED, site, filing({ complete: false }), (client, school) =>
    archiveManualUrls(client, school, [Y24, Y23]));
  assertEquals([manual.outcome?.outcome, manual.outcome?.failed_count, manual.outcome?.first_error],
    ["partial", 1, "HTML for 2024-25 is held but not kept: html_admission_received: unexpected reply"]);
});

Deno.test("a later missing object reports a processor fault without hiding the initial refusal", async () => {
  let faults = 0;
  const { outcome, requested } = await checkSchool(
    SEED, { [SEED]: PAGE, [Y24]: 403, [Y23]: "pdf", [Y22]: "pdf" },
    (year) => year === "2023-24"
      ? { ...REPLY, action: "unchanged", storage_path: "s/y/missing.pdf" }
      : "unchanged",
    (client, school) => archiveOneSchool(client, {
      ...school, onProcessorFault: () => { faults++; },
    }),
  );
  assertEquals([faults, times(requested, Y24)], [1, 1]);
  assertEquals([outcome?.outcome, outcome?.failed_count], ["http_403", 2]);
  assertEquals(outcome?.first_error, `download HTTP 403 (refused) at ${Y24}`);
});
