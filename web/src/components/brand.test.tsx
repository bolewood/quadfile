import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Footer } from "./Footer";
import { Nav } from "./Nav";
import { HEADER_LOCKUP, HeaderLockup, LOCKUP_SRC } from "./Lockup";
import AboutPage from "../app/about/page";
import { LLMS_TXT } from "../lib/llms-txt";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: () => {}, prefetch: () => {} }),
}));
vi.mock("@/lib/supabase", () => ({ supabase: {} }));
vi.mock("@/lib/queries", () => ({ fetchSiteStats: vi.fn(async () => null) }));

// The <a> elements whose href is exactly "/", with their inner HTML.
function homeLinks(html: string): string[] {
  return [...html.matchAll(/<a\b[^>]*href="\/"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => m[1]);
}

describe("header lockup", () => {
  // Guards the header losing the lantern lockup (back to text, or to nothing): the home link's
  // accessible name comes from the lockup image, so removing it leaves the link nameless.
  it("links home with the lockup image named Quadfile", () => {
    const links = homeLinks(renderToStaticMarkup(<Nav />));
    expect(links).toHaveLength(1);
    const [inner] = links;
    expect(inner).toMatch(/<img\b[^>]*src="\/brand\/quadfile-lockup-ink\.svg"/);
    expect(inner).toMatch(/<img\b[^>]*alt="Quadfile"/);
    // No other text in the link, so the name is exactly "Quadfile".
    expect(inner.replace(/<[^>]+>/g, "").trim()).toBe("");
  });

  // Guards phones getting the full lockup: below the nav-row breakpoint the compact file is used,
  // and the CSS height switch uses the same breakpoint.
  it("swaps to the compact lockup on phones at the CSS breakpoint", () => {
    const html = renderToStaticMarkup(<HeaderLockup />);
    expect(html).toContain(`<source media="${HEADER_LOCKUP.phoneQuery}" srcSet="${LOCKUP_SRC.compact}"`);
    const css = readFileSync(join(SRC, "app/tokens.css"), "utf8");
    const block = css.slice(css.indexOf(`@media ${HEADER_LOCKUP.phoneQuery}`));
    expect(block.slice(0, block.indexOf("}\n}"))).toMatch(/\.cd-header-lockup \{ height: 24px; \}/);
  });

  // Guards a lockup file that is missing or swapped for one with script or remote references.
  it("ships the lockup files without scripts, handlers or external references", () => {
    for (const src of Object.values(LOCKUP_SRC)) {
      const svg = readFileSync(join(PUBLIC, src.slice(1)), "utf8");
      expect(svg, src).toMatch(/^<svg /);
      expect(svg, src).not.toMatch(/<script|<foreignObject|\son\w+=|href=|url\(/i);
    }
  });
});

describe("footer", () => {
  it("names the owner of record and the former name in plain text", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain("Quadfile is a project of Bolewood Group, LLC.");
    expect(html).toContain("Formerly collegedata.fyi.");
    // The former name is not a link or a logo.
    expect(html).not.toMatch(/<a[^>]*>[^<]*collegedata\.fyi/i);
  });

  // Guards the former name being set next to the mark: the lockup sits alone in its own element.
  it("keeps the former name out of the lockup's element", () => {
    const html = renderToStaticMarkup(<Footer />);
    const lockup = /<div data-footer-lockup="[^"]*">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
    expect(lockup).toMatch(/<img\b[^>]*alt="Quadfile"/);
    expect(lockup.replace(/<[^>]+>/g, "")).toBe("");
  });
});

describe("former-name notes", () => {
  // Shown until 2027-05-29 (see FORMER_NAME in lib/site.ts). When they are removed, delete this block.
  it("says the old name in plain text on About and in llms.txt", async () => {
    const html = renderToStaticMarkup(await AboutPage());
    expect(html).toContain("Quadfile was called collegedata.fyi until November 2026.");
    expect(html).not.toMatch(/<a[^>]*>[^<]*collegedata\.fyi/i);
    expect(LLMS_TXT).toContain("Quadfile was formerly collegedata.fyi.");
  });

  it("reads the old name from FORMER_NAME in the footer and API docs", () => {
    for (const file of ["components/Footer.tsx", "app/api/page.tsx"]) {
      const text = readFileSync(join(SRC, file), "utf8");
      expect(text, file).toMatch(/Formerly \{FORMER_NAME\}/);
    }
  });
});

// The old name or a `.fyi` host may appear in web/src only on a line allowed here, scoped to the
// file that needs it, with the reason. Anything else is user-visible, generated or documentation
// copy and must say Quadfile.
const SRC = fileURLToPath(new URL("../", import.meta.url));
const PUBLIC = fileURLToPath(new URL("../../public/", import.meta.url));

