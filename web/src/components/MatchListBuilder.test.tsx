import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { rankMatchSchoolsByBand } from "@/lib/list-builder";
import { MatchListBuilder, formatProfileSummary, scoreMixText } from "./MatchListBuilder";

describe("MatchListBuilder", () => {
  it("omits the placebo home state and intended major inputs", () => {
    const html = renderToStaticMarkup(<MatchListBuilder schools={[]} />);

    expect(html).toContain('name="gpa"');
    expect(html).toContain('name="gpaScale"');
    expect(html).toContain('name="sat"');
    expect(html).toContain('name="act"');

    expect(html).not.toContain('name="state"');
    expect(html).not.toContain('name="intendedMajor"');
    expect(html).not.toContain("Student home state");
    expect(html).not.toContain("Intended major");

    const source = readFileSync(
      join(process.cwd(), "src/components/MatchListBuilder.tsx"),
      "utf8",
    );
    expect(source).not.toContain("has_major");
    expect(source).not.toContain("has_state");
  });

  it("explains campus-wide scope and links to positioning methodology", () => {
    const html = renderToStaticMarkup(<MatchListBuilder schools={[]} />);

    expect(html).toContain('href="/methodology/positioning"');
    expect(html).toContain("enrolled first-years");
    expect(html).toMatch(/acceptance rates here are for the whole college\./i);
    expect(html).toContain("Only my saved shortlist");
  });

  it("summarizes entered scores compactly and never invents a missing test", () => {
    expect(formatProfileSummary({ act: 36 })).toEqual(["ACT 36"]);
    expect(formatProfileSummary({ sat: 1420, act: 32, gpa: 3.85, gpaScale: "unweighted_4" })).toEqual([
      "SAT 1420",
      "ACT 32",
      "GPA 3.85 (unweighted 4.0)",
    ]);
    expect(formatProfileSummary(null)).toEqual([]);
  });

  it("describes each admit-rate group's score mix without odds language", () => {
    const base = {
      documentId: "d",
      schoolId: "a",
      schoolName: "A College",
      schoolUrl: "/schools/a",
      cdsYear: "2025-26",
      yearStart: 2025,
      archiveUrl: null,
      ipedsId: null,
      acceptanceRate: 0.05,
      satSubmitRate: 0.6,
      actSubmitRate: null,
      satCompositeP25: 1200,
      satCompositeP50: 1300,
      satCompositeP75: 1400,
      actCompositeP25: null,
      actCompositeP50: null,
      actCompositeP75: null,
      avgHsGpa: null,
      hsGpaSubmitRate: null,
      dataQualityFlag: null,
      state: null,
      control: "public" as const,
      region: "west" as const,
      carnegieBasic: null,
      carnegieBucket: "unknown" as const,
      testPolicySignal: "effective_optional" as const,
    };
    const rows = rankMatchSchoolsByBand({ sat: 1500 }, [
      base,
      { ...base, documentId: "e", schoolId: "b", schoolName: "B College", satCompositeP75: 1550 },
      { ...base, documentId: "f", schoolId: "c", schoolName: "C College", satSubmitRate: 0 },
    ]);
    const text = scoreMixText(rows);
    expect(text).toBe("Your scores: 1 above · 1 within the middle 50% · 1 not comparable");
    expect(text).not.toMatch(/likely|reach|chance|odds/i);
  });

  it("keeps navigation in the page flow instead of pinning an overlay over results", () => {
    const css = readFileSync(join(process.cwd(), "src/app/tokens.css"), "utf8");
    const block = css.match(/\n\.match-band-summary \{[^}]*\}/)?.[0] ?? "";
    expect(block).not.toBe("");
    expect(block).not.toMatch(/position:\s*sticky|position:\s*fixed/);
    // Print shows every filtered college, not the current page.
    expect(css).toMatch(/\.match-print \{\s*display: block !important;/);
  });

  it("keeps menu and filters reachable deep in results without covering focus", () => {
    const css = readFileSync(join(process.cwd(), "src/app/tokens.css"), "utf8");
    const bar = css.match(/\n\.match-bar \{[^}]*\}/)?.[0] ?? "";
    expect(bar).toMatch(/position:\s*sticky/);
    expect(bar).toMatch(/top:\s*0/);
    // Focused content scrolls clear of the bar.
    expect(css).toMatch(/html:has\(\.match-bar\) \{\s*scroll-padding-top:/);
    // The wide sidebar sticks and scrolls on its own when tall.
    const panel = css.match(/\n\.match-builder__panel \{[^}]*\}/)?.[0] ?? "";
    expect(panel).toMatch(/position:\s*sticky/);
    expect(panel).toMatch(/overflow-y:\s*auto/);
    expect(css).not.toMatch(/@media \(max-height: 1120px\)/);
    // Empty group tiles keep full text contrast.
    const empty = css.match(/\n\.match-band-summary__item--empty \{[^}]*\}/)?.[0] ?? "";
    expect(empty).not.toBe("");
    expect(empty).not.toMatch(/opacity/);
    // The bar and export block never print.
    expect(css).toMatch(/\.match-bar,\s*\.match-export \{\s*display: none !important;/);
    const source = readFileSync(join(process.cwd(), "src/components/MatchListBuilder.tsx"), "utf8");
    expect(source).toContain("PRIMARY_NAV_LINKS");
    expect(source).toContain("secondaryNavLinks(");
  });

  it("renders the score form before any scores are saved", () => {
    const html = renderToStaticMarkup(<MatchListBuilder schools={[]} />);
    expect(html).toContain("Compare scores");
    expect(html).not.toMatch(/<form class="match-form"[^>]*hidden/);
    expect(html).not.toContain("match-scores-summary");
  });

  it("uses controlled inputs, Clear scores, and non-destructive shared-code handling", () => {
    const source = readFileSync(
      join(process.cwd(), "src/components/MatchListBuilder.tsx"),
      "utf8",
    );
    expect(source).not.toContain("defaultValue");
    expect(source).toContain("Clear scores");
    expect(source).toContain("match-shared-banner");
    expect(source).toContain("match-undo-banner");
    expect(source).toContain("Reset filters");
  });
});
