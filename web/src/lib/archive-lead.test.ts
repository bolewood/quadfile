import { describe, expect, it } from "vitest";
import {
  archiveLead,
  directoryOnlyLead,
  enrollmentGradSentence,
  leadContainsBannedCopy,
  leadPlainText,
  yearArchiveLead,
} from "./archive-lead";

const vtDocs = [
  { canonical_year: "2011-12", source_format: "pdf_flat", extraction_status: "extracted" },
  { canonical_year: "2024-25", source_format: "xlsx", extraction_status: "extracted" },
  { canonical_year: "2025-26", source_format: "xlsx", extraction_status: "extracted" },
];

const hmcDocs = Array.from({ length: 16 }, (_, i) => {
  const start = 2010 + i;
  return {
    canonical_year: `${start}-${String((start + 1) % 100).padStart(2, "0")}`,
    source_format: i === 15 ? "pdf_fillable" : "pdf_flat",
    extraction_status: "extracted",
  };
});

describe("archiveLead", () => {
  it("snapshots Virginia Tech gated-official copy", () => {
    const lead = archiveLead({
      schoolId: "virginia-tech",
      schoolName: "Virginia Tech",
      ipedsId: "233921",
      documents: vtDocs,
    });
    expect(leadPlainText(lead)).toMatchInlineSnapshot(
      `"Virginia Tech Common Data Set The Virginia Tech Common Data Set archive collects 3 reports (2011–2025), through the 2025-26 report. Open any year below for full section tables and original files, or scroll for federal cost, debt, and earnings data. Downloads include PDF, XLSX, and CSV. The school's own CDS page asks you to request the file; the original is here · What is a Common Data Set? · New reports by RSS"`,
    );
    expect(leadContainsBannedCopy(leadPlainText(lead))).toBe(false);
    const latestLink = lead?.paragraphs[0].find(
      (part) => part.type === "link" && part.href === "/schools/virginia-tech/2025-26",
    );
    expect(latestLink).toEqual({
      type: "link",
      href: "/schools/virginia-tech/2025-26",
      text: "2025-26 report",
    });
  });

  it("snapshots Harvey Mudd excellent-official copy", () => {
    const lead = archiveLead({
      schoolId: "harvey-mudd",
      schoolName: "Harvey Mudd College",
      ipedsId: "115409",
      documents: hmcDocs,
    });
    expect(leadPlainText(lead)).toMatchInlineSnapshot(
      `"Harvey Mudd College Common Data Set The Harvey Mudd College Common Data Set archive collects 16 reports (2010–2025), through the 2025-26 report. Open any year below for full section tables and original files, or scroll for federal cost, debt, and earnings data. Downloads include PDF, XLSX, and CSV. The school's own CDS page is the publisher; this page is the public copy, with the numbers next to the file · What is a Common Data Set? · New reports by RSS"`,
    );
    expect(leadContainsBannedCopy(leadPlainText(lead))).toBe(false);
  });

  it("snapshots a thin school without an official landing page", () => {
    const lead = archiveLead({
      schoolId: "thin-college",
      schoolName: "Thin College",
      documents: [
        {
          canonical_year: "2023-24",
          source_format: "pdf_scanned",
          extraction_status: "extracted",
        },
      ],
    });
    expect(leadPlainText(lead)).toMatchInlineSnapshot(
      `"Thin College Common Data Set The Thin College Common Data Set archive has the 2023-24 report on file alongside federal enrollment, cost, and post-college outcome records. Downloads include PDF, XLSX, and CSV. What is a Common Data Set? · New reports by RSS"`,
    );
  });

  it("links multi-year trend pages cleanly without duplicating year-page summary prose", () => {
    const lead = archiveLead({
      schoolId: "virginia-tech",
      schoolName: "Virginia Tech",
      documents: vtDocs,
      acceptanceRateHref: "/schools/virginia-tech/acceptance-rate",
      earlyDecisionHref: "/schools/virginia-tech/early-decision",
      gpaHref: "/schools/virginia-tech/gpa",
    });
    expect(leadPlainText(lead)).toContain(
      "Trends: acceptance rate, early decision, and entering GPA",
    );
    // Trend links live on the compact utility line, not in the prose.
    expect(lead!.paragraphs).toHaveLength(1);
    const links = lead!.utility.flat().filter((part) => part.type === "link");
    expect(links.map((link) => link.href)).toContain("/schools/virginia-tech/acceptance-rate");
    expect(links.map((link) => link.href)).toContain("/schools/virginia-tech/early-decision");
    expect(links.map((link) => link.href)).toContain("/schools/virginia-tech/gpa");
  });

  it("keeps prose to one paragraph and every utility link on the utility line (#631)", () => {
    const lead = archiveLead({
      schoolId: "harvey-mudd",
      schoolName: "Harvey Mudd College",
      ipedsId: "115409",
      documents: hmcDocs.map((doc) => ({ ...doc, source_http_last_modified: "2026-10-01T00:00:00Z" })),
      acceptanceRateHref: "/schools/harvey-mudd/acceptance-rate",
    })!;
    expect(lead.paragraphs).toHaveLength(1);
    const hrefs = lead.utility.flat().flatMap((part) => (part.type === "link" ? [part.href] : []));
    expect(hrefs).toEqual(
      expect.arrayContaining(["/schools/harvey-mudd/acceptance-rate", "/about/common-data-set", "/schools/harvey-mudd/feed.xml"]),
    );
    const external = lead.utility.flat().find((part) => part.type === "link" && part.external);
    expect(external).toMatchObject({ type: "link", external: true });
    expect(external && external.type === "link" && external.href.startsWith("http")).toBe(true);
    expect(lead.utility.some((parts) => parts.some((part) => part.text.startsWith("File date from")))).toBe(true);
  });

  it("does not claim an archive for directory-only schools", () => {
    expect(
      archiveLead({
        schoolId: "directory-only",
        schoolName: "Directory College",
        directoryOnly: true,
        documents: [],
      }),
    ).toBeNull();
  });

  it("tells the truth on directory-only pages with and without federal numbers", () => {
    expect(directoryOnlyLead(true)).toBe(
      "We haven’t found a Common Data Set from this school. The federal numbers are below.",
    );
    expect(directoryOnlyLead(false)).toBe(
      "We haven’t found a Common Data Set from this school, and we don’t have federal numbers for it either.",
    );
  });

  it("year-page lead names the school, year, and original file", () => {
    const lead = yearArchiveLead({
      schoolId: "virginia-tech",
      schoolName: "Virginia Tech",
      year: "2025-26",
      ipedsId: "233921",
      hasExtract: true,
      sourceDownloadHref: "https://example.invalid/vt.xlsx",
    });
    expect(lead.heading).toBe("Virginia Tech Common Data Set 2025-26");
    const text = leadPlainText(lead);
    expect(text).toContain("The 2025-26 Common Data Set for Virginia Tech");
    expect(text).toContain("as the school published them");
    expect(text).toContain("Download the original file");
    expect(text).toContain("School's page for these reports");
    expect(text).toContain("RSS");
    expect(text).not.toMatch(/extracted/i);
    expect(leadContainsBannedCopy(text)).toBe(false);
  });

  it("omits the download link when there is no stored file", () => {
    const lead = yearArchiveLead({
      schoolId: "thin-college",
      schoolName: "Thin College",
      year: "2023-24",
    });
    expect(leadPlainText(lead)).not.toContain("Download the original file");
  });

  it("ignores sentinel CDS years when naming the archive range", () => {
    const lead = archiveLead({
      schoolId: "umich",
      schoolName: "University of Michigan",
      documents: [
        {
          canonical_year: "unknown",
          source_format: "pdf_flat",
          extraction_status: "extracted",
        },
        {
          canonical_year: "2025-26",
          source_format: "xlsx",
          extraction_status: "extracted",
        },
        {
          canonical_year: "2000-01",
          source_format: "pdf_flat",
          extraction_status: "extracted",
        },
      ],
    });
    const text = leadPlainText(lead);
    expect(text).toContain("2000–2025");
    expect(text).toContain("through the 2025-26 report");
    expect(text).not.toContain("unknown");
    expect(text).not.toMatch(/extracted/i);
  });

  it("states when a year-page date is only this archive's discovery", () => {
    const lead = yearArchiveLead({
      schoolId: "thin-college",
      schoolName: "Thin College",
      year: "2023-24",
      discovered_at: "2026-08-10T00:00:00Z",
    });
    expect(leadPlainText(lead)).toContain("discovered the file");
    expect(leadPlainText(lead)).toContain("did not send Last-Modified");
  });
});

