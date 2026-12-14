import { isCanonicalCdsYear, yearRange } from "./format";
import {
  getOfficialCdsPage,
  type OfficialCdsPage,
} from "./official-cds-page";
import { freshnessSentence, latestDocumentFreshness, pickFreshnessSignal } from "./freshness";
import { schoolFeedPath } from "./school-rss";

export type ArchiveDocumentFacts = {
  canonical_year: string | null;
  source_format: string | null;
  extraction_status: string | null;
  source_modification_date?: string | null;
  source_creation_date?: string | null;
  source_http_last_modified?: string | null;
  discovered_at?: string | null;
};

export type ArchiveLeadFacts = {
  /** Profile navigation already supplies trend links and the archive feed. */
  separateNavigation?: boolean;
  schoolId: string;
  schoolName: string;
  ipedsId?: string | null;
  documents: ArchiveDocumentFacts[];
  directoryOnly?: boolean;
  /** Plain-English sentences about the latest reported year. */
  summary?: string[];
  /** When the acceptance-rate page is served, the summary's first "acceptance rate" links to it. */
  acceptanceRateHref?: string | null;
  /** When the early-round page is served, the summary's "Early decision" links to it. */
  earlyDecisionHref?: string | null;
  /** PRD 042: lower-case plan name for the trend link, e.g. "restrictive early action". */
  earlyRoundLabel?: string | null;
  /** When the GPA page is served, the summary's "GPA" links to it. */
  gpaHref?: string | null;
  /** Compact archive prose when an approved multi-year summary is shown (#P3-2). */
  hasApprovedInsight?: boolean;
  /** Undergraduate enrollment and six-year graduation rate, for one plain sentence (#622). */
  enrollmentGrad?: EnrollmentGradLeadFacts | null;
};

export type EnrollmentGradLeadFacts = {
  undergradEnrollment?: number | null;
  /** Shown only when larger than the undergraduate count. */
  totalEnrollment?: number | null;
  /** Fall term of the count, e.g. 2024; null when the source gives no term. */
  enrollmentFall?: number | null;
  /** Short source name: "IPEDS" or "College Scorecard". */
  enrollmentSource?: string | null;
  /** Fraction on [0, 1]. */
  gradRate6yr?: number | null;
  gradRateSource?: string | null;
};

/**
 * "Towson University enrolled 16,264 undergraduates in fall 2024 (19,401
 * total), and 69% graduate within six years (IPEDS)." Either half may be
 * missing; null when both are. Each figure names its own source.
 */
export function enrollmentGradSentence(schoolName: string, facts: EnrollmentGradLeadFacts | null | undefined): string | null {
  if (!facts) return null;
  const n = facts.undergradEnrollment;
  const hasN = n != null && Number.isFinite(n) && n > 0;
  const r = facts.gradRate6yr;
  const hasR = r != null && Number.isFinite(r) && r > 0 && r <= 1;
  if (!hasN && !hasR) return null;
  const rate = hasR ? `${Math.round(r * 100)}% graduate within six years` : "";
  const sameSource = hasN && hasR && facts.enrollmentSource && facts.enrollmentSource === facts.gradRateSource;
  let enroll = "";
  if (hasN) {
    const total = facts.totalEnrollment;
    const aside: string[] = [];
    if (total != null && Number.isFinite(total) && Math.round(total) > Math.round(n)) {
      aside.push(`${Math.round(total).toLocaleString("en-US")} total`);
    }
    if (!sameSource && facts.enrollmentSource) aside.push(facts.enrollmentSource);
    enroll =
      `${schoolName} enrolled ${Math.round(n).toLocaleString("en-US")} undergraduate${Math.round(n) === 1 ? "" : "s"}` +
      (facts.enrollmentFall ? ` in fall ${facts.enrollmentFall}` : "") +
      (aside.length > 0 ? ` (${aside.join("; ")})` : "");
  }
  if (hasN && hasR) {
    const source = facts.gradRateSource ? ` (${facts.gradRateSource})` : "";
    return `${enroll}, and ${rate}${source}.`;
  }
  if (hasN) return `${enroll}.`;
  return `At ${schoolName}, ${rate}${facts.gradRateSource ? ` (${facts.gradRateSource})` : ""}.`;
}

export type YearArchiveLeadFacts = {
  schoolId: string;
  schoolName: string;
  year: string;
  ipedsId?: string | null;
  hasExtract?: boolean;
  sourceDownloadHref?: string | null;
  source_modification_date?: string | null;
  source_creation_date?: string | null;
  source_http_last_modified?: string | null;
  discovered_at?: string | null;
  /** Plain-English sentences about this year's reported numbers. */
  summary?: string[];
  /** One sentence comparing this year with the previous one. */
  yearOverYear?: string | null;
};

export type LeadPart =
  | { type: "text"; text: string }
  | { type: "link"; href: string; text: string; external?: boolean };

export type ArchiveLead = {
  heading: string;
  /** Prose: the one-sentence archive description and any summary sentences. */
  paragraphs: LeadPart[][];
  /**
   * Short utility items (trend pages, the publisher's page, what a CDS is,
   * file date, RSS), shown together on one line joined with " · " so they
   * never push the prose and the documents ledger down (#631).
   */
  utility: LeadPart[][];
};

