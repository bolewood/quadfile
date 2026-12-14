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

  it.each([
    [1450, 24, "SAT", "ACT", "Below 25th"],
    [1300, 34, "ACT", "SAT", "50th"],
    [1450, 28, "SAT", "ACT", "≈42nd"],
  ] as const)("shows both positions before disclosure for SAT %i and ACT %i", (sat, act, first, other, label) => {
    const [row] = rankMatchSchoolsByBand({ sat, act }, [school]);
    const compact = renderToStaticMarkup(<SchoolListItem school={row} hasBothTests />).split("</dd>")[0];
    expect(compact).toContain(`by ${first}`);
    expect(compact).toContain(`${other} <span aria-hidden="true">${label}</span>`);
    const display = other === "SAT" ? row.bandEvaluation.satPositionDisplay : row.bandEvaluation.actPositionDisplay;
    expect(compact).toContain(`<span class="sr-only">${display!.accessibleLabel}</span>`);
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

describe("SchoolListItem compact row", () => {
  it("shows a scannable facts line and keeps full details, GPA and sources in a disclosure", () => {
    const out = renderToStaticMarkup(
      <SchoolListItem
        school={rankMatchSchoolsByBand({ sat: 1350 }, [{ ...school, avgHsGpa: 3.81, hsGpaSubmitRate: 0.92 }])[0]}
        enteredGpa={3.9}
        enteredGpaScale="unweighted_4"
      />,
    );
    const [facts, details] = out.split('<details class="match-row__details">');
    expect(facts).toContain("Your score");
    expect(facts).toContain("Avg HS GPA");
    expect(facts).toContain("3.81");
    expect(facts).toContain('data-testid="match-admit-rate">40%</strong>');
    expect(facts).toContain('href="https://example.com/base.pdf"');
    expect(details).toContain("<summary>");
    expect(details).toContain("92% of enrolled first-years reported a GPA");
    expect(details).toContain("Your GPA 3.9 (unweighted 4.0, reference only)");
    expect(details).toMatch(/2025-26(<!-- -->)? Common Data Set file/);
    expect(details).toContain('href="/schools/base"');
    expect(out).toContain('id="match-row-base"');
  });

  it("never shows or prints figures from our copy that conflict, and points to the original", () => {
    // Synthetic extraction shape: an ACT median outside its own 25th–75th range.
    const conflicting = {
      ...school,
      schoolId: "conflicting",
      satCompositeP25: null,
      satCompositeP50: null,
      satCompositeP75: null,
      satSubmitRate: null,
      actCompositeP25: 28,
      actCompositeP50: 34,
      actCompositeP75: 31,
      actSubmitRate: 0.77,
    };
    const row = rankMatchSchoolsByBand({ act: 36 }, [conflicting])[0];
    const out = renderToStaticMarkup(<SchoolListItem school={row} enteredExams={{ sat: false, act: true }} />);
    const [facts, details] = out.split('<details class="match-row__details">');
    expect(facts).toContain("Not comparable");
    expect(facts).toContain("ACT range unavailable");
    expect(facts).toContain("Range unavailable");
    expect(facts).toContain('data-testid="match-check-original"');
    expect(facts).toContain("Check original");
    expect(details).toContain("The ACT figures in our copy conflict.");
    expect(details).toContain('data-testid="match-figure-conflict"');
    expect(details).toMatch(/nums">1<\/span> (<!-- -->)?note</);
    // No figure from the conflicting set, nor its share, appears in visible text.
    const text = out.replace(/<[^>]+>/g, " ");
    for (const n of ["28", "31", "34", "77%"]) {
      expect(text).not.toMatch(new RegExp(`(^|[^0-9])${n}([^0-9]|$)`));
    }
    // The source stays one click away, in the facts and beside the note.
    expect(facts).toContain('href="https://example.com/base.pdf"');
    expect(details).toMatch(/Open the (<!-- -->)?2025-26(<!-- -->)? report/);
  });

  it("hides a submission share above 100% in our copy", () => {
    const row = rankMatchSchoolsByBand({ sat: 1400 }, [{ ...school, schoolId: "share", satSubmitRate: 1.3 }])[0];
    const out = renderToStaticMarkup(<SchoolListItem school={row} />);
    expect(out).not.toContain("130%");
    expect(out).toContain("submission share in our copy");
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
