import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { financePreview } from "./finance-preview";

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
  });
});
