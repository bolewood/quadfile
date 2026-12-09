import { assertEquals, assertFalse, assertRejects } from "jsr:@std/assert";
import { PDFDocument } from "npm:pdf-lib@1.17.1";
import {
  buildHtmlBundle,
  buildPdfBundle,
  type DownloadResult,
  downloadThroughPdfViewer,
  downloadWithCaps,
  extractHtmlFragment,
  isHtmlStoragePath,
  isShrinkingRefresh,
  nonHtmlPreservedOutcome,
  pdfPageCount,
  PermanentError,
  TransientError,
  archiveOnePerYear,
  hasYearChoices,
  heldYearStops,
  orderByHeldSource,
  pickSameFileDocument,
  sectionPartsMatchSourceNotes,
} from "./archive.ts";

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

function packageNotes(parts: { sort_order: number; sha256: string }[]) {
  return {
    source_package: {
      kind: "section_package",
      assembled_at: "2026-10-05T02:47:38.715Z",
      bundle_sha256: "bundle-built-with-dated-metadata",
      parts,
    },
  };
}

Deno.test("section package with identical ordered parts matches prior source", () => {
  const notes = packageNotes([
    { sort_order: 2, sha256: "bbb" },
    { sort_order: 1, sha256: "aaa" },
  ]);

  assertEquals(
    sectionPartsMatchSourceNotes(notes, [{ sha256: "aaa" }, { sha256: "bbb" }]),
    true,
  );
});

Deno.test("section package with changed, reordered, or extra parts does not match", () => {
  const notes = packageNotes([
    { sort_order: 1, sha256: "aaa" },
    { sort_order: 2, sha256: "bbb" },
  ]);

  assertFalse(
    sectionPartsMatchSourceNotes(notes, [{ sha256: "aaa" }, { sha256: "ccc" }]),
  );
  assertFalse(
    sectionPartsMatchSourceNotes(notes, [{ sha256: "bbb" }, { sha256: "aaa" }]),
  );
  assertFalse(
    sectionPartsMatchSourceNotes(notes, [
      { sha256: "aaa" },
      { sha256: "bbb" },
      { sha256: "ccc" },
    ]),
  );
});

Deno.test("source without package notes never matches section parts", () => {
  assertFalse(sectionPartsMatchSourceNotes(null, [{ sha256: "aaa" }]));
  assertFalse(sectionPartsMatchSourceNotes({}, [{ sha256: "aaa" }]));
  assertFalse(sectionPartsMatchSourceNotes(packageNotes([]), []));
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

Deno.test("pickSameFileDocument: an earlier unknown filing of the same bytes is kept (#540)", () => {
  const rows = [{ id: "b", cds_year: "unknown" }];
  assertEquals(pickSameFileDocument(rows, "2024-25"), rows[0]);
});

Deno.test("pickSameFileDocument: the same file under another real year is not filed again", () => {
  const rows = [{ id: "z", cds_year: "2023-24" }, { id: "a", cds_year: "2022-23" }];
  assertEquals(pickSameFileDocument(rows, "2024-25")?.id, "a");
});

Deno.test("pickSameFileDocument: no match, or a match in the resolved year, inserts as before", () => {
  assertEquals(pickSameFileDocument([], "2024-25"), null);
  assertEquals(pickSameFileDocument([{ id: "a", cds_year: "2024-25" }], "2024-25"), null);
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

Deno.test("nonHtmlPreservedOutcome protects existing PDF/XLSX sources while allowing HTML or missing blobs to refresh", async () => {
  assertEquals(isHtmlStoragePath("school/2025-26/abc.html"), true);
  assertFalse(isHtmlStoragePath("school/2025-26/abc.pdf"));

  const mockSupabase = (existingName: string | null) =>
    ({
      storage: {
        from: () => ({
          list: () => Promise.resolve({ data: existingName ? [{ name: existingName }] : [], error: null }),
        }),
      },
    }) as unknown as Parameters<typeof nonHtmlPreservedOutcome>[0];

  const preservedPdf = await nonHtmlPreservedOutcome(
    mockSupabase("doc.pdf"),
    "school-a",
    "doc-1",
    { sha256: "pdf-sha", storage_path: "school-a/2025-26/doc.pdf" },
    "2025-26",
    "https://example.edu/cds.html",
  );
  assertEquals(preservedPdf, {
    action: "unchanged_verified",
    document_id: "doc-1",
    cds_year: "2025-26",
    source_sha256: "pdf-sha",
    resolved_url: "https://example.edu/cds.html",
    storage_path: "school-a/2025-26/doc.pdf",
  });

  assertEquals(
    await nonHtmlPreservedOutcome(
      mockSupabase(null),
      "school-a",
      "doc-1",
      { sha256: "pdf-sha", storage_path: "school-a/2025-26/doc.pdf" },
      "2025-26",
      "https://example.edu/cds.html",
    ),
    null,
  );
  assertEquals(
    await nonHtmlPreservedOutcome(
      mockSupabase("old.html"),
      "school-a",
      "doc-1",
      { sha256: "html-sha", storage_path: "school-a/2025-26/old.html" },
      "2025-26",
      "https://example.edu/cds.html",
    ),
    null,
  );
});

Deno.test("downloadWithCaps: HTTP 403 and 405 report blocked for automated requests (works in a browser)", async () => {
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = (() => {
      const res = new Response("Forbidden", { status: 403 });
      Object.defineProperty(res, "url", { value: "https://example.edu/cds.pdf" });
      return Promise.resolve(res);
    }) as typeof fetch;
    await assertRejects(
      () => downloadWithCaps("https://example.edu/cds.pdf"),
      TransientError,
      "download HTTP 403 blocked for automated requests (works in a browser) at https://example.edu/cds.pdf",
    );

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
