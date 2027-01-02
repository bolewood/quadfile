import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EarlyDecisionChart } from "./EarlyDecisionChart";
import type { AcceptanceTableRow } from "./AcceptanceRateTable";
import type { AcceptanceYear } from "@/lib/acceptance-history";
import { buildEarlyDecisionChartModel } from "@/lib/early-decision-chart";

function edRow(
  yearStart: number,
  ed: { applied: number; admitted: number },
  overall?: { applied: number; admitted: number },
): AcceptanceTableRow {
  const row: AcceptanceYear = {
    year: `${yearStart}-${String((yearStart + 1) % 100).padStart(2, "0")}`,
    yearStart,
    documentId: `doc-${yearStart}`,
    sourceStoragePath: `school/${yearStart}/cds.pdf`,
    sourceFormat: "pdf_flat",
    source: "2025-26",
    applied: overall?.applied ?? 15000,
    admitted: overall?.admitted ?? 2500,
    enrolled: 800,
    rate: (overall?.admitted ?? 2500) / (overall?.applied ?? 15000),
    yieldRate: 800 / (overall?.admitted ?? 2500),
    ed: {
      applied: ed.applied,
      admitted: ed.admitted,
      rate: ed.admitted / ed.applied,
    },
    edNote: null,
  };
  return { kind: "year", row };
}

function gapRow(yearStart: number, hasReport = true): AcceptanceTableRow {
  return {
    kind: "gap",
    year: `${yearStart}-${String((yearStart + 1) % 100).padStart(2, "0")}`,
    yearStart,
    hasReport,
  };
}

const WILLIAMS_8_YEARS: AcceptanceTableRow[] = [
  edRow(2025, { applied: 964, admitted: 256 }),
  edRow(2024, { applied: 1067, admitted: 249 }),
  edRow(2023, { applied: 943, admitted: 255 }),
  edRow(2022, { applied: 814, admitted: 254 }),
  edRow(2021, { applied: 715, admitted: 238 }),
  edRow(2020, { applied: 634, admitted: 249 }),
  edRow(2019, { applied: 689, admitted: 257 }),
  edRow(2018, { applied: 748, admitted: 258 }),
];

const EMORY_GAP_SPAN: AcceptanceTableRow[] = [
  edRow(2025, { applied: 4728, admitted: 1049 }),
  edRow(2024, { applied: 4193, admitted: 974 }),
  edRow(2023, { applied: 3924, admitted: 975 }),
  gapRow(2022, true),
  gapRow(2021, true),
  gapRow(2020, true),
  edRow(2019, { applied: 3125, admitted: 704 }),
  edRow(2018, { applied: 2680, admitted: 698 }),
];

