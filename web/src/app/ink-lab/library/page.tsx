import fs from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import manifestJson from "../../../../public/data/discovery/v1/manifest.json";
import { LibraryComparisonSheet, type SchoolProfileFixture } from "@/components/library-preview/LibraryComparisonSheet";
import { buildAdmissionsChange } from "@/lib/admissions-change";
import { deriveInks } from "@/lib/derive-inks";
import type { ConceptInfo, DiscoveryDatasetFile, DiscoveryManifest, DiscoverySchool } from "@/lib/discovery-types";
import { pickDailyQuad, quadForSchool, STARTER_QUADS } from "@/lib/featured-quads";
import type { MetricBandCell } from "@/lib/metric-band";
import type { ChartLine, ChartPoint } from "@/lib/trend-charts";
import type { ManifestRow } from "@/lib/types";
import { storageUrl } from "@/lib/format";
import "../../home.css";
import "../../browse/discovery.css";
import "../../library-tokens.css";
import "./preview.css";

export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "Library Design Foundation — Side-by-Side Comparison",
  robots: { index: false, follow: false },
};

const PREVIEW_SLUGS = [
  "bowdoin",
  "swarthmore",
  "purdue",
  "princeton",
  "rice",
  "mit",
  "colorado-college",
  "goshen-college",
] as const;

function resolveCoreDataset(coreFile: string): DiscoverySchool[] {
  const candidates = [
    path.join(process.cwd(), "public/data/discovery/v1", coreFile),
    path.join(process.cwd(), "web/public/data/discovery/v1", coreFile),
  ];
  const filePath = candidates.find((p) => fs.existsSync(p));
  if (!filePath) return [];
  const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as DiscoveryDatasetFile;
  const slugSet = new Set<string>(PREVIEW_SLUGS);
  return parsed.schools.filter((s) => s.slug && slugSet.has(s.slug));
}

function line(key: ChartLine["key"], values: Record<number, number>, style: ChartLine["style"]): ChartLine {
  const years = Object.keys(values).map(Number).sort((a, b) => a - b);
  const segments: ChartPoint[][] = [];
  for (const y of years) {
    const last = segments.at(-1);
    const p = { yearStart: y, value: values[y] };
    if (last && last.at(-1)!.yearStart === y - 1) last.push(p);
    else segments.push([p]);
  }
  const label = key === "applicants" ? "Applicants" : key === "admitted" ? "Admitted" : "Enrolled";
  return { key, label, style, segments };
}

function makeDoc(partial: Partial<ManifestRow> & Pick<ManifestRow, "document_id" | "school_id" | "school_name" | "cds_year">): ManifestRow {
  return {
    canonical_year: partial.cds_year,
    data_quality_flag: null,
    detected_year: partial.cds_year,
    discovered_at: "2026-10-15T12:00:00Z",
    extraction_status: "extracted",
    extracted_at: "2026-10-15T12:05:00Z",
    ipeds_id: null,
    last_verified_at: "2026-11-20T12:00:00Z",
    latest_canonical_artifact_id: partial.document_id,
    participation_status: "publishes",
    removed_at: null,
    source_format: "pdf",
    source_storage_path: null,
    source_url: null,
    source_http_last_modified: null,
    source_creation_date: null,
    source_modification_date: null,
    source_gone_at: null,
    sub_institutional: null,
    ...partial,
  };
}

