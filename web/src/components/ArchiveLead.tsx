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

/**
 * The archive lead, followed directly by the approved summary paragraph when
 * there is one, so the header carries one prose block, not two (PRD 041).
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
  return (
    <div className="cd-archive-lead">
      {lead && showHeading && (
        <h2 className="cd-archive-lead__heading">{lead.heading}</h2>
      )}
      {lead?.paragraphs.map((parts, i) => (
        <p key={i}>
          {parts.map((part, j) => (
            <Part key={j} part={part} />
          ))}
        </p>
      ))}
      {paragraph && <p data-testid="school-insight">{paragraph}</p>}
      {sourceSummary && (
        <p className="cd-archive-lead__meta" data-testid="school-insight-sources">
          {sourceSummary}
        </p>
      )}
    </div>
  );
}
