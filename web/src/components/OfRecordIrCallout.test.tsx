import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OfRecordIrCallout } from "./OfRecordIrCallout";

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
  "WCAG",
  "PDF/UA",
];

describe("OfRecordIrCallout", () => {
  const html = renderToStaticMarkup(<OfRecordIrCallout surface="school_year" schoolId="example-college" />);

  it("links with the clean URL and nofollow attributes", () => {
    expect(html).toContain('href="https://ofrecordhq.com/?ref=quadfile"');
    expect(html).not.toContain("utm_");
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain(">OfRecord</a>");
  });

  it("is not personalized and renders the same on every surface", () => {
    expect(html).not.toContain("Example College");
    const about = renderToStaticMarkup(<OfRecordIrCallout surface="about" />);
    expect(about).toBe(html);
  });

  it("discloses the sponsor, free vs paid, and the separation", () => {
    expect(html).toContain("Bolewood Group, LLC");
    expect(html).toContain("free workbook check; paid publishing");
    expect(html).toContain("kept separate from Quadfile’s public archive");
    expect(html).toContain(
      "Whether a school uses OfRecord has no effect on how Quadfile archives or displays its data.",
    );
  });

  it("uses the quiet tertiary style", () => {
    expect(html).toContain("text-[var(--ink-3)]");
  });

  it("has no em dashes or banned phrases", () => {
    expect(html).not.toContain("—");
    const lower = html.toLowerCase();
    for (const phrase of BANNED) expect(lower).not.toContain(phrase.toLowerCase());
  });
});

describe("OfRecordIrCallout placement", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), "src/app", p), "utf8");

  it("stays off the school hub page", () => {
    expect(read("schools/[school_id]/page.tsx")).not.toContain("OfRecordIrCallout");
  });

  it("appears on the four researcher-facing pages", () => {
    for (const p of [
      "schools/[school_id]/[year]/page.tsx",
      "coverage/page.tsx",
      "about/common-data-set/page.tsx",
      "about/page.tsx",
    ]) {
      expect(read(p)).toContain("<OfRecordIrCallout");
    }
  });
});
