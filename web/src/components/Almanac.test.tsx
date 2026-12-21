import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { absences } from "@/lib/almanac";
import type { Observation } from "@/lib/annual-links";
import { Almanac } from "./Almanac";

const digest = "a".repeat(64);
const edition = (year: number) => year + "-" + String(year + 1).slice(2);
function record(year: number, fields: Observation["fields"], topic = "C1", extra: Partial<Observation> = {}): Observation {
  return {
    school: "example",
    id: topic + year,
    topic,
    period: "Fall " + year,
    reason: null,
    share: 0.1,
    fields,
    source: { edition: edition(year), institution: "Example", source_url: null, source_sha256: "b".repeat(64) },
    path: "/edition/sections/2/questions/0",
    pages: [],
    editionHash: digest,
    ...extra,
  };
}
const reported = (value: number | null) => ({ value, status: "Reported" });
const c1 = (year: number, enrolled: number | null = 50) =>
  record(year, { applied: reported(1000 + year), admitted: reported(100), enrolled: reported(enrolled) });
const i3 = (year: number) =>
  record(
    year,
    Object.fromEntries(
      [["2-9", 10], ["10-19", 20], ["20-29", 5], ["30-39", 3], ["40-49", 1], ["50-99", 1], ["100+", 0], ["total", 40]].map(
        ([k, v]) => [k, reported(v as number)],
      ),
    ),
    "I3",
    { share: 0.75 },
  );

function opening(records: Observation[], latestEdition?: string | null) {
  const html = renderToStaticMarkup(createElement(Almanac, { records, latestEdition, links: null, admissions: null }));
  const start = html.indexOf('id="library"');
  return html.slice(start, html.indexOf("</section>", start));
}
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ");
const notes = (html: string) => html.match(/role="note"/g)?.length ?? 0;

describe("Almanac opening and newer reports", () => {
  it("names the shown fall and links a newer report by its plain year URL, never inferring its fall", () => {
    const html = opening([2019, 2020, 2021, 2022].map((y) => c1(y)), "2025-26");
    expect(notes(html)).toBe(1);
    expect(html).toContain('href="/schools/example/2025-26"');
    expect(html).not.toContain("/schools/example/2025-26#");
    expect(html).toMatch(/Fall (<!-- -->)?2022/);
    expect(html).not.toMatch(/fall\s*(<!-- -->)?\s*2025/i);
    // The note sits with the figures it qualifies, before the counts.
    expect(html.indexOf('role="note"')).toBeLessThan(html.indexOf("al-trio"));
  });

  it("adds no note when the shown counts come from the newest report", () => {
    expect(notes(opening([2023, 2024, 2025].map((y) => c1(y)), "2025-26"))).toBe(0);
  });

  it("makes no claim about currency without a parsed report year", () => {
    for (const latest of [undefined, null, "unknown", "2025-27", "2025"]) {
      expect(notes(opening([c1(2020)], latest))).toBe(0);
    }
  });

  it("names a single stale fall once, draws no trend, and keeps the counts close", () => {
    const html = opening([c1(2020), i3(2025)], "2025-26");
    const admissions = html.slice(0, html.indexOf("Inside the classroom"));
    expect(text(admissions).match(/2020/g)).toHaveLength(1);
    expect(admissions).toContain('href="/schools/example/2020-21#');
    expect(admissions).not.toContain("<svg");
    expect(admissions).not.toMatch(/ (more|fewer) /);
    expect(notes(admissions)).toBe(1);
    // Heading, one note, then the counts: no other paragraph in between.
    const between = admissions.slice(admissions.indexOf("</h2>"), admissions.indexOf("al-trio"));
    expect(between.match(/<p/g)).toHaveLength(1);
  });

  it("names a single current fall in its label", () => {
    const html = opening([c1(2025)], "2025-26");
    expect(text(html)).toMatch(/Fall 2025/);
    expect(notes(html)).toBe(0);
    expect(html).not.toContain("<svg");
  });

  it("keeps a missing latest count unlinked and says why", () => {
    const html = opening([c1(2023), c1(2024), c1(2025, null)], "2025-26");
    expect(html).toContain("<strong>—</strong>");
    expect(html).toContain(absences.unreviewed);
  });

  it("explains a newer report from its own reviewed period, not its label", () => {
    const held = record(2025, { applied: reported(9), admitted: reported(1) }, "C1", {
      share: null,
      reason: "Two classes are mixed in this answer.",
      source: { edition: "2025-26", institution: "Example", source_url: null, source_sha256: "c".repeat(64) },
    });
    const plain = opening([c1(2023), c1(2024)], "2025-26");
    const reasoned = opening([c1(2023), c1(2024), held], "2025-26");
    expect(notes(reasoned)).toBe(1);
    expect(reasoned).not.toEqual(plain);
  });

  it("still opens with class size when no entering class is reviewed", () => {
    const html = opening([i3(2024)], "2025-26");
    expect(html).toContain("How small is");
    expect(notes(html)).toBe(1);
    expect(html).toContain('href="/schools/example/2025-26"');
    expect(html).not.toMatch(/fall\s*(<!-- -->)?\s*2025/i);
  });

  it("does not call older falls recent in the admissions chapter when a newer report exists", () => {
    const render = (latest: string) =>
      renderToStaticMarkup(
        createElement(Almanac, { records: [2019, 2020, 2021, 2022].map((y) => c1(y)), latestEdition: latest, links: null, admissions: null }),
      );
    expect(render("2022-23")).toContain(">Recently<");
    expect(render("2025-26")).not.toContain(">Recently<");
  });

  it("does not call older class-size falls recent when a newer report exists", () => {
    const render = (latest: string) =>
      renderToStaticMarkup(
        createElement(Almanac, { records: [2019, 2020, 2021, 2022].map(i3), latestEdition: latest, links: null, admissions: null }),
      );
    // perspectives() pairs the last two falls as recent only when they are consecutive.
    expect(render("2022-23")).toContain(">Recently<");
    expect(render("2025-26")).not.toContain(">Recently<");
  });
});
