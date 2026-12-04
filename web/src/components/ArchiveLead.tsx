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

/** PRD 041: the approved multi-year summary paragraph shown under the lead. */
export type ArchiveLeadInsight = {
  paragraph: string;
  sourceSummary?: string | null;
};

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
  const sourceSummary = paragraph ? insight?.sourceSummary?.trim() || null : null;
  if (!lead && !paragraph) return null;
  const utility = lead?.utility ?? [];
  return (
    <div className="cd-archive-lead">
      {lead && showHeading && (
        <h2 className="cd-archive-lead__heading">{lead.heading}</h2>
      )}
      {paragraph && <p data-testid="school-insight">{paragraph}</p>}
      {sourceSummary && (
        <p className="cd-archive-lead__meta" data-testid="school-insight-sources">
          {sourceSummary}
        </p>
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
