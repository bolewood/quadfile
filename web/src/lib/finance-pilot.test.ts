import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync) };
});
// The sitemap's other sections read the database.
vi.mock("./queries", () => ({ fetchServedManifest: async () => [], aggregateSchools: () => [] }));
vi.mock("./acceptance-history-data", () => ({
  acceptanceRateSitemap: async () => [],
  earlyDecisionSitemap: async () => [],
  gpaSitemap: async () => [],
}));
import sitemap from "@/app/sitemap";
import type { Finance } from "@/components/finance-model";
import { almanacSchools } from "./almanac-pilot";
import { financePilot, financeSitemap } from "./finance-pilot";
import { FINANCE_PILOT_SHA256 } from "./finance-pilot-digests";
import { FINANCE_PILOT_SLUGS, financePilotEnabled, isFinancePilotPath } from "./finance-pilot-enabled";
import { financePreview } from "./finance-preview";

const src = fileURLToPath(new URL("..", import.meta.url));
// The reviewed NCES files, one digest per line, set the fiscal years.
const pins = readFileSync(`${src}../../tools/ipeds/finance_sources.sha256`, "utf8");
const finance = [...pins.matchAll(/^([0-9a-f]{64}) {2}F\d\d(\d\d)_F2\.zip$/gm)].map(([, sha256, yy]) => ({ fy: 2000 + Number(yy), sha256 }));
const folder = `${src}data/finance/`;
const file = (slug: string) => readFileSync(`${folder}${slug}.json`);

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "production")
    .stubEnv("VERCEL", undefined)
    .stubEnv("VERCEL_ENV", undefined)
    .stubEnv("FINANCE_PILOT_OFF", undefined)
    .stubEnv("FINANCE_PREVIEW", undefined);
});

describe("finance pilot audience", () => {
  it.each([
    ["production", "1", "production", undefined, true],
    ["production", undefined, undefined, undefined, true],
    ["production", "1", "preview", undefined, false],
    ["production", undefined, "preview", undefined, false],
    ["production", "1", "development", undefined, false],
    ["production", "1", undefined, undefined, false],
    ["development", undefined, undefined, undefined, false],
    ["test", undefined, undefined, undefined, false],
    ["production", "1", "production", "1", false],
    ["production", undefined, undefined, "0", false],
  ])("in %s, Vercel %s, target %s, off switch %s: %s", (mode, vercel, target, off, served) => {
    vi.stubEnv("NODE_ENV", mode).stubEnv("VERCEL", vercel).stubEnv("VERCEL_ENV", target).stubEnv("FINANCE_PILOT_OFF", off);
    expect(financePilotEnabled()).toBe(served);
    expect(isFinancePilotPath("/schools/bates/finances")).toBe(served);
    expect(financePilot("bates") !== null).toBe(served);
  });

  it("serves only listed schools, by their exact slug", () => {
    for (const slug of ["cornell", "emory", "middlebury-college", "northeastern", "Bates", "../finance/bates", "%62ates", "bates/", "", "constructor", "__proto__"]) {
      expect(financePilot(slug), slug).toBeNull();
      expect(isFinancePilotPath(`/schools/${slug}/finances`), slug).toBe(false);
    }
    for (const path of ["/schools/bates/finances/", "/schools/bates/finances\n", "/schools/bates", "/x/schools/bates/finances"])
      expect(isFinancePilotPath(path), path).toBe(false);
  });

  it("leaves the school hub's local preview off in production", () => {
    vi.stubEnv("FINANCE_PREVIEW", "1");
    for (const slug of FINANCE_PILOT_SLUGS) expect(financePreview(slug)).toBeNull();
  });
});

