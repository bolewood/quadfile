import { describe, expect, it } from "vitest";
import { c1HeadlineTotals, c1TemplateForArtifact, readC1Totals } from "./c1-headline-totals";
import type { FieldValue } from "./types";

function field(value: string): FieldValue {
  return { value, value_type: "Number" };
}

describe("c1HeadlineTotals", () => {
  it("keeps a coherent 2025-26 total", () => {
    const totals = c1HeadlineTotals(
      {
        "C.101": field("1200"),
        "C.102": field("1300"),
        "C.116": field("2500"),
        "C.104": field("100"),
        "C.105": field("200"),
        "C.117": field("300"),
      },
      "2025-26",
    );
    expect(totals.applied).toBe(2500);
    expect(totals.admitted).toBe(300);
  });

  it("does not treat in-state as the college total when it is smaller than males", () => {
    const totals = c1HeadlineTotals(
      {
        "C.101": field("2496"),
        "C.104": field("1424"),
        "C.107": field("264"),
        "C.116": field("911"),
        "C.117": field("657"),
        "C.118": field("185"),
        "C.119": field("741"),
        "C.120": field("519"),
        "C.121": field("56"),
        "C.122": field("844"),
        "C.123": field("248"),
        "C.124": field("23"),
        "C.125": field("2496"),
        "C.126": field("1424"),
        "C.127": field("264"),
      },
      "2025-26",
    );
    expect(totals.applied).toBe(2496);
    expect(totals.admitted).toBe(1424);
    expect(totals.enrolled).toBe(264);
  });

  it("detects a Total-last zip when the published total is still larger than each gender", () => {
    const totals = c1HeadlineTotals(
      {
        "C.101": field("5000"),
        "C.102": field("4958"),
        "C.116": field("8120"),
        "C.119": field("1688"),
        "C.122": field("150"),
        "C.125": field("9958"),
      },
      "2025-26",
    );
    expect(totals.applied).toBe(9958);
  });

  it("does not replace a women's-college total that matches each gender column", () => {
    const totals = c1HeadlineTotals(
      {
        "C.101": field("2070"),
        "C.102": field("2070"),
        "C.116": field("2070"),
      },
      "2025-26",
    );
    expect(totals.applied).toBe(2070);
  });

  it("uses gender components when the published total is zero", () => {
    const totals = c1HeadlineTotals(
      {
        "C.101": field("100"),
        "C.102": field("120"),
        "C.116": field("0"),
      },
      "2025-26",
    );
    expect(totals.applied).toBe(220);
  });

  it("reads 2026-27 with the 2025-26 numbering", () => {
    const values = {
      "C.101": field("1200"),
      "C.102": field("1300"),
      "C.116": field("2500"),
      "C.104": field("100"),
      "C.105": field("200"),
      "C.117": field("300"),
      "C.107": field("40"),
      "C.108": field("60"),
      "C.118": field("100"),
    };
    expect(c1HeadlineTotals(values, "2026-27")).toEqual(c1HeadlineTotals(values, "2025-26"));
    expect(c1HeadlineTotals(values, "2026-27")).toEqual({ applied: 2500, admitted: 300, enrolled: 100 });
  });
});

describe("a sum of one sex", () => {
  it("does not stand in for a total that was not read", () => {
    // UPenn / Marshall 2024-25: men's rows only, no total.
    const totals = c1HeadlineTotals(
      {
        "C.101": field("2826"),
        "C.102": field("3991"),
        "C.105": field("2699"),
        "C.109": field("1100"),
        "C.110": field("8"),
      },
      "2024-25",
    );
    expect(totals).toEqual({ applied: 6817, admitted: null, enrolled: null });

    expect(c1HeadlineTotals({ "C.101": field("932"), "C.105": field("237") }, "2025-26")).toEqual({
      applied: null,
      admitted: null,
      enrolled: null,
    });
  });

  it("is kept for a single-sex college whose other row is 0 or whose total was read", () => {
    expect(c1HeadlineTotals({ "C.101": field("0"), "C.102": field("4100") }, "2025-26").applied).toBe(4100);
    expect(c1HeadlineTotals({ "C.102": field("4100"), "C.116": field("4100") }, "2025-26").applied).toBe(4100);
    // A total that was read but is smaller than the row it should contain is still replaced by the row.
    expect(c1HeadlineTotals({ "C.101": field("2496"), "C.116": field("911") }, "2025-26").applied).toBe(2496);
    expect(c1HeadlineTotals({ "C.101": field("2496"), "C.117": field("2496") }, "2024-25").applied).toBe(2496);
  });
});