function bowdoinFixture(): SchoolProfileFixture {
  const slug = "bowdoin";
  const quad = quadForSchool(slug) ?? STARTER_QUADS[0];
  const latestPath = "bowdoin/2025-26/cds.pdf";
  const docLatest = makeDoc({
    document_id: "bowdoin-2025-26",
    school_id: slug,
    school_name: "Bowdoin College",
    cds_year: "2025-26",
    source_storage_path: latestPath,
    source_url: "https://www.bowdoin.edu/ir/data/cds-2025-26.pdf",
  });
  const docPrior = makeDoc({
    document_id: "bowdoin-2024-25",
    school_id: slug,
    school_name: "Bowdoin College",
    cds_year: "2024-25",
    source_url: "https://www.bowdoin.edu/ir/data/cds-2024-25.pdf",
  });

  const cells: MetricBandCell[] = [
    {
      key: "admit_rate",
      label: "Acceptance rate",
      value: "6.8%",
      sourceLabel: "2025–26 CDS",
      sourceHref: "/schools/bowdoin/2025-26#sec-C",
      caption: "Fall 2025 · 14,045 applied",
      deltaText: "-1.0 pts since 2022",
      note: null,
      rangeBar: null,
      sparkline: {
        label: "Acceptance rate",
        yearSpan: "2022–23 to 2025–26",
        segments: [[{ x: 2022, y: 9.2 }, { x: 2023, y: 8.0 }, { x: 2024, y: 7.1 }, { x: 2025, y: 6.8 }]],
      },
      lines: null,
    },
    {
      key: "enrolled_share",
      label: "Enrolled yield",
      value: "54%",
      sourceLabel: "2025–26 CDS",
      sourceHref: "/schools/bowdoin/2025-26#sec-C",
      caption: "515 enrolled of 957 admitted",
      deltaText: "+4 pts since 2022",
      note: null,
      rangeBar: null,
      sparkline: null,
      lines: null,
    },
    {
      key: "enrollment",
      label: "Undergraduates",
      value: "1,881",
      sourceLabel: "2025–26 CDS",
      sourceHref: "/schools/bowdoin/2025-26#sec-B",
      caption: "Fall 2025 undergraduate headcount",
      deltaText: null,
      note: null,
      rangeBar: null,
      sparkline: null,
      lines: null,
    },
    {
      key: "grad_rate_6yr",
      label: "6-yr graduation rate",
      value: "95%",
      sourceLabel: "2025–26 CDS",
      sourceHref: "/schools/bowdoin/2025-26#sec-B",
      caption: "Fall 2019 entering cohort",
      deltaText: null,
      note: null,
      rangeBar: null,
      sparkline: null,
      lines: null,
    },
    {
      key: "sat",
      label: "SAT middle 50%",
      value: "1470–1540",
      sourceLabel: "2025–26 CDS",
      sourceHref: "/schools/bowdoin/2025-26#sec-C",
      caption: "35% of Fall 2025 enrollees submitted SAT",
      deltaText: null,
      note: null,
      rangeBar: { min: 400, max: 1600, low: 1470, median: 1510, high: 1540 },
      sparkline: null,
      lines: null,
    },
    {
      key: "act",
      label: "ACT middle 50%",
      value: "33–35",
      sourceLabel: "2025–26 CDS",
      sourceHref: "/schools/bowdoin/2025-26#sec-C",
      caption: "24% of Fall 2025 enrollees submitted ACT",
      deltaText: null,
      note: null,
      rangeBar: { min: 1, max: 36, low: 33, median: 34, high: 35 },
      sparkline: null,
      lines: null,
    },
    {
      key: "sticker",
      label: "Published price",
      value: "$90,518",
      sourceLabel: "2025–26 CDS",
      sourceHref: "/schools/bowdoin/2025-26#sec-G",
      caption: "Tuition, fees & on-campus room/board",
      deltaText: "+$3,940 vs prior yr",
      note: null,
      rangeBar: null,
      sparkline: null,
      lines: null,
    },
    {
      key: "net_price",
      label: "Average net price",
      value: "$14,398",
      sourceLabel: "College Scorecard",
      sourceHref: "/about/college-scorecard",
      caption: "First-time, full-time Title IV aid recipients",
      detail: { control: "private", outOfState: null },
      deltaText: null,
      note: null,
      rangeBar: null,
      sparkline: null,
      lines: null,
    },
  ];

  return {
    slug,
    name: "Bowdoin College",
    location: "Brunswick, ME",
    ipedsId: "161004",
    carnegieCode: 21,
    reportCount: 4,
    yearSpan: "2022–23–2025–26",
    latestReportYear: "2025–26",
    latestReportHref: "/schools/bowdoin/2025-26",
    latestOriginalPdfUrl: storageUrl(latestPath) ?? "https://www.bowdoin.edu/ir/data/cds-2025-26.pdf",
    firstSentence:
      "Bowdoin College Common Data Set filings span 2022–23 through 2025–26 with admissions, financial aid, and federal IPEDS/Scorecard context linked to the original PDFs.",
    inks: deriveInks(["#000000", "#ffffff"]),
    brandColors: ["#000000", "#ffffff"],
    quad,
    cells,
    earlyDecision: {
      rate: "14.9%",
      yearLabel: "Fall 2025",
      detail: "Binding ED · class cohort verified",
      href: "/schools/bowdoin/early-decision",
    },
    lead: {
      heading: "About the archive",
      paragraphs: [
        [
          {
            type: "text",
            text: "Every figure below comes directly from Bowdoin College's Common Data Set filings (2022–23 to 2025–26) paired with federal IPEDS and College Scorecard baselines.",
          },
        ],
      ],
      utility: [
        [{ type: "link", href: "/schools/bowdoin/acceptance-rate", text: "Multi-year acceptance rate" }],
        [{ type: "link", href: "/schools/bowdoin/early-decision", text: "Early decision history" }],
        [{ type: "link", href: "/schools/bowdoin/feed.xml", text: "RSS feed" }],
      ],
    },
    insight: {
      paragraph:
        "From 2022–23 to 2025–26, Bowdoin's first-year applications rose from 9,376 to 14,045 (+50%) while the entering class moved from 508 to 515 students, tightening the acceptance rate from 9.2% to 6.8%.",
      sourceSummary: "Based on CDS 2022–23 to 2025–26",
      acceptanceRateHref: "/schools/bowdoin/acceptance-rate",
      cautions: [
        {
          id: "early-composition",
          paragraphs: [
            "The overall acceptance rate includes binding Early Decision applicants; early applicant groups can differ from regular decision pools.",
            "Enrolled SAT/ACT ranges reflect the 35% (SAT) and 24% (ACT) of Fall 2025 enrollees who submitted scores under Bowdoin's test-optional policy.",
          ],
        },
      ],
    },
    documentGroups: [
      { label: null, docs: [docLatest, docPrior] },
    ],
    scorecardNote:
      "Federal Scorecard note (PRD 050): retains verified release definitions without inventing unverified per-field dates.",
  };
}

