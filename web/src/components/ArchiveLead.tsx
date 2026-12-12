import type { ArchiveLead as ArchiveLeadModel, LeadPart } from "@/lib/archive-lead";
import { officialPageLabel } from "@/lib/archive-lead";

function Part({ part }: { part: LeadPart }) {
  if (part.type === "text") return <>{part.text}</>;
  const title =
    part.external && part.href.startsWith("http")
      ? officialPageLabel(part.href)
      : undefined;
  return (
    <a
      href={part.href}
      title={title}
      target={part.external ? "_blank" : undefined}
      rel={part.external ? "noopener noreferrer" : undefined}
    >
      {part.text}
    </a>
  );
}

/** PRD 041: the approved multi-year summary paragraph shown above the lead. */
export type ArchiveLeadInsight = {
  paragraph: string;
  sourceSummary?: string | null;
  /** #634: the school's acceptance-rate page, linked from the paragraph's first "acceptance rate". */
  acceptanceRateHref?: string | null;
  /** PRD 041 Amendment A: "Keep in mind" notes, already chosen and worded. */
  cautions?: { id: string; paragraphs: string[] }[];
};

/** #634: the one-line generation disclosure that follows the source summary. */
export const INSIGHT_DISCLOSURE = "Generated from these figures and checked against them.";

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Link the first case-insensitive, whole-word occurrence of `phrase`, keeping
 * the paragraph's own capitalization ("Acceptance rate" at a sentence start).
 * Whole words only: "acceptance rates" is never split into a link plus "s".
 */
export function linkFirstPhraseInsensitive(text: string, phrase: string, href: string | null | undefined): LeadPart[] {
  if (!href || !phrase) return [{ type: "text", text }];
  const match = new RegExp(`\\b${escapeRegExp(phrase)}\\b`, "i").exec(text);
  if (!match) return [{ type: "text", text }];
  const at = match.index;
  const end = at + match[0].length;
  const parts: LeadPart[] = [];
  if (at > 0) parts.push({ type: "text", text: text.slice(0, at) });
  parts.push({ type: "link", href, text: match[0] });
  const rest = text.slice(end);
  if (rest) parts.push({ type: "text", text: rest });
  return parts;
}

/** "Based on CDS 2022–23 to 2025–26" → "Based on CDS 2022–23 to 2025–26. Generated from …"; no double period. */
export function insightSourceLine(sourceSummary: string | null | undefined): string {
  const summary = sourceSummary?.trim().replace(/\.+$/, "") ?? "";
  return summary ? `${summary}. ${INSIGHT_DISCLOSURE}` : INSIGHT_DISCLOSURE;
}

function Parts({ parts }: { parts: LeadPart[] }) {
  return (
    <>
      {parts.map((part, j) => (
        <Part key={j} part={part} />
      ))}
    </>
  );
}

/**
 * The school header's prose block (#631). An approved summary paragraph and
 * its source line come first; then the archive's own sentences; then every
 * utility link (trend pages, the publisher's page, what a CDS is, file date,
 * RSS) on one compact line, so the documents ledger sits close below.
 * Renders nothing when there is neither a lead nor a paragraph.
 */
export function ArchiveLead({
  lead,
  insight = null,
  showHeading = true,
}: {
  lead: ArchiveLeadModel | null;
  insight?: ArchiveLeadInsight | null;
  showHeading?: boolean;
}) {
  const paragraph = insight?.paragraph?.trim() || null;
  const sourceLine = paragraph ? insightSourceLine(insight?.sourceSummary) : null;
  if (!lead && !paragraph) return null;
  const cautions = paragraph ? (insight?.cautions ?? []) : [];
  const utility = lead?.utility ?? [];
  return (
    <div className="cd-archive-lead">
      {lead && showHeading && (
        <h2 className="cd-archive-lead__heading">{lead.heading}</h2>
      )}
      {paragraph && (
        <p data-testid="school-insight">
          <Parts parts={linkFirstPhraseInsensitive(paragraph, "acceptance rate", insight?.acceptanceRateHref)} />
        </p>
      )}
      {sourceLine && (
        <p className="cd-archive-lead__meta" data-testid="school-insight-sources">
          {sourceLine}
        </p>
      )}
      {cautions.length > 0 && (
        <div className="cd-cautions" data-testid="school-cautions">
          <h2 className="cd-archive-lead__heading">Keep in mind</h2>
          <ul>
            {cautions.map((caution) => (
              <li key={caution.id} data-caution={caution.id}>
                {caution.paragraphs.map((text) => (
                  <p key={text}>{text}</p>
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}
      {lead?.paragraphs.map((parts, i) => (
        <p key={i}>
          <Parts parts={parts} />
        </p>
      ))}
      {utility.length > 0 && (
        <p className="cd-archive-lead__utility" data-testid="archive-lead-utility">
          {utility.map((parts, i) => (
            <span key={i} className="cd-archive-lead__utility-item">
              {i > 0 && (
                <span className="cd-archive-lead__sep" aria-hidden="true">
                  {" · "}
                </span>
              )}
              <Parts parts={parts} />
            </span>
          ))}
        </p>
      )}
    </div>
  );
}