describe("the 2026-27 Total row by sex", () => {
  it("is used before a sum of the rows by sex when the residency total is blank", () => {
    // Only the men rows were read: their sum is not a total, the printed row is.
    const values = {
      "C.101": field("22819"),
      "C.104": field("1189"),
      "C.107": field("799"),
      "C.1T01": field("50264"),
      "C.1T02": field("2387"),
      "C.1T03": field("1633"),
    };
    expect(c1HeadlineTotals(values, "2026-27")).toEqual({ applied: 50264, admitted: 2387, enrolled: 1633 });
  });

  it("is used when the residency total is 0", () => {
    const values = {
      "C.116": field("0"),
      "C.101": field("100"),
      "C.102": field("120"),
      "C.1T01": field("225"),
    };
    expect(c1HeadlineTotals(values, "2026-27").applied).toBe(225);
  });

  it("is ignored when it is 0 or smaller than a row it totals", () => {
    expect(
      c1HeadlineTotals({ "C.101": field("100"), "C.102": field("120"), "C.1T01": field("0") }, "2026-27").applied,
    ).toBe(220);
    expect(
      c1HeadlineTotals({ "C.101": field("100"), "C.102": field("120"), "C.1T01": field("90") }, "2026-27").applied,
    ).toBe(220);
    expect(c1HeadlineTotals({ "C.1T01": field("0") }, "2026-27").applied).toBeNull();
  });

  it("does not replace a residency total that is present", () => {
    const values = { "C.116": field("2500"), "C.101": field("1200"), "C.102": field("1300"), "C.1T01": field("2400") };
    expect(c1HeadlineTotals(values, "2026-27").applied).toBe(2500);
  });

  it("counts as the school's own total, so the headline is shown without the third-category check", () => {
    // A fillable PDF on the 2025-26 form filed for 2026-27: no markdown, no unknown-sex row,
    // and the totals sit on the by-sex ids.
    const reading = readC1Totals({
      values: {
        "C.101": field("1200"),
        "C.102": field("1300"),
        "C.1T01": field("2500"),
        "C.104": field("100"),
        "C.105": field("200"),
        "C.1T02": field("300"),
        "C.107": field("40"),
        "C.108": field("60"),
        "C.1T03": field("100"),
      },
      schemaVersion: "2026-27",
      producer: "tier2_acroform",
      yearStart: 2026,
    });
    expect(reading.totals).toEqual({ applied: 2500, admitted: 300, enrolled: 100 });
  });

  it("without it, an unconfirmed men + women sum is still withheld", () => {
    const reading = readC1Totals({
      values: { "C.101": field("1200"), "C.102": field("1300") },
      schemaVersion: "2026-27",
      producer: "tier2_acroform",
      yearStart: 2026,
    });
    expect(reading.totals?.applied).toBeNull();
  });
});

describe("c1TemplateForArtifact", () => {
  it("maps a 2026-27 extract to the 2025-26 numbering", () => {
    for (const producer of ["tier4_docling", "tier2_acroform", "tier1_xlsx", "tier2_template_overlay"]) {
      expect(c1TemplateForArtifact({ schemaVersion: "2026-27", producer, yearStart: 2026 })).toEqual({
        template: "2025-26",
      });
    }
  });

  it("still has no mapping for a template year it does not know", () => {
    const unknown = c1TemplateForArtifact({ schemaVersion: "2027-28", producer: "tier2_acroform", yearStart: 2027 });
    expect(unknown.template).toBeNull();
  });
});

