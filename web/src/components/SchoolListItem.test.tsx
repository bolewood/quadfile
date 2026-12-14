import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { rankMatchSchools, type MatchBuilderSchool } from "@/lib/list-builder";
import { SchoolListItem } from "./SchoolListItem";

const school: MatchBuilderSchool = {
  documentId: "doc",
  schoolId: "base",
  schoolName: "Base College",
  schoolUrl: "/schools/base",
  cdsYear: "2025-26",
  yearStart: 2025,
  archiveUrl: "https://example.com/base.pdf",
  ipedsId: "100001",
  acceptanceRate: 0.4,
  satSubmitRate: 0.6,
  actSubmitRate: 0.4,
  satCompositeP25: 1200,
  satCompositeP50: 1300,
  satCompositeP75: 1400,
  actCompositeP25: 26,
  actCompositeP50: 29,
  actCompositeP75: 32,
  avgHsGpa: null,
  hsGpaSubmitRate: null,
  dataQualityFlag: null,
  state: "IL",
  control: "private_nonprofit",
  region: "midwest",
  carnegieBasic: 21,
  carnegieBucket: "baccalaureate",
  testPolicySignal: "effective_optional",
};

const html = (sat: number) => renderToStaticMarkup(<SchoolListItem school={rankMatchSchools({ sat }, [school])[0]} />);

describe("SchoolListItem score position", () => {
  it("hides the ≈ glyph from screen readers and gives them words instead", () => {
    const out = html(1350);
    expect(out).toContain('<span aria-hidden="true">≈63rd</span>');
    expect(out).toContain('<span class="sr-only">about the 63rd percentile, estimated</span>');
    expect(out).not.toMatch(/<strong[^>]*aria-label/);
  });

  it("never renders an extrapolated number above the band", () => {
    const out = html(1550);
    expect(out).toContain("Above 75th");
    expect(out).not.toMatch(/\b9\dth\b|\b9[123](st|nd|rd)\b/);
  });
});

describe("SchoolListItem metric styles", () => {
  it("styles only the label span, not spans nested inside the value", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../app/tokens.css", import.meta.url), "utf8");
    // The score value renders <strong><span aria-hidden>≈63rd</span>…</strong>; a descendant
    // selector would shrink it to the 10px uppercase label style.
    expect(css).not.toMatch(/\.match-school-row__metrics span\s*\{/);
    expect(css).toMatch(/\.match-school-row__metrics > div > span\s*\{/);
  });

  it("surfaces SAT/ACT 25–75 bands, Avg HS GPA, and Admit rate without duplicating fit tiles or leaking fit telemetry", async () => {
    const out = html(1350);
    expect(out).toContain("SAT 25–75");
    expect(out).toContain("1200–1400");
    expect(out).toContain("ACT 25–75");
    expect(out).toContain("26–32");
    expect(out).toContain("Avg HS GPA");
    expect(out).toContain("Admit rate");
    expect(out).toContain("40%");

    const metricsSection = out.slice(out.indexOf("match-school-row__metrics"), out.indexOf("match-school-row__actions"));
    expect(metricsSection).not.toContain(">Academic<");
    expect(metricsSection).not.toContain(">Outlook<");

    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("./SchoolListItem.tsx", import.meta.url), "utf8");
    expect(src).toContain('trackEvent("match_school_opened"');
    expect(src).not.toMatch(/academic_fit|admissions_outlook/);

    const zeroGpa = renderToStaticMarkup(
      <SchoolListItem
        school={rankMatchSchools({ sat: 1350 }, [{ ...school, avgHsGpa: 0, state: null, control: "unknown" }])[0]}
      />,
    );
    expect(zeroGpa).not.toContain("0.00");
    expect(zeroGpa).not.toContain("state n/a");
    expect(zeroGpa).not.toContain(">unknown<");
  });
});
