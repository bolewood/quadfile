import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/font/local", () => ({
  default: () => ({ variable: "--font-mock" }),
}));
vi.mock("@/components/Nav", () => ({
  Nav: () => <nav data-testid="mock-nav">Nav</nav>,
}));
vi.mock("@/components/Footer", () => ({
  Footer: () => <footer>Footer</footer>,
}));
vi.mock("@/components/PrivateAnalytics", () => ({
  PrivateAnalytics: () => null,
}));

import RootLayout from "./layout";

describe("RootLayout skip link (PRD 051 A3)", () => {
  it("renders a skip-to-content link targeting #main-content before <nav>", () => {
    const html = renderToStaticMarkup(
      <RootLayout>
        <div>Page body</div>
      </RootLayout>,
    );

    const skipPos = html.indexOf('href="#main-content"');
    const navPos = html.indexOf("<nav");
    const mainPos = html.indexOf('<main id="main-content"');

    expect(skipPos).toBeGreaterThan(-1);
    expect(navPos).toBeGreaterThan(skipPos);
    expect(mainPos).toBeGreaterThan(navPos);
    expect(html).toContain(">Skip to main content</a>");
    expect(html).toContain('tabindex="-1"');
  });
});