describe("readC1Totals", () => {
  it("returns headline totals for a 2026-27 extract", () => {
    const reading = readC1Totals({
      values: { "C.116": field("2500"), "C.117": field("300"), "C.118": field("100") },
      schemaVersion: "2026-27",
      producer: "tier2_acroform",
      yearStart: 2026,
    });
    expect(reading.template).toBe("2025-26");
    expect(reading.totals).toEqual({ applied: 2500, admitted: 300, enrolled: 100 });
  });

  it("handles Tufts, Columbia, Oberlin, UMich, RPI, Hope, and Carleton edge cases consistently", () => {
    // Tufts 2025-26: keeps residency total (33415) over sex sum (33395).
    expect(
      c1HeadlineTotals(
        { "C.101": field("14444"), "C.102": field("18947"), "C.103": field("4"), "C.116": field("33415") },
        "2025-26",
      ).applied,
    ).toBe(33415);

    // Columbia 2025-26: truncated C.116 (59588) replaced when residency sum == clean gender sum (59611).
    expect(
      c1HeadlineTotals(
        {
          "C.101": field("27118"),
          "C.102": field("32470"),
          "C.103": field("23"),
          "C.116": field("59588"),
          "C.119": field("8882"),
          "C.122": field("35349"),
          "C.125": field("15380"),
        },
        "2025-26",
      ).applied,
    ).toBe(59611);

    // Oberlin 2025-26: genuine residency total matching residency sum stays intact.
    expect(
      c1HeadlineTotals(
        {
          "C.101": field("5400"),
          "C.102": field("6317"),
          "C.103": field("21"),
          "C.116": field("11732"),
          "C.119": field("793"),
          "C.122": field("6924"),
          "C.125": field("4015"),
        },
        "2025-26",
      ).applied,
    ).toBe(11732);

    // UMich 2024-25 duplicate C.103, RPI 2024-25 C.117=17193, Hope 2024-25 & Carleton 2024-25 2x total.
    expect(
      c1HeadlineTotals(
        { "C.101": field("48101"), "C.102": field("50209"), "C.103": field("98310"), "C.117": field("98310") },
        "2024-25",
      ).applied,
    ).toBe(98310);
    expect(
      c1HeadlineTotals(
        { "C.101": field("11175"), "C.102": field("6000"), "C.104": field("17193"), "C.117": field("17193") },
        "2024-25",
      ).applied,
    ).toBe(17193);
    expect(
      c1HeadlineTotals(
        { "C.101": field("2150"), "C.102": field("3000"), "C.104": field("5150"), "C.117": field("10300") },
        "2024-25",
      ).applied,
    ).toBe(5150);
    expect(
      c1HeadlineTotals(
        { "C.101": field("3820"), "C.102": field("3305"), "C.103": field("8"), "C.104": field("0"), "C.117": field("14258") },
        "2024-25",
      ).applied,
    ).toBe(7133);

    // Carleton 2024-25 C.118=2133 (>15% divergent from 1456 without residency parts) falls back to 1456.
    expect(
      c1HeadlineTotals(
        {
          "C.101": field("3820"), "C.102": field("3305"), "C.103": field("8"), "C.104": field("0"),
          "C.105": field("677"), "C.106": field("776"), "C.107": field("3"), "C.108": field("0"),
          "C.117": field("14258"), "C.118": field("2133"),
        },
        "2024-25",
      ),
    ).toEqual({ applied: 7133, admitted: 1456, enrolled: null });

    // Hiram 2024-25: inverted uncorroborated C.117=2417 / C.118=2536 fall back to sex sums 1733 / 1602.
    expect(
      c1HeadlineTotals(
        {
          "C.101": field("1013"), "C.102": field("684"), "C.103": field("27"), "C.104": field("9"),
          "C.105": field("934"), "C.106": field("638"), "C.107": field("21"), "C.108": field("9"),
          "C.117": field("2417"), "C.118": field("2536"), "C.119": field("211"),
          "C.120": field("1013"), "C.123": field("1013"), "C.126": field("1013"), "C.129": field("1013"),
        },
        "2024-25",
      ),
    ).toEqual({ applied: 1733, admitted: 1602, enrolled: 211 });

    // VCU 2024-25: >15% higher residency total corroborated by residency breakdowns is preserved.
    expect(
      c1HeadlineTotals(
        {
          "C.101": field("7729"), "C.102": field("13449"), "C.103": field("16"), "C.104": field("7"),
          "C.117": field("24804"),
          "C.120": field("17109"), "C.123": field("5836"), "C.126": field("797"), "C.129": field("1062"),
        },
        "2024-25",
      ).applied,
    ).toBe(24804);

    // Saint Mary's 2024-25: paired stage confirms men=0, catching 2x C.117=5146 -> 2573.
    expect(
      c1HeadlineTotals(
        { "C.101": field("0"), "C.102": field("2573"), "C.105": field("0"), "C.106": field("1966"), "C.117": field("5146"), "C.118": field("1966") },
        "2024-25",
      ),
    ).toEqual({ applied: 2573, admitted: 1966, enrolled: null });
  });
});

