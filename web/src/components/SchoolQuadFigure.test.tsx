import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SchoolQuadFigure } from "./SchoolQuadFigure";
import { quadForSchool } from "@/lib/featured-quads";

describe("SchoolQuadFigure", () => {
  it("renders a WebP + JPEG picture at 960x640 with full attribution", () => {
    const quad = quadForSchool("colorado-college")!;
    const html = renderToStaticMarkup(<SchoolQuadFigure quad={quad} />);
    expect(html).toContain(`<source srcSet="${quad.webpSrc}" type="image/webp"/>`);
    expect(html).toContain(`src="${quad.jpgSrc}"`);
    expect(html).toContain('width="960"');
    expect(html).toContain('height="640"');
    expect(html).toContain('fetchPriority="high"');
    expect(html).toContain(`alt="${quad.alt}"`);
    expect(html).toContain(quad.placeName);
    expect(html).toContain(`Photo: ${quad.author}`);
    expect(html).toContain(
      `<a href="${quad.licenseUrl}" target="_blank" rel="noopener noreferrer">${quad.license}</a>`,
    );
    expect(html).toContain(
      `<a href="${quad.commonsUrl}" target="_blank" rel="noopener noreferrer">Wikimedia Commons</a>`,
    );
  });

  it("prints Public Domain without a license link and does not repeat Wikimedia Commons", () => {
    const quad = quadForSchool("goshen-college")!;
    const html = renderToStaticMarkup(<SchoolQuadFigure quad={quad} />);
    expect(html).toContain("Public Domain");
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).not.toContain("Photo:");
    expect(html.match(/Wikimedia Commons/g)).toHaveLength(1);
    const text = html.replace(/<[^>]+>/g, "");
    expect(text).toBe("The campus gate and quad Public Domain · Wikimedia Commons");
  });

  it("does not add a second Photo prefix to a credit that already reads Photo by, and keeps the whole attribution", () => {
    const quad = quadForSchool("cornell")!;
    expect(quad.author).toMatch(/^Photo by /);
    const html = renderToStaticMarkup(<SchoolQuadFigure quad={quad} />);
    expect(html).not.toContain("Photo: Photo by");
    const text = html.replace(/<[^>]+>/g, "");
    expect(text).toContain(`${quad.author} · ${quad.license} · Wikimedia Commons`);
    expect(html).toContain(
      `<a href="${quad.licenseUrl}" target="_blank" rel="noopener noreferrer">${quad.license}</a>`,
    );
    expect(html).toContain(
      `<a href="${quad.commonsUrl}" target="_blank" rel="noopener noreferrer">Wikimedia Commons</a>`,
    );
  });
});
