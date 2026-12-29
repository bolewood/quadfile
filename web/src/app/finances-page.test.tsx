import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { gain, loss, school } from "@/lib/__fixtures__/finance-fixture";
import type { Finance, Year } from "@/components/finance-model";
import { financeDescription, financeIntro, financeOmission, financeTitle } from "@/lib/finance-copy";
import { FINANCE_OUT_OF_SCOPE } from "@/lib/finance-pilot-digests";

const mocks = vi.hoisted(() => ({ filings: {} as Record<string, Finance>, pilot: {} as Record<string, Finance>, alias: vi.fn(), enabled: vi.fn() }));
const missing = new Error("NEXT_NOT_FOUND");
vi.mock("@/lib/finance-preview", () => ({ financePreview: (slug: string) => mocks.filings[slug] ?? null }));
vi.mock("@/lib/finance-pilot", () => ({ financePilot: (slug: string) => mocks.pilot[slug] ?? null }));
vi.mock("@/lib/finance-preview-enabled", () => ({ financePreviewEnabled: mocks.enabled }));
vi.mock("@/lib/queries", () => ({ fetchCanonicalSchoolId: mocks.alias }));
vi.mock("next/navigation", () => ({
  notFound: () => { throw missing; },
  permanentRedirect: (url: string) => { throw new Error(url); },
}));

import FinancesPage, { generateMetadata } from "./schools/[school_id]/finances/page";

const early = { ...gain, source: { ...gain.source, status: "Provisional release" } };
const named = (name: string, unitid: string, ...years: Year[]): Finance => ({ ...school(...years), name, unitid });
const at = (school_id: string) => ({ params: Promise.resolve({ school_id }) });
const without = (year: Year, ...codes: string[]): Year => ({
  ...year,
  items: { ...year.items, ...Object.fromEntries(codes.map((c) => [c, { ...year.items[c], value: null, reason: "Held" }])) },
});

beforeEach(() => {
  mocks.alias.mockReset();
  mocks.enabled.mockReturnValue(false);
  mocks.pilot = {};
  mocks.filings = { alpha: named("Alpha College", "111111", loss, early), beta: named("Beta University", "222222", loss, early) };
});

