import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MatchListBuilder } from "./MatchListBuilder";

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