describe("EarlyDecisionChart", () => {
  it("renders Williams 8-year C21 series with proportional counts, mounted controls, and §C21 readout", () => {
    const model = buildEarlyDecisionChartModel("Williams College", WILLIAMS_8_YEARS);
    expect(model).not.toBeNull();
    expect(model!.slots).toHaveLength(8);
    expect(model!.rateTicks.map((t) => t.long)).toEqual(["0%", "25%", "50%"]);
    expect(model!.countTicks.map((t) => t.long)).toEqual(["0", "600", "1,200"]);
    expect(model!.countTicks.map((t) => t.short)).toEqual(["0", "600", "1.2k"]);
    expect(model!.paths).toHaveLength(1);
    expect(model!.truncated).toBe(false);

    const html = renderToStaticMarkup(
      <EarlyDecisionChart schoolId="williams-college" schoolName="Williams College" rows={WILLIAMS_8_YEARS} />,
    );
    expect(html).toContain('data-testid="early-decision-chart"');
    expect(html).toContain("ED acceptance rate");
    expect(html).toContain("ED applicants (dark portion: admitted)");
    expect(html).toContain("Fall 2025");
    expect(html).toContain('href="/schools/williams-college/2025-26"');
    expect(html).toContain("2025–26 CDS");
    expect(html).toContain("256 admitted of 964 applicants (26.6%)");
    expect(html).toContain('role="group"');
    expect(html.match(/class="ed-col-btn/g)).toHaveLength(8);
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).not.toContain("Early applicants");
    expect(html).not.toContain("ochre");
    expect(html).not.toContain("—");
    expect(html).not.toMatch(/&(?:rsquo|apos|amp|ndash|mdash);/);
  });

  it("reads C21 counts (row.ed), never overall schoolwide C1 totals", () => {
    const rows = [
      edRow(2025, { applied: 964, admitted: 256 }, { applied: 15000, admitted: 1500 }),
      edRow(2024, { applied: 1067, admitted: 249 }, { applied: 16000, admitted: 1600 }),
      edRow(2023, { applied: 943, admitted: 255 }, { applied: 14500, admitted: 1450 }),
    ];
    const model = buildEarlyDecisionChartModel("Williams College", rows)!;
    expect(model.countCeiling).toBe(1200);
    expect(model.slots[2].ed!.applied).toBe(964);
    expect(model.slots[2].ed!.admitted).toBe(256);
  });

  it("breaks the line cleanly across Emory's 3-year gap and uses one quiet span label", () => {
    const model = buildEarlyDecisionChartModel("Emory University", EMORY_GAP_SPAN)!;
    expect(model.slots).toHaveLength(8);
    expect(model.paths).toHaveLength(2);
    expect(model.gapRuns).toEqual([
      {
        startIdx: 2,
        endIdx: 4,
        leftPct: 25,
        widthPct: 37.5,
        label: "No usable ED counts, 2020–22",
        shortLabel: "No C21, 2020–22",
        singleYear: false,
      },
    ]);

    const html = renderToStaticMarkup(
      <EarlyDecisionChart schoolId="emory" schoolName="Emory University" rows={EMORY_GAP_SPAN} />,
    );
    expect(html).toContain("No usable ED counts, 2020–22");
    expect(html).not.toContain("rt-gap");
    expect(html).toContain("Fall 2020: 2020–21 report on file, ED counts not usable");
  });

  it("renders short 3–4 year histories with capped bar widths, and omits chart below 3 usable years", () => {
    const twoYears = [edRow(2025, { applied: 500, admitted: 200 }), edRow(2024, { applied: 480, admitted: 190 })];
    expect(renderToStaticMarkup(<EarlyDecisionChart schoolId="ex" schoolName="Example" rows={twoYears} />)).toBe("");

    const threeYears = [...twoYears, edRow(2023, { applied: 450, admitted: 180 })];
    const html = renderToStaticMarkup(<EarlyDecisionChart schoolId="ex" schoolName="Example" rows={threeYears} />);
    expect(html).toContain("ed-plot--capped");
    expect(html.match(/class="ed-val [^"]*ed-val--desktop/g)).toHaveLength(3);
  });

  it("slices long 12-year histories to the latest 8 calendar slots and links to the full table", () => {
    const twelveYears = Array.from({ length: 12 }, (_, i) =>
      edRow(2025 - i, { applied: 1000 + i * 20, admitted: 250 }),
    );
    const model = buildEarlyDecisionChartModel("Long History U", twelveYears)!;
    expect(model.slots).toHaveLength(8);
    expect(model.firstYearStart).toBe(2018);
    expect(model.lastYearStart).toBe(2025);
    expect(model.truncated).toBe(true);

    const html = renderToStaticMarkup(
      <EarlyDecisionChart schoolId="long-u" schoolName="Long History U" rows={twelveYears} />,
    );
    expect(html).toContain("Showing Fall 2018–2025; full history in table below.");
  });

  it("keeps ultra-selective 6.2% ED admit bars strictly proportional without a pixel floor", () => {
    const rows = [
      edRow(2025, { applied: 4000, admitted: 250 }),
      edRow(2024, { applied: 3800, admitted: 240 }),
      edRow(2023, { applied: 3600, admitted: 230 }),
      edRow(2022, { applied: 3500, admitted: 225 }),
    ];
    const model = buildEarlyDecisionChartModel("Selective U", rows)!;
    expect(model.rateTicks.map((t) => t.long)).toEqual(["0%", "5%", "10%"]);
    expect(model.countCeiling).toBe(5000);
    const latest = model.slots[3].ed!;
    expect(latest.appliedPct).toBeCloseTo((4000 / 5000) * 100, 3);
    expect(latest.admittedPct).toBeCloseTo((250 / 5000) * 100, 3);
  });
});

it("qualifies the September numerator in the chart, accessible label and focused readout", () => {
  const rows = [
    edRow(2025, { applied: 1179, admitted: 460 }),
    edRow(2024, { applied: 900, admitted: 300 }),
    edRow(2023, { applied: 800, admitted: 250 }),
  ];
  const html = renderToStaticMarkup(<EarlyDecisionChart schoolId="middlebury-college" schoolName="Middlebury" rows={rows} />);
  expect(html).toMatch(/aria-label="Fall 2025: 460 admitted for September of 1,179/);
  expect(html).toMatch(/ed-readout__stats">460 admitted for September of 1,179/);
  expect(html).toMatch(/aria-label="Fall 2024: 300 admitted of 900/);
});