describe("finance page", () => {
  it("is not found for every school while the preview is off, and for schools outside it", async () => {
    await expect(FinancesPage(at("gamma"))).rejects.toBe(missing);
    mocks.filings = {};
    for (const id of ["alpha", "beta"]) {
      await expect(FinancesPage(at(id))).rejects.toBe(missing);
      const meta = await generateMetadata(at(id));
      expect(meta.robots).toEqual({ index: false, follow: false });
      expect(meta.alternates).toBeUndefined();
    }
  });

  it("serves the pilot without the local preview, unlabeled, indexed and without resolving aliases", async () => {
    mocks.pilot = { gamma: named("Gamma College", "333333", loss, early) };
    const html = renderToStaticMarkup(await FinancesPage(at("gamma")));
    expect(html).not.toMatch(/preview|may change/i);
    expect(await generateMetadata(at("gamma"))).toMatchObject({
      alternates: { canonical: "/schools/gamma/finances" },
      robots: { index: true, follow: true },
    });
    await expect(FinancesPage(at("former-gamma"))).rejects.toBe(missing);
    expect(mocks.alias).not.toHaveBeenCalled();
  });

  it("labels the page only in the opted-in local preview", async () => {
    const header = async () => renderToStaticMarkup(await FinancesPage(at("alpha"))).match(/<header class="rf-intro">.*?<\/header>/)![0];
    expect(await header()).not.toMatch(/preview|local/i);
    mocks.enabled.mockReturnValue(true);
    expect(await header()).toContain('<span class="cd-chip">Preview</span> Local development only.');
  });

  it("keeps a filing with every headline figure withheld out of search", async () => {
    const held = (year: Year) => ({ ...without(year, "F2D16", "F2E131", "F2H02"), position: false });
    mocks.pilot = { gamma: named("Gamma College", "333333", held(loss), held(early)), delta: named("Delta College", "444444", held(loss), early) };
    expect((await generateMetadata(at("gamma"))).robots).toEqual({ index: false, follow: false });
    expect((await generateMetadata(at("delta"))).robots).toEqual({ index: true, follow: true });
  });

  it("gives the reason for reviewed omissions only, and never guesses at another gap", async () => {
    const intro = async (id: string, ...fys: number[]) => {
      mocks.filings[id] = named("Any College", "444444", ...fys.map((fy) => ({ ...gain, fy })));
      return renderToStaticMarkup(await FinancesPage(at(id))).match(/<header class="rf-intro">.*?<\/header>/)![0];
    };
    expect(Object.keys(FINANCE_OUT_OF_SCOPE)).toEqual(["linfield-university", "palm-beach-atlantic-university"]);
    expect(await intro("linfield-university", 2022, 2023)).toMatch(/2019 through 2021 [^.]*multi-campus/);
    expect(await intro("palm-beach-atlantic-university", 2020, 2021)).toMatch(/Fiscal 2019 [^.]*multi-campus/);
    expect(await intro("bates", 2021, 2023)).not.toMatch(/multi-campus/);
    // A listed year that is on the page is not described as missing.
    expect(financeOmission(school({ ...gain, fy: 2019 }), [2019])).toBeNull();
  });

  it("does not prefetch the overview from either link", () => {
    const source = readFileSync(new URL("./schools/[school_id]/finances/page.tsx", import.meta.url), "utf8");
    expect(source.match(/<Link /g)).toHaveLength(2);
    expect(source.match(/<Link href=\{hub\} prefetch=\{false\}>/g)).toHaveLength(2);
  });

  it("only resolves aliases in an enabled preview and only redirects to eligible filings", async () => {
    mocks.alias.mockResolvedValue("alpha");
    await expect(FinancesPage(at("former"))).rejects.toBe(missing);
    expect(mocks.alias).not.toHaveBeenCalled();
    mocks.enabled.mockReturnValue(true);
    await expect(FinancesPage(at("former"))).rejects.toThrow("/schools/alpha/finances");
    mocks.alias.mockResolvedValue("outside");
    await expect(FinancesPage(at("other"))).rejects.toBe(missing);
  });

  it("owns its canonical and dated title, stays unindexed in the local preview and drops the archive's share card", async () => {
    const title = "Alpha College Endowment & Finances, FY2023";
    expect(await generateMetadata(at("alpha"))).toMatchObject({
      title: { absolute: title },
      alternates: { canonical: "/schools/alpha/finances" },
      robots: { index: false, follow: false },
      openGraph: { url: "/schools/alpha/finances", title, images: [] },
      twitter: { title, images: [] },
    });
  });

  it("renders one school's figures with working links back, and remounts for the next school", async () => {
    const [alpha, beta] = [await FinancesPage(at("alpha")), await FinancesPage(at("beta"))];
    const html = renderToStaticMarkup(alpha);
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html.match(/href="\/schools\/alpha"/g)).toHaveLength(2);
    expect(html).not.toContain("Beta");
    for (const [, id] of html.matchAll(/href="#([^"]+)"/g))
      if (id !== "main-content") expect(html).toContain(`id="${id}"`);
    const chapterKey = (page: typeof alpha) =>
      (page.props.children as { key: string | null; props: { finance?: Finance } }[]).find((c) => c.props.finance)?.key;
    expect([chapterKey(alpha), chapterKey(beta)]).toEqual(["111111", "222222"]);
  });

  it("opens and closes on a link to the school's overview, named in full", async () => {
    const name = "Washington University in St Louis";
    mocks.filings.long = named(name, "333333", loss, early);
    const html = renderToStaticMarkup(await FinancesPage(at("long")));
    const link = `<a href="/schools/long">← ${name} overview</a>`;
    const header = html.match(/<header class="rf-intro">.*?<\/header>/)![0];
    expect(header).toMatch(/^<header class="rf-intro"><nav aria-label="Breadcrumb"><a /);
    expect(header).toContain(link);
    expect(header.match(/<a /g)).toHaveLength(1);
    expect(header).toContain(`<h1>${name} <em>finances</em></h1>`);
    expect(header).toContain(financeIntro(mocks.filings.long));
    expect(header).not.toMatch(/>Finances<|<img|<button/);
    const foot = html.slice(html.indexOf('class="rf-bottom"'));
    expect(foot).toContain(link);
    expect(foot).toContain('href="#main-content"');
  });

  it("keeps the masthead in the school's inks, and readable on paper", () => {
    const css = readFileSync(new URL("../components/finance.css", import.meta.url), "utf8");
    const rule = (source: string) => source.match(/\.rf-intro \{[^}]*\}/)![0];
    expect(rule(css)).toMatch(/background: var\(--ink-a, var\(--forest\)\)/);
    expect(rule(css)).toMatch(/border-bottom: [^;]*var\(--ink-b, var\(--ochre\)\)/);
    const print = rule(css.slice(css.indexOf("@media print")));
    expect(print).toContain("background: none");
    expect(print).toContain("color: var(--ink)");
  });
});