describe("finance sitemap", () => {
  const urlOf = (slug: string) => `https://www.quadfile.org/schools/${slug}/finances`;
  const urls = () => financeSitemap().map(({ url }) => url);

  it("lists every reviewed page once, by its canonical URL, in the served sitemap", async () => {
    const served = (await sitemap()).map(({ url }) => url).filter((url) => url.includes("/finances"));
    expect(served).toHaveLength(169);
    expect(served).toEqual([...FINANCE_PILOT_SLUGS].map(urlOf));
  });

  it.each([
    ["switched off", { FINANCE_PILOT_OFF: "1" }],
    ["on a Vercel preview", { VERCEL: "1", VERCEL_ENV: "preview" }],
    ["in a local preview", { NODE_ENV: "development", FINANCE_PREVIEW: "1" }],
  ])("is empty %s", (_, env) => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    expect(financeSitemap()).toEqual([]);
  });

  it("drops only the school whose file is missing, modified or without a reported figure", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const parse = vi.spyOn(JSON, "parse");
    const [first, ...rest] = [...FINANCE_PILOT_SLUGS].map(urlOf);
    try {
      vi.mocked(readFileSync).mockImplementationOnce(() => { throw new Error("missing"); });
      expect(urls()).toEqual(rest);
      vi.mocked(readFileSync).mockReturnValueOnce(Buffer.from("{}"));
      expect(urls()).toEqual(rest);
      expect(log).toHaveBeenCalledTimes(2);
      parse.mockReturnValueOnce({ years: [] });
      expect(urls()).toEqual(rest);
      parse.mockReturnValueOnce({ years: [{ fy: 2024, position: false, items: { F2D16: { value: 1, reason: "Held" }, F2A06: { value: 1 } } }] });
      expect(urls()).toEqual(rest);
      expect(urls()).toEqual([first, ...rest]);
    } finally {
      log.mockRestore();
      parse.mockRestore();
    }
  });
});

describe("finance pilot snapshot", () => {
  it("rejects a missing or modified file without falling back to the local preview", () => {
    vi.stubEnv("FINANCE_PREVIEW", "1");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      vi.mocked(readFileSync).mockImplementationOnce(() => { throw new Error("missing"); });
      expect(financePilot("georgetown")).toBeNull();
      vi.mocked(readFileSync).mockReturnValueOnce(Buffer.concat([file("georgetown"), Buffer.from(" ")]));
      expect(financePilot("georgetown")).toBeNull();
      // Another school's reviewed file is still the wrong file.
      vi.mocked(readFileSync).mockReturnValueOnce(file("bates"));
      expect(financePilot("georgetown")).toBeNull();
      expect(log).toHaveBeenCalledTimes(3);
      // One bad file holds back that school alone.
      expect(financePilot("bates")?.name).toBe("Bates College");
    } finally {
      log.mockRestore();
    }
  });

  it("reads one school's file and nothing for a school outside the list", () => {
    vi.mocked(readFileSync).mockClear();
    financePilot("cornell");
    expect(readFileSync).not.toHaveBeenCalled();
    financePilot("bates");
    expect(vi.mocked(readFileSync).mock.calls.map(([path]) => String(path))).toEqual([
      expect.stringMatching(/\/src\/data\/finance\/bates\.json$/),
    ]);
  });

  it("holds the reviewed files, byte for byte, and no others", () => {
    expect(FINANCE_PILOT_SLUGS.size).toBe(169);
    expect(readdirSync(folder).sort()).toEqual([...FINANCE_PILOT_SLUGS].map((slug) => `${slug}.json`).sort());
    for (const [slug, digest] of Object.entries(FINANCE_PILOT_SHA256))
      expect(createHash("sha256").update(file(slug)).digest("hex"), slug).toBe(digest);
  });

  it("covers every pinned year from 2019 except the years filed for a wider system, and explains every missing figure", () => {
    expect(finance.length).toBeGreaterThanOrEqual(6);
    expect(finance.map(({ fy }) => fy)).toEqual(finance.map((_, i) => 2019 + i));
    const from: Record<string, number> = { "linfield-university": 2022, "palm-beach-atlantic-university": 2020 };
    const unitids = new Set<string>();
    let through2024 = 0;
    for (const slug of FINANCE_PILOT_SLUGS) {
      const filing: Finance = JSON.parse(file(slug).toString("utf8"));
      unitids.add(filing.unitid);
      through2024 += filing.years.filter(({ fy }) => fy <= 2024).length;
      expect(filing.years.map(({ fy, source }) => ({ fy, sha256: source.sha256 })), slug).toEqual(
        finance.filter(({ fy }) => fy >= (from[slug] ?? 2019)),
      );
      for (const year of filing.years)
        for (const [code, item] of Object.entries(year.items))
          if (item.value === null) expect(item.reason, `${slug} ${year.fy} ${code}`).toBeTruthy();
      expect(financePilot(slug), slug).toEqual(filing);
    }
    expect(unitids.size).toBe(169);
    expect(through2024).toBe(1010);
  });

  it("lists only current school pages", () => {
    for (const slug of FINANCE_PILOT_SLUGS) expect(almanacSchools.has(slug), slug).toBe(true);
  });
});
