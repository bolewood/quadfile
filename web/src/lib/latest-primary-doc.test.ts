import { describe, expect, it, vi } from "vitest";

vi.mock("./queries", () => ({}));
vi.mock("./supabase-friendly-api", () => ({ friendlyApiSupabase: {} }));
vi.mock("./supabase", () => ({ STORAGE_BASE_URL: "https://example.test/sources" }));

import { latestPrimaryDoc } from "./public-data";

const doc = (document_id: string, canonical_year: string, over: Record<string, unknown> = {}) =>
  ({ document_id, canonical_year, sub_institutional: null, data_quality_flag: null, extraction_status: "extracted", ...over }) as never;

describe("latestPrimaryDoc (which document a public fact points at)", () => {
  it("skips a newer file the site hides for the latest valid report", () => {
    const docs = [doc("blank", "2025-26", { data_quality_flag: "blank_template" }), doc("full", "2024-25")];
    expect(latestPrimaryDoc(docs)).toMatchObject({ document_id: "full" });
  });

  it("points at a newer low-coverage report: the school published it", () => {
    const docs = [doc("thin", "2025-26", { data_quality_flag: "low_coverage" }), doc("full", "2024-25")];
    expect(latestPrimaryDoc(docs)).toMatchObject({ document_id: "thin" });
  });

  it("still points somewhere when no report is valid", () => {
    expect(latestPrimaryDoc([doc("blank", "2025-26", { data_quality_flag: "blank_template" })])).toMatchObject({ document_id: "blank" });
  });

  it("prefers the whole institution's filings", () => {
    const docs = [doc("sub", "2025-26", { sub_institutional: "general" }), doc("main", "2024-25")];
    expect(latestPrimaryDoc(docs)).toMatchObject({ document_id: "main" });
  });
});