// #753. Same cases as the projection's test_c1_total_stands_when_a_copied_cell_inflates_its_rows.
describe("a third-category cell copied from another row", () => {
  it.each([
    ["Notre Dame 2025-26 as stored", "2025-26", "admitted", 3320,
      { "C.104": 1741, "C.105": 1579, "C.106": 1579, "C.117": 3320, "C.120": 219, "C.123": 2813, "C.126": 288, "C.129": 288 }],
    ["a full-time enrolled cell copied, 2024-25 numbering", "2024-25", "enrolled", 995,
      { "C.109": 500, "C.110": 10, "C.111": 480, "C.112": 5, "C.115": 480, "C.119": 995, "C.122": 600, "C.125": 300, "C.128": 95 }],
    ["a copied cell with no residency rows to confirm it", "2025-26", "admitted", 4899,
      { "C.104": 1741, "C.105": 1579, "C.106": 1579, "C.117": 3320 }],
    ["a small real group equal to women, in the residency rows", "2025-26", "applied", 110,
      { "C.101": 70, "C.102": 20, "C.103": 20, "C.116": 90, "C.119": 80, "C.122": 20, "C.125": 10 }],
    ["a large real group equal to women, in the residency rows", "2025-26", "applied", 4000,
      { "C.101": 2000, "C.102": 1000, "C.103": 1000, "C.116": 3000, "C.119": 2500, "C.122": 1000, "C.125": 500 }],
    ["unknown residency that is its own count", "2025-26", "applied", 4000,
      { "C.101": 2000, "C.102": 1000, "C.103": 1000, "C.116": 3000, "C.119": 2000, "C.122": 700, "C.125": 300, "C.128": 900 }],
    ["a third category that is not a copy", "2025-26", "admitted", 4820,
      { "C.104": 1741, "C.105": 1579, "C.106": 1500, "C.117": 3320, "C.120": 219, "C.123": 2813, "C.126": 288, "C.129": 288 }],
    ["two equal third categories can both be real", "2024-25", "applied", 3000,
      { "C.101": 800, "C.102": 1200, "C.103": 500, "C.104": 500, "C.117": 2500 }],
    ["Houston Christian 2025-26, total leaves out unknown sex", "2025-26", "admitted", 10174,
      { "C.104": 3746, "C.105": 6425, "C.106": 3, "C.117": 10171, "C.120": 8951, "C.123": 926, "C.126": 165, "C.129": 132 }],
    ["Brigham Young 2025-26, total below one of its rows", "2025-26", "enrolled", 6743,
      { "C.107": 2890, "C.108": 3853, "C.109": 0, "C.118": 2026, "C.121": 2536, "C.124": 4087, "C.127": 1093, "C.130": 2025 }],
    ["Ozarks 2024-25, a small repeat", "2024-25", "applied", 2230,
      { "C.101": 883, "C.102": 1345, "C.103": 2, "C.104": 2, "C.117": 2230, "C.120": 833, "C.123": 790, "C.126": 571, "C.129": 36 }],
  ] as const)("%s", (_name, schema, stage, expected, cells) => {
    const values = Object.fromEntries(Object.entries(cells).map(([id, n]) => [id, field(String(n))]));
    expect(c1HeadlineTotals(values, schema)[stage]).toBe(expected);
  });
});

describe("part-time enrolled on full-time / part-time templates", () => {
  // Barnard 2019-20: the form prints only full- and part-time rows. The cleaner
  // stores the women's total as 624 + 8 = 632; it was read as 640.
  const markdown = [
    "| C1 Total full-time, first-time, first-year (freshman) men who enrolled | 0 |",
    "| C1 Total part-time, first-time, first-year (freshman) men who enrolled | 0 |",
    "| C1 Total full-time, first-time, first-year (freshman) women who enrolled | 624 |",
    "| C1 Total part-time, first-time, first-year (freshman) women who enrolled | 8 |",
  ].join("\n");
  const base = {
    "C.101": field("6"),
    "C.102": field("9314"),
    "C.104": field("0"),
    "C.105": field("1097"),
    "C.107": field("0"),
    "C.110": field("0"),
    "C.111": field("0"),
    "C.112": field("624"),
    "C.113": field("8"),
  };

  it("does not add part-time to a total that already includes it", () => {
    const reading = readC1Totals({
      values: { ...base, "C.108": field("632") },
      schemaVersion: "2025-26",
      producer: "tier4_docling",
      yearStart: 2019,
      markdown,
    });
    expect(reading.totals?.enrolled).toBe(632);
  });

  it("still adds it where the total is only the full-time count", () => {
    const reading = readC1Totals({
      values: { ...base, "C.108": field("624") },
      schemaVersion: "2025-26",
      producer: "tier4_docling",
      yearStart: 2019,
      markdown,
    });
    expect(reading.totals?.enrolled).toBe(632);
  });
});