const FORMAT_LABELS: Record<string, string> = {
  pdf: "PDF",
  pdf_fillable: "PDF",
  pdf_flat: "PDF",
  pdf_scanned: "PDF",
  xlsx: "XLSX",
  xls: "XLSX",
  docx: "DOCX",
  doc: "DOCX",
  html: "HTML",
  htm: "HTML",
  csv: "CSV",
};

const BANNED_LEAD_WORDS = [
  "prestigious",
  "elite",
  "top stem",
  "chance me",
  "how to get in",
  "extracted",
  "extractor",
  "archive and extract",
];

export function officialPageLabel(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    return `${host} CDS page`;
  } catch {
    return "school CDS page";
  }
}

function uniqueYears(documents: ArchiveDocumentFacts[]): string[] {
  return Array.from(
    new Set(
      documents
        .map((doc) => doc.canonical_year)
        .filter(isCanonicalCdsYear),
    ),
  ).sort();
}

function formatLabels(documents: ArchiveDocumentFacts[]): string[] {
  const labels = new Set<string>();
  for (const doc of documents) {
    const format = doc.source_format?.toLowerCase() ?? "";
    const label = FORMAT_LABELS[format];
    if (label) labels.add(label);
  }
  if (documents.some((doc) => doc.extraction_status === "extracted")) {
    labels.add("XLSX");
    labels.add("CSV");
  }
  const order = ["PDF", "XLSX", "CSV", "DOCX", "HTML"];
  return order.filter((label) => labels.has(label));
}

