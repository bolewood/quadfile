import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEFAULT_MATCH_FILTERS, rankMatchSchoolsByBand, type MatchBuilderSchool } from "@/lib/list-builder";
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

const html = (sat: number) =>
  renderToStaticMarkup(<SchoolListItem school={rankMatchSchoolsByBand({ sat }, [school])[0]} />);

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

describe("Match historical admit rate", () => {
  it.each([
    [0, "under_25", "0%"],
    [0.068, "under_25", "6.8%"],
    [0.246, "under_25", "24.6%"],
    [0.24999, "under_25", "Under 25%"],
    [0.25, "25_50", "25%"],
    [0.25001, "25_50", "25%"],
    [0.497, "25_50", "49.7%"],
    [0.49999, "25_50", "Under 50%"],
    [0.5, "50_plus", "50%"],
    [0.50001, "50_plus", "50%"],
    [1, "50_plus", "100%"],
    [null, null, "Not reported"],
  ] as const)("keeps %s consistent with the raw-rate filter", (acceptanceRate, band, display) => {
    const input = [{ ...school, acceptanceRate }];
    const profile = { sat: 1350 };
    const filters = ["under_25", "25_50", "50_plus"] as const;
    const matches = filters.filter((admitRate) =>
      rankMatchSchoolsByBand(profile, input, { ...DEFAULT_MATCH_FILTERS, admitRate }).length > 0,
    );
    expect(matches).toEqual(band ? [band] : []);
    const [row] = rankMatchSchoolsByBand(profile, input);
    const out = renderToStaticMarkup(<SchoolListItem school={row} />);
    expect(out).toContain(`class="match-signal-col__value nums">${display}</div>`);
  });
});

describe("SchoolListItem separated signals & styles", () => {
  it("uses dedicated label classes for separated columns rather than shrinking nested value spans", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../app/tokens.css", import.meta.url), "utf8");
    expect(css).not.toMatch(/\.match-signal-col__value span\s*\{/);
    expect(css).toMatch(/\.match-signal-col__label\s*\{/);
    expect(css).toMatch(/\.match-signal-col__value\s*\{/);
  });

  it("separates published score ranges from historical admit rate without fit/outlook verdicts", async () => {
    const out = html(1350);
    expect(out).toContain("Published score range · CDS C9");
    expect(out).toContain("Historical whole-college admit rate · CDS C1");
    expect(out).toContain("SAT 25–75");
    expect(out).toContain("1200–1400");
    expect(out).toContain("ACT 25–75");
    expect(out).toContain("26–32");
    expect(out).toContain("Avg HS GPA");
    expect(out).toContain("40%");

    expect(out).not.toMatch(/Strong academic fit|Likely|Possible|High reach/);

    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("./SchoolListItem.tsx", import.meta.url), "utf8");
    expect(src).toContain('trackEvent("match_school_opened"');
    expect(src).not.toMatch(/academic_fit|admissions_outlook/);

    const zeroGpa = renderToStaticMarkup(
      <SchoolListItem
        school={rankMatchSchoolsByBand({ sat: 1350 }, [{ ...school, avgHsGpa: 0, state: null, control: "unknown" }])[0]}
      />,
    );
    expect(zeroGpa).not.toContain("0.00");
    expect(zeroGpa).not.toContain("state n/a");
    expect(zeroGpa).not.toContain(">unknown<");

    const bothLow = renderToStaticMarkup(
      <SchoolListItem
        school={
          rankMatchSchoolsByBand({ sat: 1350, act: 30 }, [
            { ...school, satSubmitRate: 0.35, actSubmitRate: 0.19 },
          ])[0]
        }
        hasBothTests
      />,
    );
    expect(bothLow.match(/match-signal-caution/g)).toHaveLength(1);
    expect(bothLow).toContain(
      "Only 35% of enrolled first-years submitted SAT scores and 19% submitted ACT scores — published score ranges reflect submitters only.",
    );
  });
});
