import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AcceptanceRateChart } from "./AcceptanceRateChart";
import { AcceptanceRateTable, type AcceptanceTableRow } from "./AcceptanceRateTable";
import type { AcceptanceYear } from "@/lib/acceptance-history";

function year(
  start: number,
  rate: number,
  ed?: { applied: number; admitted: number; rate: number },
): AcceptanceYear {
  const applied = 1000;
  const admitted = Math.round(rate * applied);
  return {
    year: `${start}-${String((start + 1) % 100).padStart(2, "0")}`,
    yearStart: start,
    documentId: `doc-${start}`,
    sourceStoragePath: `x/${start}/x.pdf`,
    sourceFormat: "pdf_flat",
    source: "2024-25",
    applied,
    admitted,
    enrolled: 40,
    rate,
    yieldRate: 40 / admitted,
    ed: ed ?? null,
    edNote: null,
  };
}

const count = (html: string, pattern: RegExp) => (html.match(pattern) ?? []).length;

/** Boston College as on the live page: no usable 2020, early decision only for 2022 and 2024. */
function bostonCollege(): AcceptanceTableRow[] {
  return [
    { kind: "year", row: year(2024, 0.162, { applied: 4288, admitted: 1434, rate: 0.334 }) },
    { kind: "year", row: year(2023, 0.157) },
    { kind: "year", row: year(2022, 0.167, { applied: 3900, admitted: 1096, rate: 0.281 }) },
    { kind: "year", row: year(2021, 0.19) },
    { kind: "gap", year: "2020-21", yearStart: 2020, hasReport: true },
    { kind: "year", row: year(2019, 0.272) },
    { kind: "year", row: year(2018, 0.279) },
  ];
}