function joinList(items: string[]): string {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

function officialSource(
  schoolId: string,
  ipedsId?: string | null,
): OfficialCdsPage | null {
  return getOfficialCdsPage(schoolId, ipedsId);
}

function linkFirstPhrase(text: string, phrase: string, href: string | null | undefined): LeadPart[] {
  const at = href ? text.indexOf(phrase) : -1;
  if (!href || at < 0) return [{ type: "text", text }];
  const parts: LeadPart[] = [];
  if (at > 0) parts.push({ type: "text", text: text.slice(0, at) });
  parts.push({ type: "link", href, text: phrase });
  const rest = text.slice(at + phrase.length);
  if (rest) parts.push({ type: "text", text: rest });
  return parts;
}

export function archiveLead(facts: ArchiveLeadFacts): ArchiveLead | null {
  if (facts.directoryOnly) return null;
  if (facts.documents.length === 0) return null;

  const years = uniqueYears(facts.documents);
  const range = years.length > 0 ? yearRange(years[0], years[years.length - 1]) : null;
  const latest = years.length > 0 ? years[years.length - 1] : null;
  const count = facts.documents.length;
  const countLabel = `${count} report${count === 1 ? "" : "s"}`;
  const heading = `${facts.schoolName} Common Data Set`;

  const paragraphs: LeadPart[][] = [];
  const utility: LeadPart[][] = [];

  const first: LeadPart[] = [];
  if (facts.hasApprovedInsight && years.length >= 2 && range && latest) {
    first.push(
      {
        type: "text",
        text: `The ${facts.schoolName} Common Data Set archive collects ${countLabel} (${range}), through the `,
      },
      {
        type: "link",
        href: `/schools/${facts.schoolId}/${latest}`,
        text: `${latest} report`,
      },
      {
        type: "text",
        text: ".",
      },
    );
  } else if (years.length >= 2 && range && latest) {
    first.push(
      {
        type: "text",
        text: `The ${facts.schoolName} Common Data Set archive collects ${countLabel} (${range}), through the `,
      },
      {
        type: "link",
        href: `/schools/${facts.schoolId}/${latest}`,
        text: `${latest} report`,
      },
      {
        type: "text",
        text: ". Open any year below for full section tables and original files, or scroll for federal cost, debt, and earnings data.",
      },
    );
  } else if (years.length === 1 && latest) {
    first.push(
      {
        type: "text",
        text: `The ${facts.schoolName} Common Data Set archive has the `,
      },
      {
        type: "link",
        href: `/schools/${facts.schoolId}/${latest}`,
        text: `${latest} report`,
      },
      {
        type: "text",
        text: facts.hasApprovedInsight
          ? " on file."
          : " on file alongside federal enrollment, cost, and post-college outcome records.",
      },
    );
  } else {
    first.push({
      type: "text",
      text: facts.hasApprovedInsight
        ? `The ${facts.schoolName} Common Data Set archive has ${countLabel} on file.`
        : `The ${facts.schoolName} Common Data Set archive has ${countLabel} on file alongside federal enrollment, cost, and outcome records.`,
    });
  }
  const formats = formatLabels(facts.documents);
  if (formats.length > 0) {
    first.push({
      type: "text",
      text: ` Downloads include ${joinList(formats)}.`,
    });
  }
  paragraphs.push(first);

  if (!facts.hasApprovedInsight) {
    const enrollmentGrad = enrollmentGradSentence(facts.schoolName, facts.enrollmentGrad);
    if (enrollmentGrad) paragraphs.push([{ type: "text", text: enrollmentGrad }]);
  }

  if (facts.summary && facts.summary.length > 0) {
    const joined = facts.summary.join(" ");
    const withAcceptance = linkFirstPhrase(joined, "acceptance rate", facts.acceptanceRateHref);
    paragraphs.push(
      withAcceptance.flatMap((part) =>
        part.type === "text"
          ? linkFirstPhrase(part.text, "Early decision", facts.earlyDecisionHref)
          : [part],
      ).flatMap((part) =>
        part.type === "text" ? linkFirstPhrase(part.text, "GPA", facts.gpaHref) : [part],
      ),
    );
  } else if (!facts.separateNavigation) {
    const trendLinks: Array<{ href: string; text: string }> = [];
    if (facts.acceptanceRateHref) {
      trendLinks.push({ href: facts.acceptanceRateHref, text: "acceptance rate" });
    }
    if (facts.earlyDecisionHref) {
      trendLinks.push({ href: facts.earlyDecisionHref, text: facts.earlyRoundLabel ?? "early decision" });
    }
    if (facts.gpaHref) {
      trendLinks.push({ href: facts.gpaHref, text: "entering GPA" });
    }
    if (trendLinks.length > 0) {
      const parts: LeadPart[] = [{ type: "text", text: "Trends: " }];
      trendLinks.forEach((item, index) => {
        if (index > 0) {
          parts.push({
            type: "text",
            text:
              trendLinks.length === 2
                ? " and "
                : index === trendLinks.length - 1
                  ? ", and "
                  : ", ",
          });
        }
        parts.push({ type: "link", href: item.href, text: item.text });
      });
      utility.push(parts);
    }
  }

  const official = officialSource(facts.schoolId, facts.ipedsId);
  if (official) {
    utility.push([
      { type: "link", href: official.url, text: "The school's own CDS page", external: true },
      {
        type: "text",
        text:
          official.access === "request"
            ? " asks you to request the file; the original is here"
            : " is the publisher; this page is the public copy, with the numbers next to the file",
      },
    ]);
  }

  utility.push([
    { type: "text", text: "What is a " },
    { type: "link", href: "/about/common-data-set", text: "Common Data Set" },
    { type: "text", text: "?" },
  ]);

  const freshness = freshnessSentence(latestDocumentFreshness(facts.documents));
  if (freshness) utility.push([{ type: "text", text: freshness }]);
  if (!facts.separateNavigation) utility.push([
    { type: "text", text: "New reports by " },
    { type: "link", href: schoolFeedPath(facts.schoolId), text: "RSS" },
  ]);

  return { heading, paragraphs, utility };
}

export function directoryOnlyLead(hasFederal: boolean): string {
  return hasFederal
    ? "We haven’t found a Common Data Set from this school. The federal numbers are below."
    : "We haven’t found a Common Data Set from this school, and we don’t have federal numbers for it either.";
}

export function yearArchiveLead(facts: YearArchiveLeadFacts): ArchiveLead {
  const official = officialSource(facts.schoolId, facts.ipedsId);
  const parts: LeadPart[] = [
    {
      type: "text",
      text: `The ${facts.year} Common Data Set for ${facts.schoolName} — admissions, cost, and aid, as the school published them.`,
    },
  ];

  if (facts.sourceDownloadHref) {
    parts.push({ type: "text", text: " " });
    parts.push({
      type: "link",
      href: facts.sourceDownloadHref,
      text: "Download the original file",
      external: true,
    });
    parts.push({ type: "text", text: "." });
  }

  const utility: LeadPart[][] = [];
  if (official) {
    utility.push([
      { type: "link", href: official.url, text: "School's page for these reports", external: true },
    ]);
  }

  const freshness = freshnessSentence(pickFreshnessSignal(facts));
  if (freshness) utility.push([{ type: "text", text: freshness }]);

  utility.push([
    { type: "text", text: "New reports by " },
    { type: "link", href: schoolFeedPath(facts.schoolId), text: "RSS" },
  ]);

  const paragraphs: LeadPart[][] = [parts];
  const numbers = [...(facts.summary ?? []), facts.yearOverYear ?? ""]
    .filter(Boolean)
    .join(" ");
  if (numbers) paragraphs.push([{ type: "text", text: numbers }]);

  return {
    heading: `${facts.schoolName} Common Data Set ${facts.year}`,
    paragraphs,
    utility,
  };
}

export function leadPlainText(lead: ArchiveLead | null): string {
  if (!lead) return "";
  const text = (parts: LeadPart[]) => parts.map((part) => part.text).join("");
  const paragraphs = lead.paragraphs.map(text).join(" ");
  const utility = lead.utility.map(text).join(" · ");
  return `${lead.heading} ${paragraphs} ${utility}`.replace(/\s+/g, " ").trim();
}

export function leadContainsBannedCopy(text: string): boolean {
  const lower = text.toLowerCase();
  return BANNED_LEAD_WORDS.some((word) => lower.includes(word));
}
