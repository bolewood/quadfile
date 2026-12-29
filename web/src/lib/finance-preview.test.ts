import { afterEach, describe, expect, it, vi } from "vitest";

const read = vi.hoisted(() => vi.fn());
vi.mock("node:fs", () => ({ readFileSync: read }));
vi.mock("server-only", () => ({}));
import { financePreview } from "./finance-preview";
import { FINANCE_PILOT_SHA256 } from "./finance-pilot-digests";

afterEach(() => vi.unstubAllEnvs());

describe("finance preview gate", () => {
  it.each([
    ["production", "1", undefined],
    ["development", "1", "1"],
    ["development", undefined, undefined],
    ["development", "0", undefined],
  ])("does not even require local files in %s, switch %s, Vercel %s", (mode, optIn, hosted) => {
    vi.stubEnv("NODE_ENV", mode).stubEnv("FINANCE_PREVIEW", optIn).stubEnv("VERCEL", hosted);
    expect(financePreview("georgetown")).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("rejects missing and unreviewed files without taking down the school hub", () => {
    vi.stubEnv("NODE_ENV", "development").stubEnv("FINANCE_PREVIEW", "1").stubEnv("VERCEL", undefined);
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      read.mockImplementationOnce(() => { throw new Error("missing"); });
      expect(financePreview("georgetown")).toBeNull();
      read.mockReturnValueOnce(Buffer.from('{"georgetown":{}}'));
      expect(financePreview("georgetown")).toBeNull();
      expect(warn).toHaveBeenCalledTimes(2);
      // Outside the reviewed schools there is no file to look for.
      expect(financePreview("cornell")).toBeNull();
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
      read.mockReset();
    }
  });

  it("shows the reviewed file when opted in locally", async () => {
    vi.stubEnv("NODE_ENV", "development").stubEnv("FINANCE_PREVIEW", "1").stubEnv("VERCEL", undefined);
    const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
    read.mockImplementation(fs.readFileSync);
    try {
      expect(Object.keys(FINANCE_PILOT_SHA256)).toContain("mit");
      expect(financePreview("mit")?.unitid).toBe("166683");
    } finally {
      read.mockReset();
    }
  });
});
