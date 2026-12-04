import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ArchiveLead as ArchiveLeadModel } from "@/lib/archive-lead";
import { ArchiveLead } from "./ArchiveLead";

const lead: ArchiveLeadModel = {
  heading: "Example College Common Data Set",
  paragraphs: [[{ type: "text", text: "Quadfile archives Example College's Common Data Set." }]],
  utility: [
    [{ type: "text", text: "Trends: " }, { type: "link", href: "/schools/example/acceptance-rate", text: "acceptance rate" }],
    [{ type: "link", href: "https://www.example.edu/cds", text: "School's own CDS page", external: true }],
    [{ type: "text", text: "What is a " }, { type: "link", href: "/about/common-data-set", text: "Common Data Set" }, { type: "text", text: "?" }],
    [{ type: "text", text: "File date from the server: Oct 1, 2026." }],
    [{ type: "text", text: "New reports by " }, { type: "link", href: "/schools/example/feed.xml", text: "RSS" }],
  ],
};

const insight = {
  paragraph: "Example College admitted 24% of applicants in 2025-26, down from 31% in 2021-22.",
  sourceSummary: "Common Data Set, 2021-22 to 2025-26.",
};

function count(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

describe("ArchiveLead", () => {
  it("puts the summary paragraph and its sources first, then the lead, then one utility line (#631)", () => {
    const html = renderToStaticMarkup(<ArchiveLead lead={lead} insight={insight} showHeading={false} />);
    expect(count(html, 'class="cd-archive-lead"')).toBe(1);
    expect(html).toContain('data-testid="school-insight"');
    expect(html).toContain('data-testid="school-insight-sources"');
    expect(html).toContain('class="cd-archive-lead__meta"');
    const leadAt = html.indexOf("Quadfile archives Example College");
    const insightAt = html.indexOf('data-testid="school-insight"');
    const sourcesAt = html.indexOf('data-testid="school-insight-sources"');
    const utilityAt = html.indexOf('class="cd-archive-lead__utility"');
    expect(insightAt).toBeGreaterThan(-1);
    expect(sourcesAt).toBeGreaterThan(insightAt);
    expect(leadAt).toBeGreaterThan(sourcesAt);
    expect(utilityAt).toBeGreaterThan(leadAt);
    // Prose block: paragraph, sources, one lead sentence, one utility line.
    expect(count(html, "<p")).toBe(4);
  });

  it("puts every utility link on one line, keeping each link and the file date", () => {
    for (const html of [
      renderToStaticMarkup(<ArchiveLead lead={lead} showHeading={false} />),
      renderToStaticMarkup(<ArchiveLead lead={lead} insight={insight} showHeading={false} />),
    ]) {
      expect(count(html, 'class="cd-archive-lead__utility"')).toBe(1);
      const line = html.slice(html.indexOf('class="cd-archive-lead__utility"'), html.indexOf("</p>", html.indexOf('class="cd-archive-lead__utility"')));
      for (const href of ["/schools/example/acceptance-rate", "https://www.example.edu/cds", "/about/common-data-set", "/schools/example/feed.xml"]) {
        expect(line).toContain(`href="${href}"`);
      }
      expect(line).toContain('target="_blank"');
      expect(line).toContain('rel="noopener noreferrer"');
      expect(line).toContain('title="example.edu CDS page"');
      expect(line).toContain("File date from the server: Oct 1, 2026.");
      expect(count(line, 'aria-hidden="true"> · </span>')).toBe(4);
    }
  });

  it("renders no utility line when the lead has none", () => {
    const html = renderToStaticMarkup(<ArchiveLead lead={{ ...lead, utility: [] }} />);
    expect(html).not.toContain("cd-archive-lead__utility");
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
