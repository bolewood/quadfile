import { describe, expect, it, vi } from "vitest";

// No network: the glance and the jump predicate are pure.
vi.mock("@/lib/supabase", () => ({ supabase: {}, STORAGE_BASE_URL: "https://example.invalid/sources" }));
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Observation } from "@/lib/annual-links";
import type { MetricBandCell } from "@/lib/metric-band";
import type { SchoolAcademicProfile } from "@/lib/positioning";
import { Glance } from "./AlmanacDetails";
import { positioningVisible } from "./PositioningCard";

function c1(year: number, admitted: number): Observation {
  const field = (value: number) => ({ status: "Reported", value });
  return {
    school: "example",
    id: String(year),
    topic: "C1",
    period: "Fall " + year,
    reason: null,
    share: admitted / 1000,
    fields: { applied: field(1000), admitted: field(admitted) },
    source: { edition: `${year}-${String(year + 1).slice(2)}`, institution: "Example", source_url: null, source_sha256: "b".repeat(64) },
    path: "/edition/sections/2/questions/0",
    pages: [],
    editionHash: "a".repeat(64),
  };
}
const admit = (sourceLabel: string, value: string) =>
  ({ key: "admit_rate", label: "Acceptance rate", value, sourceLabel, sourceHref: "/schools/example/2025-26" }) as MetricBandCell;
const glance = (records: Observation[], cells: MetricBandCell[]) =>
  renderToStaticMarkup(createElement(Glance, { records, cells }));

describe("the glance's acceptance rate", () => {
  it("leads with a newer ordinarily shown summary than an old reviewed fall, with its own date", () => {
    // Duke shape: reviewed C1 ends fall 2020; the masthead summary is 2025-26.
    const html = glance([c1(2019, 80), c1(2020, 78)], [admit("2025-26 CDS", "5.2%")]);
    expect(html).toContain("5.2%");
    expect(html).toContain("2025-26 CDS");
    expect(html).not.toContain("Fall 2020");
    expect(html).not.toContain("7.8%");
  });
  it("keeps the reviewed fall when the summary is the same year or older", () => {
    for (const label of ["2020-21 CDS", "2019-20 IPEDS"]) {
      const html = glance([c1(2020, 78)], [admit(label, "9.9%")]);
      expect(html).toContain("Fall 2020 · §C1");
      expect(html).toContain("7.8%");
      expect(html).not.toContain("9.9%");
    }
  });
  it("keeps the reviewed fall when there is no summary or its year is unreadable", () => {
    expect(glance([c1(2020, 78)], [])).toContain("Fall 2020 · §C1");
    expect(glance([c1(2020, 78)], [admit("CDS", "9.9%")])).toContain("Fall 2020 · §C1");
  });
});

describe("a school without approved history", () => {
  it("shows only the ordinarily visible summaries, with their own dates, or nothing", () => {
    const html = glance([], [admit("2024-25 CDS", "50.9%")]);
    expect(html).toContain("50.9%");
    expect(html).toContain("2024-25 CDS");
    expect(html).not.toContain("§C1");
    expect(glance([], [])).toBe("");
  });
});

describe("the Test scores section jump", () => {
  const profile = (over: Partial<SchoolAcademicProfile>) =>
    ({ satCompositeP50: null, actCompositeP50: null, satSubmitRate: null, actSubmitRate: null, dataQualityFlag: null, ...over }) as SchoolAcademicProfile;
  it("matches when the positioning card renders", () => {
    expect(positioningVisible(profile({ satCompositeP50: 1500 }))).toBe(true);
    expect(positioningVisible(profile({}))).toBe(false);
    // A zero submit share hides that test's range, so the card is empty (UT Austin shape).
    expect(positioningVisible(profile({ satCompositeP50: 1400, satSubmitRate: 0 }))).toBe(false);
    expect(positioningVisible(profile({ satCompositeP50: 1500, dataQualityFlag: "low_coverage" }))).toBe(false);
  });
});
