import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ArchiveLead as ArchiveLeadModel } from "@/lib/archive-lead";
import { ArchiveLead } from "./ArchiveLead";

const lead: ArchiveLeadModel = {
  heading: "Example College Common Data Set",
  paragraphs: [[{ type: "text", text: "Quadfile archives Example College's Common Data Set." }]],
};

const insight = {
  paragraph: "Example College admitted 24% of applicants in 2025-26, down from 31% in 2021-22.",
  sourceSummary: "Common Data Set, 2021-22 to 2025-26.",
};

function count(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

describe("ArchiveLead", () => {
  it("renders the lead and the summary paragraph as one prose block", () => {
    const html = renderToStaticMarkup(<ArchiveLead lead={lead} insight={insight} showHeading={false} />);
    expect(count(html, 'class="cd-archive-lead"')).toBe(1);
    expect(html).toContain('data-testid="school-insight"');
    expect(html).toContain('data-testid="school-insight-sources"');
    expect(html).toContain('class="cd-archive-lead__meta"');
    const leadAt = html.indexOf("Quadfile archives Example College");
    const insightAt = html.indexOf('data-testid="school-insight"');
    const sourcesAt = html.indexOf('data-testid="school-insight-sources"');
    expect(leadAt).toBeGreaterThan(-1);
    expect(insightAt).toBeGreaterThan(leadAt);
    expect(sourcesAt).toBeGreaterThan(insightAt);
  });

  it("renders the lead only when there is no paragraph", () => {
    for (const html of [
      renderToStaticMarkup(<ArchiveLead lead={lead} showHeading={false} />),
      renderToStaticMarkup(<ArchiveLead lead={lead} insight={null} showHeading={false} />),
      renderToStaticMarkup(<ArchiveLead lead={lead} insight={{ paragraph: "  " }} showHeading={false} />),
    ]) {
      expect(html).toContain("Quadfile archives Example College");
      expect(html).not.toContain("school-insight");
    }
  });

  it("renders the paragraph alone inside the lead block when there is no lead", () => {
    const html = renderToStaticMarkup(<ArchiveLead lead={null} insight={insight} />);
    expect(count(html, 'class="cd-archive-lead"')).toBe(1);
    expect(html).toContain('data-testid="school-insight"');
    expect(html).not.toContain("cd-archive-lead__heading");
  });

  it("omits the source line when the summary is blank", () => {
    const html = renderToStaticMarkup(<ArchiveLead lead={lead} insight={{ ...insight, sourceSummary: " " }} />);
    expect(html).toContain('data-testid="school-insight"');
    expect(html).not.toContain("school-insight-sources");
  });

  it("renders nothing with neither a lead nor a paragraph", () => {
    expect(renderToStaticMarkup(<ArchiveLead lead={null} insight={null} />)).toBe("");
  });

  it("still shows the heading for a lead when asked", () => {
    const html = renderToStaticMarkup(<ArchiveLead lead={lead} />);
    expect(html).toContain("Example College Common Data Set</h2>");
  });
});