describe("AcceptanceRateChart", () => {
  it("draws Boston College's sparse early decision as two unconnected diamonds and breaks overall at the 2020 gap", () => {
    const html = renderToStaticMarkup(<AcceptanceRateChart schoolName="Boston College" rows={bostonCollege()} />);
    // No early decision line at all: 2022 and 2024 are not adjacent years.
    expect(count(html, /<path[^>]*data-series="ed"/g)).toBe(0);
    expect(count(html, /class="rt-mark rt-mark--diamond rt-mark--accent[^"]*"/g)).toBe(2);
    // Overall: 2018–2019, then 2021–2024. Two paths, the first with two points.
    const overall = [...html.matchAll(/<path[^>]*d="([^"]+)"[^>]*data-series="overall"/g)].map((m) => m[1]);
    expect(overall).toHaveLength(2);
    expect(overall[0].split("L")).toHaveLength(2);
    expect(overall[1].split("L")).toHaveLength(4);
    expect(count(html, /class="rt-gap"/g)).toBe(1);
    // No floating hyphens or em dashes anywhere in the figure.
    expect(html).not.toMatch(/[—–]/);
    expect(html).toContain("all first-year applicants, early and regular combined");
    expect(html).toContain("(reported for 2 of 6 years)");
    expect(html).toContain("No usable figures");
    expect(html).toContain("The overall rate already counts early decision admits.");
    // The readout is in the server HTML for the latest year.
    expect(html).toContain("Fall 2024");
    expect(html).toContain("Overall 16.2% (162 of 1,000 admitted)");
    expect(html).toContain("Early decision 33.4% (1,434 of 4,288)");
    // The accessible sentence names both series and the gap.
    expect(html).toContain("fall 2024, 16.2%, early decision 33.4%");
    expect(html).toContain("fall 2020, not available");
  });

  it("puts the higher value's label above its marker and the lower one below in paired years", () => {
    const html = renderToStaticMarkup(<AcceptanceRateChart schoolName="Boston College" rows={bostonCollege()} />);
    expect(html).toMatch(/data-series="overall" data-year="2024" class="rt-val[^"]*rt-val--below/);
    expect(html).toMatch(/data-series="ed" data-year="2024" class="rt-val[^"]*rt-val--above/);
  });

  it("keeps a single series when no year has C21 counts: no legend, no early decision, no footnote", () => {
    const rows: AcceptanceTableRow[] = [2021, 2022, 2023, 2024].map((start) => ({
      kind: "year",
      row: year(start, 0.1),
    }));
    const html = renderToStaticMarkup(<AcceptanceRateChart schoolName="Duke University" rows={rows} />);
    expect(html).toContain("Share of applicants who were admitted, by fall entering class.");
    expect(html).not.toContain("rt-chart__legend");
    expect(html).not.toContain("rt-mark--diamond");
    expect(html).not.toMatch(/early decision/i);
    expect(count(html, /class="rt-mark rt-mark--circle/g)).toBe(4);
    expect(count(html, /<path[^>]*data-series="overall"/g)).toBe(1);
  });

  it("draws the early-decision page as one ink diamond series with its own dek", () => {
    const rows: AcceptanceTableRow[] = [2022, 2023, 2024, 2025].map((start) => ({
      kind: "year",
      row: year(start, 0.15),
    }));
    const html = renderToStaticMarkup(
      <AcceptanceRateChart schoolName="Bowdoin College" rows={rows} series="early-decision" />,
    );
    expect(html).toContain("Share of early decision applicants who were admitted, by fall entering class.");
    expect(count(html, /class="rt-mark rt-mark--diamond rt-mark--ink/g)).toBe(4);
    expect(html).not.toContain("rt-mark--circle");
    expect(html).not.toContain("Overall");
    expect(html).not.toContain("first-year applicants");
    expect(html).not.toContain("already counts early decision");
    expect(html).toContain("Early decision 15.0% (150 of 1,000 admitted)");
  });

  it("thins labels on a 15-year history with priority classes, keeping the latest year", () => {
    const rows: AcceptanceTableRow[] = Array.from({ length: 15 }, (_, i) => ({
      kind: "year" as const,
      row: year(2024 - i, 0.1 + ((i * 7) % 5) / 100, i % 2 === 0 ? { applied: 300, admitted: 90, rate: 0.3 + i / 100 } : undefined),
    }));
    const html = renderToStaticMarkup(<AcceptanceRateChart schoolName="Example College" rows={rows} />);
    expect(html).toContain("rt-plot--dense");
    expect(html).toContain("rt-val--p3");
    expect(html).toMatch(/data-series="overall" data-year="2024" class="rt-val rt-val--p1/);
    expect(html).toContain("rt-xtick--thin");
  });
});

describe("AcceptanceRateTable", () => {
  it("puts the ED rate on a second line in the Rate cell, not a new column", () => {
    const rows: AcceptanceTableRow[] = [
      { kind: "year", row: year(2025, 0.08, { applied: 200, admitted: 80, rate: 0.4 }) },
      { kind: "year", row: year(2024, 0.09) },
    ];
    const html = renderToStaticMarkup(
      <AcceptanceRateTable schoolId="duke" schoolName="Duke University" rows={rows} />,
    );
    expect(html).toContain("40.0% ED");
    expect(html).toContain('class="acc-table__ed">—');
    expect(html).not.toContain("<th>Early decision</th>");
    expect(html).toContain("C21 counts");
  });

  it("still shows the ED rate when the series is too short for a chart", () => {
    const rows: AcceptanceTableRow[] = [
      { kind: "year", row: year(2025, 0.08, { applied: 200, admitted: 80, rate: 0.4 }) },
      { kind: "year", row: year(2024, 0.09) },
      { kind: "year", row: year(2023, 0.1) },
    ];
    expect(renderToStaticMarkup(<AcceptanceRateChart schoolName="Duke University" rows={rows} />)).toBe("");
    const html = renderToStaticMarkup(
      <AcceptanceRateTable schoolId="duke" schoolName="Duke University" rows={rows} />,
    );
    expect(html).toContain("40.0% ED");
  });
});
