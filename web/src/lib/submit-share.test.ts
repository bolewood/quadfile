// #736: the shared submit-share cases (the Python copy runs them too) and each TypeScript consumer.
import { describe, expect, it } from "vitest";
import cases from "../../../tools/browser_backend/fixtures/submit_share_cases.json";
import { buildYearPageRibbonBands } from "@/components/SchoolFactRibbon";
import { doc, extract2526, schoolInput, vals } from "./__fixtures__/trend-fixtures";
import { readSubmitPercent, submitCountOverClass } from "./submit-share";
import { buildSchoolTrendRows } from "./trend-gates";

describe("readSubmitPercent: the cases the Python copy runs too", () => {
  for (const c of cases.cases) {
    it(c.name, () => {
      const percent = readSubmitPercent(c.raw, c.count, c.enrolled, c.producer);
      // Unreadable text is NaN here (the trend gate reports it); Python says None.
      if (c.percent == null) expect(percent == null || Number.isNaN(percent)).toBe(true);
      else expect(percent).toBeCloseTo(c.percent, 9);
    });
  }

  it("an unreadable share stays NaN beside a count over the class", () => {
    expect(readSubmitPercent("about half", "680", 396, "tier4_docling")).toBeNaN();
    expect(readSubmitPercent("155", "680", 396, "tier4_docling")).toBeNaN();
    expect(submitCountOverClass("about half", "680", 396)).toBe(false);
    expect(submitCountOverClass("155", "680", 396)).toBe(false);
  });

  it("an unsettled bare 1 is null, not NaN", () => {
    expect(readSubmitPercent("1", null, 3686, "tier2_acroform")).toBeNull();
  });
});

// Ball State 2024-25: "1" and 37 ACT submitters in a class of 3,686.
// Lincoln (PA) 2024-25: "1" and 5 SAT submitters in a class of 424.
describe("the consumers", () => {
  const SCHOOL = "example-college";
  const trend = (
    extra: Record<string, string>, test: "sat" | "act" = "act", enrolled = 3686, producer = "tier2_acroform",
  ) => {
    const d = doc(SCHOOL, "2025-26");
    const { rows } = buildSchoolTrendRows(schoolInput(SCHOOL, {
      documents: [d],
      extracts: new Map([[d.document_id as string, { ...extract2526([20_000, 4_000, enrolled], extra), producer }]]),
    }));
    return rows.find((r) => r.metric_key === `${test}_submit_rate` && r.source === "cds");
  };

  const ribbon = (extra: Record<string, string>, enrolled = 3686, producer = "tier2_acroform") =>
    buildYearPageRibbonBands({
      producer,
      values: vals({ "C.905": "850", "C.906": "910", "C.907": "960", "C.914": "20", "C.915": "23", "C.916": "24", ...extra }),
      schemaVersion: "2025-26",
      c1: { applied: 20_000, admitted: 4_000, enrolled },
    })
      .flatMap((band) => band.cells)
      .map((cell) => cell.subCaption ?? "")
      .filter((caption) => caption.includes("SUB"));

  it("trends read the share by the class size, for an AcroForm extract", () => {
    expect(trend({ "C.902": "1", "C.904": "37" })?.value_numeric).toBeCloseTo(0.01);
    expect(trend({ "C.902": "1" })).toBeUndefined();
  });

  it("an unsettled bare 1 is 1% from a tier 4 extract, in trends and on the year page", () => {
    expect(trend({ "C.902": "1" }, "act", 3686, "tier4_docling")?.value_numeric).toBeCloseTo(0.01);
    expect(trend({ "C.901": "1" }, "sat", 424, "tier4_docling")?.value_numeric).toBeCloseTo(0.01);
    expect(ribbon({ "C.902": "1" }, 3686, "tier4_docling").join("|")).toContain("1% SUB");
    expect(ribbon({ "C.901": "1" }, 424, "tier4_docling").join("|")).toContain("1% SUB");
  });

  it("trends read the SAT share by the same rule", () => {
    expect(trend({ "C.901": "1", "C.903": "5" }, "sat", 424)?.value_numeric).toBeCloseTo(0.01);
    expect(trend({ "C.901": "1" }, "sat", 424)).toBeUndefined();
  });

  it("the year page reads the SAT share by the same rule", () => {
    expect(ribbon({ "C.901": "1", "C.903": "5" }, 424).join("|")).toContain("1% SUB");
    expect(ribbon({ "C.901": "1", "C.903": "5" }, 424).join("|")).not.toContain("100%");
    expect(ribbon({ "C.901": "1" }, 424).join("|")).not.toContain("1% SUB");
    expect(ribbon({ "C.901": "1" }, 424).join("|")).not.toContain("100%");
  });

  it("the year page reads it the same way", () => {
    expect(ribbon({ "C.902": "1", "C.904": "37" }).join("|")).toContain("1% SUB");
    expect(ribbon({ "C.902": "1", "C.904": "37" }).join("|")).not.toContain("100%");
    expect(ribbon({ "C.902": "1" }).join("|")).toContain("SUB % N/A");
    expect(ribbon({ "C.902": "1" }).join("|")).not.toContain("100%");
  });

  it("a trend row over the class is suppressed under its own reason", () => {
    const row = trend({ "C.901": "100.00", "C.903": "680" }, "sat", 396, "tier4_docling");
    expect([row?.gate_status, row?.gate_reason, row?.value_numeric]).toEqual(["suppressed", "submit_count_over_class", null]);
  });
});