function purdueFixture(): SchoolProfileFixture {
  const slug = "purdue";
  const quad = quadForSchool(slug) ?? STARTER_QUADS[1];
  const latestPath = "purdue/2025-26/cds.pdf";
  const docLatest = makeDoc({
    document_id: "purdue-2025-26",
    school_id: slug,
    school_name: "Purdue University",
    cds_year: "2025-26",
    source_storage_path: latestPath,
    source_url: "https://www.purdue.edu/idata/cds/2025-26.pdf",
  });
  const docHeld = makeDoc({
    document_id: "purdue-2024-25",
    school_id: slug,
    school_name: "Purdue University",
    cds_year: "2024-25",
    data_quality_flag: "sum_check_failed",
    source_url: "https://www.purdue.edu/idata/cds/2024-25.pdf",
  });

  const cells: MetricBandCell[] = [
    {
      key: "admit_rate",
      label: "Acceptance rate",
      value: "43.4%",
      sourceLabel: "2025–26 CDS",
      sourceHref: "/schools/purdue/2025-26#sec-C",
      caption: "Fall 2025 · West Lafayette",
      deltaText: null,
      note: "2024–25 CDS C1 withheld on sum check",
      rangeBar: null,
      sparkline: null,
      lines: null,
    },
    {
      key: "enrolled_share",
      label: "Enrolled yield",
      value: "25.5%",
      sourceLabel: "2025–26 CDS",
      sourceHref: "/schools/purdue/2025-26#sec-C",
      caption: "First-year matriculation",
      deltaText: null,
      note: null,
      rangeBar: null,
      sparkline: null,
      lines: null,
    },
    {
      key: "enrollment",
      label: "Undergraduates",
      value: "44,819",
      sourceLabel: "2025–26 CDS",
      sourceHref: "/schools/purdue/2025-26#sec-B",
      caption: "Main campus headcount",
      deltaText: null,
      note: null,
      rangeBar: null,
      sparkline: null,
      lines: null,
    },
    {
      key: "grad_rate_6yr",
      label: "6-yr graduation rate",
      value: "83%",
      sourceLabel: "2025–26 CDS",
      sourceHref: "/schools/purdue/2025-26#sec-B",
      caption: "Federal & CDS cohort",
      deltaText: null,
      note: null,
      rangeBar: null,
      sparkline: null,
      lines: null,
    },
    {
      key: "sat",
      label: "SAT middle 50%",
      value: "1220–1470",
      sourceLabel: "2025–26 CDS",
      sourceHref: "/schools/purdue/2025-26#sec-C",
      caption: "Enrolled submitters",
      deltaText: null,
      note: null,
      rangeBar: { min: 400, max: 1600, low: 1220, median: 1350, high: 1470 },
      sparkline: null,
      lines: null,
    },
    {
      key: "act",
      label: "ACT middle 50%",
      value: "27–33",
      sourceLabel: "2025–26 CDS",
      sourceHref: "/schools/purdue/2025-26#sec-C",
      caption: "Enrolled submitters",
      deltaText: null,
      note: null,
      rangeBar: { min: 1, max: 36, low: 27, median: 30, high: 33 },
      sparkline: null,
      lines: null,
    },
    {
      key: "sticker",
      label: "Sticker price",
      value: "$22,126",
      sourceLabel: "IPEDS 2024–25",
      sourceHref: "/about/ipeds",
      caption: "Tuition, fees & room/board (equal weight)",
      deltaText: null,
      note: null,
      rangeBar: null,
      sparkline: null,
      lines: [
        { label: "In-state", value: "$22,126", deltaText: null, sparkline: null },
        { label: "Out-of-state", value: "$40,928", deltaText: "+$18,802", sparkline: null },
      ],
    },
    {
      key: "net_price",
      label: "Average net price",
      value: "$14,600",
      sourceLabel: "College Scorecard",
      sourceHref: "/about/college-scorecard",
      caption: "In-state Title IV aid recipients",
      detail: {
        control: "public",
        outOfState: {
          school: "Purdue University",
          year: "2024–25",
          gap: 18802,
        },
      },
      deltaText: null,
      note: null,
      rangeBar: null,
      sparkline: null,
      lines: null,
    },
  ];

  return {
    slug,
    name: "Purdue University",
    location: "West Lafayette, IN",
    ipedsId: "243780",
    carnegieCode: 15,
    reportCount: 4,
    yearSpan: "2022–23–2025–26",
    latestReportYear: "2025–26",
    latestReportHref: "/schools/purdue/2025-26",
    latestOriginalPdfUrl: storageUrl(latestPath) ?? "https://www.purdue.edu/idata/cds/2025-26.pdf",
    firstSentence:
      "Purdue University Common Data Set filings pair public in-state vs out-of-state costs, admissions, and federal records with zero binding Early Decision real estate.",
    inks: deriveInks(["#1c1e1b", "#cfb991"]),
    brandColors: ["#000000", "#cfb991"],
    quad,
    cells,
    earlyDecision: null,
    lead: {
      heading: "About the archive",
      paragraphs: [
        [
          {
            type: "text",
            text: "Purdue publishes Early Action rather than binding Early Decision; 2024–25 C1 totals carry a repository sum-check hold while the 2025–26 filing shows 43.4%.",
          },
        ],
      ],
      utility: [
        [{ type: "link", href: "/schools/purdue/early-action", text: "Early action plan" }],
        [{ type: "link", href: "/schools/purdue/acceptance-rate", text: "Acceptance history" }],
      ],
    },
    insight: null,
    documentGroups: [{ label: null, docs: [docLatest, docHeld] }],
    scorecardNote:
      "Public university net price covers in-state first-time Title IV recipients; out-of-state tuition difference shown inside NetPriceDetails ⓘ.",
  };
}

