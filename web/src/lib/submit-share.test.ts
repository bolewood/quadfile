// #736: the shared submit-share cases (the Python copy runs them too) and each TypeScript consumer.
import { describe, expect, it } from "vitest";
import cases from "../../../tools/browser_backend/fixtures/submit_share_cases.json";
import { buildYearPageRibbonBands } from "@/components/SchoolFactRibbon";
import { doc, extract2526, schoolInput, vals } from "./__fixtures__/trend-fixtures";
import { readSubmitPercent } from "./submit-share";
import { buildSchoolTrendRows } from "./trend-gates";

describe("readSubmitPercent: the cases the Python copy runs too", () => {
  for (const c of cases.cases) {
    it(c.name, () => {
      const percent = readSubmitPercent(c.raw, c.count, c.enrolled);
      // Unreadable text is NaN here (the trend gate reports it); Python says None.
      if (c.percent == null) expect(percent == null || Number.isNaN(percent)).toBe(true);
      else expect(percent).toBeCloseTo(c.percent, 9);
    });
  }

  it("an unsettled bare 1 is null, not NaN", () => {
    expect(readSubmitPercent("1", null, 3686)).toBeNull();
  });
});

// Ball State 2024-25: "1" and 37 ACT submitters in a class of 3,686.
describe("the consumers", () => {
  const SCHOOL = "example-college";
  const trend = (extra: Record<string, string>) => {
    const d = doc(SCHOOL, "2025-26");
    const { rows } = buildSchoolTrendRows(schoolInput(SCHOOL, {
      documents: [d],
      extracts: new Map([[d.document_id as string, extract2526([20_000, 4_000, 3686], extra)]]),
    }));
    return rows.find((r) => r.metric_key === "act_submit_rate" && r.source === "cds");
  };

  const ribbon = (extra: Record<string, string>) =>
    buildYearPageRibbonBands({
      values: vals({ "C.914": "20", "C.915": "23", "C.916": "24", ...extra }),
      schemaVersion: "2025-26",
      c1: { applied: 20_000, admitted: 4_000, enrolled: 3686 },
    })
      .flatMap((band) => band.cells)
      .map((cell) => cell.subCaption ?? "")
      .filter((caption) => caption.includes("SUB"));

  it("trends read the share by the class size, for a tier 4 extract", () => {
    expect(trend({ "C.902": "1", "C.904": "37" })?.value_numeric).toBeCloseTo(0.01);
    expect(trend({ "C.902": "1" })).toBeUndefined();
  });

  it("the year page reads it the same way", () => {
    expect(ribbon({ "C.902": "1", "C.904": "37" }).join("|")).toContain("1% SUB");
    expect(ribbon({ "C.902": "1", "C.904": "37" }).join("|")).not.toContain("100%");
    expect(ribbon({ "C.902": "1" }).join("|")).toContain("SUB % N/A");
    expect(ribbon({ "C.902": "1" }).join("|")).not.toContain("100%");
  });
});
