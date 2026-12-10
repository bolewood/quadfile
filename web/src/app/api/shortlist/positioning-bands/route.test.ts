import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getPositioningBands: vi.fn() }));

vi.mock("@/lib/shortlist/positioning-bands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/shortlist/positioning-bands")>()),
  getPositioningBands: mocks.getPositioningBands,
}));
vi.mock("@/lib/supabase", () => ({ STORAGE_BASE_URL: "https://example.test/storage", supabase: {} }));
vi.mock("@/lib/supabase-friendly-api", () => ({ friendlyApiSupabase: {} }));

import { CompareRequestError } from "@/lib/public-data";
import { GET } from "./route";

const get = (query: string) => GET(new Request(`https://www.quadfile.org/api/shortlist/positioning-bands?${query}`));

describe("GET /api/shortlist/positioning-bands", () => {
  it("turns a CompareRequestError into a 400 with no-store, never an uncaught 500", async () => {
    mocks.getPositioningBands.mockRejectedValueOnce(new CompareRequestError("invalid_fields", "Unknown field."));
    const response = await get("schools=mit");
    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ error: "invalid_fields", message: "Unknown field." });
  });

  it("lets any other failure propagate to the error boundary", async () => {
    mocks.getPositioningBands.mockRejectedValueOnce(new Error("boom"));
    await expect(get("schools=mit")).rejects.toThrow("boom");
  });

  it("refuses before any read: a score parameter or too many schools", async () => {
    mocks.getPositioningBands.mockClear();
    expect((await get("schools=mit&cd_sat=1420")).status).toBe(400);
    const ids = Array.from({ length: 26 }, (_, i) => `s${i}`).join(",");
    const response = await get(`schools=${ids}`);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("too_many_schools");
    expect(mocks.getPositioningBands).not.toHaveBeenCalled();
  });
});