const ALLOWED: Array<{ file: RegExp; line: RegExp; why: string }> = [
  { file: /^lib\/pipeline-observation\.ts$/, line: /bolewood\\\/\(\?:collegedata-fyi\|quadfile\)/, why: "run-URL pattern accepts both repo names (stored heartbeats keep the old one)" },
  { file: /^lib\/site\.ts$/, line: /FORMER_NAME = "collegedata\.fyi"/, why: "the footer's plain-text former name" },
  { file: /^lib\/(old-api-host|old-site-redirect|client-info)\.ts$/, line: /collegedata/i, why: "old hosts: redirect and archive-URL compatibility" },
  { file: /^proxy\.ts$/, line: /api\\\\\.collegedata\\\\\.fyi/, why: "old API host in the proxy matcher" },
  { file: /^lib\/api-usage\.ts$/, line: /x-collegedata-|x-collegedata/, why: "old client header, accepted until day +30" },
  { file: /^(app\/api\/page|app\/privacy\/page|lib\/llms-txt)\.tsx?$/, line: /X-CollegeData-Client/, why: "docs name the old header that still works" },
  { file: /^app\/api\/page\.tsx$/, line: /bin\/collegedata(-mcp)?\.js/, why: "script path inside the repo (file names are unchanged)" },
  { file: /^components\/AlignmentGap\w*\.tsx$/, line: /collegedata:select-school/, why: "internal DOM event name" },
  { file: /^lib\/discovery\/content\/README\.md$/, line: /cd \/path\/to\/collegedata-fyi/, why: "local checkout directory name" },
  { file: /^lib\/sentry\.ts$/, line: /"collegedata-fyi"/, why: "Sentry project slug" },
  { file: /^lib\/queries\.ts$/, line: /COLLEGEDATA-FYI-[A-Z0-9]+/, why: "Sentry issue id in a comment" },
  { file: /^app\/api\/sentry-verify\/route\.ts$/, line: /collegedata-sentry-verify/, why: "internal diagnostic text" },
  { file: /^lib\/snapshot-data\.ts$/, line: /collegedata\.duckdb/, why: "still answers the old snapshot file name" },
  { file: /^lib\/__fixtures__\/compare-15-schools\.json$/, line: /"archive_url": "https:\/\/www\.collegedata\.fyi\/schools\//, why: "recorded production rows: school_browser_rows/school_merit_profile archive_url still store the old host (compare never serves it)" },
  { file: /^data\/community\/projects\.ts$/, line: /AidAtlas\/blob\/main\/backend\/app\/services\/collegedata\.py|college-stats\/blob\/main\/release-notes\/cds-urls-collegedata\.md/, why: "third-party project links" },
];

function sourceFiles(dir: string, extensions: RegExp, skipTests: boolean): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path, extensions, skipTests);
    if (skipTests && /\.test\.tsx?$/.test(name)) return [];
    return extensions.test(name) ? [path] : [];
  });
}

function linesOf(root: string, files: string[]) {
  return files.flatMap((f) =>
    readFileSync(f, "utf8")
      .split("\n")
      .map((text, i) => ({ file: relative(root, f), where: `${relative(root, f)}:${i + 1}`, text })),
  );
}

describe("brand spelling in web/src", () => {
  const lines = linesOf(SRC, sourceFiles(SRC, /\.(tsx?|json|md)$/, true));

  // Guards a bulk replace leaving the old name (or a `.fyi` host) in copy, and an unlisted use creeping in.
  it("keeps the old name and `.fyi` only on allowed lines", () => {
    const offenders = lines
      .filter(({ text }) => /collegedata|\.fyi/i.test(text))
      .filter(({ file, text }) => !ALLOWED.some((a) => a.file.test(file) && a.line.test(text)))
      .map(({ where, text }) => `${where}: ${text.trim().slice(0, 100)}`);
    expect(offenders).toEqual([]);
  });

  // Guards a replace that mangled a host or a name: QuadFile, Quad File, QUAD-FILE, quadfile.fyi, api.Quadfile.
  it("never uses a wrong spelling of the new name", () => {
    const wrong = [/quad[- ]file/i, /quadfile\.fyi/i, /QuadFile/, /\b(?:api|www)\.Quadfile/];
    const offenders = lines.filter(({ text }) => wrong.some((re) => re.test(text))).map(({ where }) => where);
    expect(offenders).toEqual([]);
  });

  // The all-caps name belongs to the Open Graph images, which cannot use CSS; the wordmark uses CSS.
  it("keeps the all-caps QUADFILE to the image generators", () => {
    const offenders = lines
      .filter(({ text }) => /QUADFILE(?!_)/.test(text))
      .filter(({ file }) => !/(^|\/)opengraph-image\.tsx$/.test(file))
      .map(({ where }) => where);
    expect(offenders).toEqual([]);
  });
});

describe("brand spelling in static pages under web/public", () => {
  const lines = linesOf(PUBLIC, sourceFiles(join(PUBLIC, "design-system"), /\.html$/, false));

  // Guards the static design-system page keeping the old wordmark or host.
  it("has no old name, .fyi host or wrong spelling in the design-system page", () => {
    expect(lines.length).toBeGreaterThan(50);
    const offenders = lines
      .filter(({ text }) => /collegedata|\.fyi|quad[- ]file|quadfile\.fyi/i.test(text) || /QuadFile/.test(text))
      .map(({ where, text }) => `${where}: ${text.trim().slice(0, 100)}`);
    expect(offenders).toEqual([]);
  });
});
