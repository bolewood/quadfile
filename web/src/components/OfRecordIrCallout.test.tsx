import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OfRecordIrCallout } from "./OfRecordIrCallout";

const URL_ESCAPED =
  "https://ofrecordhq.com/?utm_source=quadfile&amp;utm_medium=school_page&amp;utm_campaign=ir_callout";
const BANNED = [
  "official record",
  "signed record",
  "proof receipt",
  "tamper-evident",
  "audit trail",
  "OfRecord Certified",
  "OfRecord Verified",
  "100% accessible",
  "100% ADA compliant",
  "Typst",
];

describe("OfRecordIrCallout", () => {
  for (const hasCds of [true, false]) {
    describe(`hasCds=${hasCds}`, () => {
      const html = renderToStaticMarkup(
        <OfRecordIrCallout schoolId="example-college" schoolName="Example College" hasCds={hasCds} />,
      );

      it("names the institution and links with the exact URL", () => {
        expect(html).toContain("With Example College’s institutional research office?");
        expect(html).toContain(`href="${URL_ESCAPED}"`);
        expect(html).toContain('rel="noopener noreferrer"');
        expect(html).toContain(">OfRecord</a>");
      });

      it("discloses the editorial boundary", () => {
        expect(html).toContain("a free workbook checker and paid institutional publishing service");
        expect(html).toContain("Bolewood Group");
        expect(html).toContain("kept separate from Quadfile’s public archive");
      });

      it("has no em dashes or banned phrases", () => {
        expect(html).not.toContain("—");
        const lower = html.toLowerCase();
        for (const phrase of BANNED) expect(lower).not.toContain(phrase.toLowerCase());
      });
    });
  }

  it("varies copy by CDS availability", () => {
    const a = renderToStaticMarkup(<OfRecordIrCallout schoolId="x" schoolName="X" hasCds />);
    const b = renderToStaticMarkup(<OfRecordIrCallout schoolId="x" schoolName="X" hasCds={false} />);
    expect(a).toContain("tagged PDF/UA-1");
    expect(b).toContain("Preparing a Common Data Set Excel workbook?");
  });
});