describe("enrollment and graduation-rate sentence (#622)", () => {
  const both = {
    undergradEnrollment: 16_264,
    totalEnrollment: 19_401,
    enrollmentFall: 2024,
    enrollmentSource: "IPEDS",
    gradRate6yr: 0.69,
    gradRateSource: "IPEDS",
  };

  it("states both figures in one sentence with one shared source", () => {
    expect(enrollmentGradSentence("Towson University", both)).toBe(
      "Towson University enrolled 16,264 undergraduates in fall 2024 (19,401 total), and 69% graduate within six years (IPEDS).",
    );
  });

  it("names each source when they differ", () => {
    expect(enrollmentGradSentence("Towson University", { ...both, gradRateSource: "College Scorecard" })).toBe(
      "Towson University enrolled 16,264 undergraduates in fall 2024 (19,401 total; IPEDS), and 69% graduate within six years (College Scorecard).",
    );
  });

  it("drops the total when missing or not larger than the undergraduate count", () => {
    expect(enrollmentGradSentence("X College", { ...both, totalEnrollment: null })).toBe(
      "X College enrolled 16,264 undergraduates in fall 2024, and 69% graduate within six years (IPEDS).",
    );
    expect(enrollmentGradSentence("X College", { ...both, totalEnrollment: 16_264 })).toBe(
      "X College enrolled 16,264 undergraduates in fall 2024, and 69% graduate within six years (IPEDS).",
    );
  });

  it("handles only enrollment or only the graduation rate", () => {
    expect(enrollmentGradSentence("X College", { ...both, gradRate6yr: null })).toBe(
      "X College enrolled 16,264 undergraduates in fall 2024 (19,401 total; IPEDS).",
    );
    expect(enrollmentGradSentence("X College", { gradRate6yr: 0.6946, gradRateSource: "College Scorecard" })).toBe(
      "At X College, 69% graduate within six years (College Scorecard).",
    );
    expect(
      enrollmentGradSentence("X College", { undergradEnrollment: 1_500, enrollmentSource: "College Scorecard" }),
    ).toBe("X College enrolled 1,500 undergraduates (College Scorecard).");
  });

  it("returns null when neither figure exists or a rate is out of range", () => {
    expect(enrollmentGradSentence("X College", null)).toBeNull();
    expect(enrollmentGradSentence("X College", {})).toBeNull();
    expect(enrollmentGradSentence("X College", { gradRate6yr: 69 })).toBeNull();
  });

  it("sits right below the archive sentence, before the summary, with no banned words", () => {
    const lead = archiveLead({
      schoolId: "towson-university",
      schoolName: "Towson University",
      documents: vtDocs,
      summary: ["The acceptance rate was 80%."],
      enrollmentGrad: both,
    })!;
    const text = (parts: { text: string }[]) => parts.map((p) => p.text).join("");
    expect(lead.paragraphs).toHaveLength(3);
    expect(text(lead.paragraphs[0])).toMatch(/^The Towson University Common Data Set archive/);
    expect(text(lead.paragraphs[1])).toMatch(/^Towson University enrolled 16,264 undergraduates/);
    expect(text(lead.paragraphs[2])).toBe("The acceptance rate was 80%.");
    expect(leadContainsBannedCopy(leadPlainText(lead))).toBe(false);
    const without = archiveLead({ schoolId: "t", schoolName: "T", documents: vtDocs })!;
    expect(without.paragraphs).toHaveLength(1);
  });

  it("shortens archive prose and omits separate enrollment paragraph when approved editorial insight exists", () => {
    const lead = archiveLead({
      schoolId: "bowdoin-college",
      schoolName: "Bowdoin College",
      documents: vtDocs,
      enrollmentGrad: both,
      hasApprovedInsight: true,
    })!;
    const text = (parts: { text: string }[]) => parts.map((p) => p.text).join("");
    expect(lead.paragraphs).toHaveLength(1);
    expect(text(lead.paragraphs[0])).toContain("The Bowdoin College Common Data Set archive collects 3 reports");
    expect(text(lead.paragraphs[0])).toContain("Downloads include PDF, XLSX, and CSV.");
    expect(text(lead.paragraphs[0])).not.toMatch(/enrolled 16,264/i);
    expect(leadContainsBannedCopy(leadPlainText(lead))).toBe(false);
  });
});
