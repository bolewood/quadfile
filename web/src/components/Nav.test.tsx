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

    // PRD 049: Compare (/browse) left More; /browse is the primary Schools link.
    expect(listInner).not.toContain('href="/browse"');
    expect(listInner).toContain('href="/early-index"');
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

describe("Nav primary Schools link (PRD 049)", () => {
  const schoolsLink = (html: string) => /<a([^>]*)href="\/browse"([^>]*)>Schools<\/a>/.exec(html);

  it("points Schools at /browse and no longer links /schools from the header", () => {
    mockPathname = "/";
    const html = renderToStaticMarkup(<Nav />);
    expect(schoolsLink(html)).not.toBeNull();
    expect(html).not.toMatch(/<a[^>]*href="\/schools"[^>]*>Schools<\/a>/);
    expect(html).not.toContain(">Compare<");
  });

  it.each(["/browse", "/schools", "/schools/bowdoin", "/schools/bowdoin/2024-25"])(
    "keeps Schools lit on %s",
    (path) => {
      mockPathname = path;
      const m = schoolsLink(renderToStaticMarkup(<Nav />));
      expect(`${m![1]} ${m![2]}`).toContain('aria-current="page"');
    },
  );

  it("does not light Schools on /match", () => {
    mockPathname = "/match";
    const m = schoolsLink(renderToStaticMarkup(<Nav />));
    expect(`${m![1]} ${m![2]}`).not.toContain('aria-current="page"');
  });
});
