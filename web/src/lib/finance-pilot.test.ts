import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync) };
});
import type { Finance } from "@/components/finance-model";
import { financePilot, PILOT_SHA256 } from "./finance-pilot";
import { FINANCE_PILOT_SLUGS, financePilotEnabled, isFinancePilotPath } from "./finance-pilot-enabled";
import { financePreview } from "./finance-preview";

const src = fileURLToPath(new URL("..", import.meta.url));
const bytes = readFileSync(`${src}data/finance-pilot.json`);
// The reviewed NCES files, one digest per line, set the fiscal years.
const pins = readFileSync(`${src}../../tools/ipeds/finance_sources.sha256`, "utf8");
const finance = [...pins.matchAll(/^([0-9a-f]{64}) {2}F\d\d(\d\d)_F2\.zip$/gm)].map(([, sha256, yy]) => ({ fy: 2000 + Number(yy), sha256 }));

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
    for (const slug of ["yale", "Bates", "%62ates", "bates/", "", "constructor", "__proto__"]) {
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

describe("finance pilot snapshot", () => {
  it("rejects a missing or modified file without falling back to the local preview", () => {
    vi.stubEnv("FINANCE_PREVIEW", "1");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      vi.mocked(readFileSync).mockImplementationOnce(() => { throw new Error("missing"); });
      expect(financePilot("georgetown")).toBeNull();
      vi.mocked(readFileSync).mockReturnValueOnce(Buffer.concat([bytes, Buffer.from(" ")]));
      expect(financePilot("georgetown")).toBeNull();
    } finally {
      log.mockRestore();
    }
  });

  it("is the reviewed file, byte for byte", () => {
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(PILOT_SHA256);
  });

  it("holds exactly the listed schools, from 2019 with no gap and from the pinned files, and explains every missing figure", () => {
    const filings: Record<string, Finance> = JSON.parse(bytes.toString("utf8"));
    expect(FINANCE_PILOT_SLUGS.size).toBe(20);
    expect(finance.length).toBeGreaterThanOrEqual(6);
    expect(finance.map(({ fy }) => fy)).toEqual(finance.map((_, i) => 2019 + i));
    expect(Object.keys(filings).sort()).toEqual([...FINANCE_PILOT_SLUGS].sort());
    for (const [slug, filing] of Object.entries(filings)) {
      expect(filing.years.map(({ fy, source }) => ({ fy, sha256: source.sha256 })), slug).toEqual(finance);
      for (const year of filing.years)
        for (const [code, item] of Object.entries(year.items))
          if (item.value === null) expect(item.reason, `${slug} ${year.fy} ${code}`).toBeTruthy();
      expect(financePilot(slug), slug).toEqual(filing);
    }
  });
});