function goshenFixture(): SchoolProfileFixture {
  const slug = "goshen-college";
  const quad = quadForSchool(slug) ?? STARTER_QUADS[2];
  const docIpeds = makeDoc({
    document_id: "goshen-ipeds",
    school_id: slug,
    school_name: "Goshen College",
    cds_year: "2024-25",
    extraction_status: "discovered",
    participation_status: "does_not_publish",
    source_format: "html",
    source_url: "https://nces.ed.gov/collegenavigator/?id=150668",
  });

  const cells: MetricBandCell[] = [
    {
      key: "admit_rate",
      label: "Acceptance rate",
      value: "84.1%",
      sourceLabel: "IPEDS Fall 2024",
      sourceHref: "/about/ipeds",
      caption: "Directory-only institution (no CDS PDF on file)",
      deltaText: null,
      note: null,
      rangeBar: null,
      sparkline: null,
      lines: null,
    },
    {
      key: "enrollment",
      label: "Undergraduates",
      value: "780",
      sourceLabel: "IPEDS Fall 2024",
      sourceHref: "/about/ipeds",
      caption: "Degree-seeking undergraduates",
      deltaText: null,
      note: null,
      rangeBar: null,
      sparkline: null,
      lines: null,
    },
    {
      key: "grad_rate_6yr",
      label: "6-yr graduation rate",
      value: "63%",
      sourceLabel: "IPEDS",
      sourceHref: "/about/ipeds",
      caption: "Overall Title IV cohort",
      deltaText: null,
      note: null,
      rangeBar: null,
      sparkline: null,
      lines: null,
    },
    {
      key: "net_price",
      label: "Average net price",
      value: "$14,493",
      sourceLabel: "College Scorecard",
      sourceHref: "/about/college-scorecard",
      caption: "First-time, full-time aid recipients",
      detail: { control: "private", outOfState: null },
      deltaText: null,
      note: null,
      rangeBar: null,
      sparkline: null,
      lines: null,
    },
  ];

  return {
    slug,
    name: "Goshen College",
    location: "Goshen, IN",
    ipedsId: "150668",
    carnegieCode: 22,
    reportCount: 0,
    yearSpan: "Federal IPEDS / Scorecard",
    latestReportYear: "IPEDS 2024",
    latestReportHref: "/schools/goshen-college",
    latestOriginalPdfUrl: "https://nces.ed.gov/collegenavigator/?id=150668",
    firstSentence:
      "Goshen College directory profile (Common Data Set not published): displays verified IPEDS admissions, enrollment, graduation, and Scorecard net price with zero invented test ranges.",
    inks: deriveInks(["#4b2e83", "#ffffff"]),
    brandColors: ["#4b2e83", "#ffffff"],
    quad,
    cells,
    earlyDecision: null,
    lead: {
      heading: "Coverage notice",
      paragraphs: [
        [
          {
            type: "text",
            text: "We don't have a Common Data Set report for Goshen College yet. Federal IPEDS and College Scorecard figures fill available cells cleanly without guessing missing SAT or ED numbers.",
          },
        ],
      ],
      utility: [[{ type: "link", href: "/coverage", text: "Request or submit a Common Data Set" }]],
    },
    insight: null,
    documentGroups: [{ label: "Federal baseline link", docs: [docIpeds] }],
    scorecardNote:
      "Public Domain Wikimedia photo attribution: null license_url renders plain text without broken anchor links (SchoolQuadFigure fix).",
  };
}

