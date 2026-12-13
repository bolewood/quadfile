import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Nav } from "./Nav";

let mockPathname = "/";

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: () => {}, prefetch: () => {} }),
}));
vi.mock("@/lib/supabase", () => ({ supabase: {} }));

describe("Nav More popover", () => {
  beforeEach(() => {
    mockPathname = "/";
  });

  it("renders a native button trigger and adjacent popover list instead of <details>", () => {
    const html = renderToStaticMarkup(<Nav />);
    expect(html).not.toContain("<details");
    expect(html).not.toContain("<summary");
    expect(html).not.toContain('role="menu"');
    expect(html).not.toContain('role="menuitem"');
    expect(html).not.toContain("aria-haspopup");

    const triggerMatch = /<button([^>]*)>More<\/button><ul([^>]*)>([\s\S]*?)<\/ul>/.exec(html);
    expect(triggerMatch, html).not.toBeNull();
    const [, triggerAttrs, listAttrs, listInner] = triggerMatch!;

    expect(triggerAttrs).toContain('type="button"');
    expect(triggerAttrs).toMatch(/popovertargetaction="toggle"/i);
    expect(triggerAttrs).toContain('aria-expanded="false"');

    const targetMatch = /popovertarget="([^"]+)"/i.exec(triggerAttrs);
    const controlsMatch = /aria-controls="([^"]+)"/.exec(triggerAttrs);
    const idMatch = /id="([^"]+)"/.exec(listAttrs);
    expect(targetMatch?.[1]).toBeTruthy();
    expect(controlsMatch?.[1]).toBe(targetMatch?.[1]);
    expect(idMatch?.[1]).toBe(targetMatch?.[1]);
    expect(listAttrs).toContain('popover="auto"');

    // /browse is the primary Browse link; family destinations come before API/GitHub inside More.
    expect(listInner).not.toContain('href="/browse"');
    expect(listInner).toContain('href="/scholarships"');
    expect(listInner).toContain('href="/early-index"');
    expect(listInner).toContain('href="/schools"');
    expect(listInner).toContain('href="/methodology"');
    expect(listInner).toContain('href="/api"');
    expect(listInner.indexOf('href="/scholarships"')).toBeLessThan(listInner.indexOf('href="/api"'));
    expect(listInner.indexOf('href="/early-index"')).toBeLessThan(listInner.indexOf('href="/api"'));
    expect(listInner.indexOf('href="/schools"')).toBeLessThan(listInner.indexOf('href="/api"'));
    expect(listInner.indexOf('href="/methodology"')).toBeLessThan(listInner.indexOf('href="/api"'));
    expect(listInner.indexOf('href="/api"')).toBeLessThan(listInner.indexOf("GitHub"));
    expect(listInner).toContain('href="/coverage"');
    expect(listInner).toContain('href="/recipes"');
    expect(listInner).toContain('href="/about"');
    expect(listInner).toContain("GitHub");
  });

  it("marks both the More trigger and active submenu link with aria-current='page'", () => {
    mockPathname = "/early-index";
    const html = renderToStaticMarkup(<Nav />);
    expect(html).toContain('class="cd-nav-more" data-active="true"');

    const triggerMatch = /<button([^>]*)>More<\/button>/.exec(html);
    expect(triggerMatch?.[1]).toContain('aria-current="page"');

    const linkMatch = /<a([^>]*)href="\/early-index"([^>]*)>Early Index<\/a>/.exec(html);
    expect(linkMatch).not.toBeNull();
    expect(`${linkMatch![1]} ${linkMatch![2]}`).toContain('aria-current="page"');
  });
});

describe("Nav primary links: Browse · Match · More", () => {
  const browseLink = (html: string) => /<a([^>]*)href="\/browse"([^>]*)>Browse<\/a>/.exec(html);

  it("renders Browse then Match, with API only inside More", () => {
    mockPathname = "/";
    const html = renderToStaticMarkup(<Nav />);
    expect(browseLink(html)).not.toBeNull();
    const browseAt = html.indexOf(">Browse</a>");
    const matchAt = html.indexOf(">Match</a>");
    const moreAt = html.indexOf(">More</button>");
    expect(browseAt).toBeGreaterThan(0);
    expect(matchAt).toBeGreaterThan(browseAt);
    expect(moreAt).toBeGreaterThan(matchAt);
    // API is not a primary link: its only header link sits after the More trigger.
    expect(html.indexOf('href="/api"')).toBeGreaterThan(moreAt);
    expect(html).not.toMatch(/<a[^>]*href="\/schools"[^>]*>Schools<\/a>/);
    expect(html).not.toContain(">Compare<");
    expect(html).not.toContain(">Schools</a>");
  });

  it("has no visible ⌘K INDEX button, but keeps the catalog dialog mounted", () => {
    const html = renderToStaticMarkup(<Nav />);
    expect(html).not.toContain('data-testid="cmdk-trigger"');
    expect(html).not.toContain("INDEX");
    expect(html).toContain('data-testid="cmdk-dialog"');
  });

  it("server-renders the Shortlist link empty, for CSS to show only when <html data-shortlist> is set", () => {
    const html = renderToStaticMarkup(<Nav />);
    const m = /<a([^>]*class="nav-link cd-nav-shortlist"[^>]*)>([\s\S]*?)<\/a>/.exec(html);
    expect(m, html).not.toBeNull();
    expect(m![1]).toContain('href="/browse"');
    expect(m![2]).toMatch(/Shortlist <span class="nums cd-nav-shortlist__n"><\/span>/);
  });

  it.each(["/browse", "/schools", "/schools/bowdoin", "/schools/bowdoin/2024-25"])(
    "keeps Browse lit on %s",
    (path) => {
      mockPathname = path;
      const m = browseLink(renderToStaticMarkup(<Nav />));
      expect(`${m![1]} ${m![2]}`).toContain('aria-current="page"');
    },
  );

  it("does not light Browse on /match", () => {
    mockPathname = "/match";
    const m = browseLink(renderToStaticMarkup(<Nav />));
    expect(`${m![1]} ${m![2]}`).not.toContain('aria-current="page"');
  });
});