describe("finance copy", () => {
  const long = "Washington University in St Louis";

  it("fits search limits and names every period and provisional release", () => {
    for (const name of ["Example College", long]) {
      const finance = named(name, "1", loss, early);
      expect(financeTitle(finance).length).toBeLessThanOrEqual(60);
      expect(financeTitle(finance)).toMatch(/FY2023$/);
      expect(financeDescription(finance).length).toBeLessThanOrEqual(155);
      expect(financeDescription(finance)).toMatch(/provisional/);
      expect(financeDescription(finance)).toMatch(/2022/);
    }
    expect(financeTitle(named(long, "1", early))).toBe(long + " Finances, FY2023");
    expect(financeIntro(school(gain))).not.toMatch(/provisional|Compare/);
  });

  it("spans six years in runs, naming gaps and both provisional releases", () => {
    const six = [2019, 2020, 2021, 2022, 2023, 2024].map((fy) => ({ ...gain, fy, source: fy > 2022 ? early.source : gain.source }));
    expect(financeIntro(school(...six))).toBe("Compare fiscal 2019 through 2024. The 2023 and 2024 figures are provisional.");
    expect(financeIntro(school(...six.filter((y) => y.fy !== 2020)))).toMatch(/^Compare fiscal 2019 and 2021 through 2024\./);
    for (const name of ["Rice University", "Example College", long, "Case Western Reserve University"])
      for (const years of [six, six.filter((y) => y.fy !== 2021)]) {
        const text = financeDescription(named(name, "1", ...years));
        expect(text.length).toBeLessThanOrEqual(155);
        expect(text).toMatch(/2019.*2024/);
        expect(text).toMatch(/2023 \(provisional\)|2023 and 2024 provisional/);
        expect(financeTitle(named(name, "1", ...years))).toMatch(/FY2024$/);
      }
  });

  it("promises only the figures on file", () => {
    const unendowed = school(without(gain, "F2H02"));
    expect(financeTitle(unendowed)).toBe("Example College Finances: Revenue & Expenses, FY2023");
    expect(financeDescription(unendowed)).not.toMatch(/endowment/i);
    const bare = school({ ...without(gain, "F2H02", "F2D16", "F2E131"), position: false, included: null });
    expect(financeTitle(bare)).toBe("Example College Finances, FY2023");
    expect(financeDescription(bare)).not.toMatch(/revenue|expenses|endowment|balance/i);
  });

  it("describes the year the page opens on", () => {
    const held = { ...early, included: null, excluded: null, reasons: { diagram: "Held" } };
    expect(financeDescription(school(loss, held))).toMatch(/2023.*provisional/);
    expect(financeTitle(school(loss, held))).toMatch(/FY2022$/);
  });
});