export default function LibraryFoundationComparisonPage() {
  const manifest = manifestJson as unknown as DiscoveryManifest;
  const concepts: ConceptInfo[] = manifest.concepts.map(({ id, label, caveat }) =>
    caveat ? { id, label, caveat } : { id, label },
  );
  const browseSchools = resolveCoreDataset(manifest.files.core.file);
  const homeQuad = pickDailyQuad(new Date("2026-12-13T12:00:00Z"));

  const bowdoinAdmissions = buildAdmissionsChange({
    lines: [
      line("applicants", { 2022: 9_376, 2023: 10_966, 2024: 13_265, 2025: 14_045 }, "ink"),
      line("admitted", { 2022: 862, 2023: 879, 2024: 946, 2025: 957 }, "accent"),
      line("enrolled", { 2022: 508, 2023: 504, 2024: 507, 2025: 515 }, "dashed"),
    ],
  });

  const schoolFixtures = {
    bowdoin: bowdoinFixture(),
    purdue: purdueFixture(),
    "goshen-college": goshenFixture(),
  };

  return (
    <LibraryComparisonSheet
      homeQuad={homeQuad}
      schoolFixtures={schoolFixtures}
      bowdoinAdmissions={bowdoinAdmissions}
      browseSchools={browseSchools}
      concepts={concepts}
    />
  );
}
