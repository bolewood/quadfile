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

  it("keeps the question stable across reversals and compares offers if enrollment is missing", () => {
    const start = c1(2023, 50);
    const end = c1(2025, 51);
    const lead = () => opening([start, end]).split("al-trio")[0];
    const rising = lead();
    expect(rising).toContain("1 more first-year");
    end.fields.enrolled = reported(49);
    expect(lead().split("</h2>")[0]).toBe(rising.split("</h2>")[0]);
    expect(lead()).toContain("1 fewer first-year");
    end.fields.enrolled = reported(50);
    expect(lead()).toContain("the same number of first-years");
    end.fields.enrolled = reported(null);
    expect(lead()).toMatch(/<h2>[^<]*offer/i);
    expect(lead()).not.toMatch(/fewer first-year/);
  });

  it("distinguishes the opening from the chapter in a single-fall heading list", () => {
    const html = renderToStaticMarkup(
      createElement(Almanac, { records: [c1(2020), i3(2020)], links: null, admissions: null }),
    );
    const headings = Array.from(html.matchAll(/<h2>(.*?)<\/h2>/g), ([, value]) => text(value).trim());
    expect(headings.length).toBeGreaterThan(2);
    expect(new Set(headings).size).toBe(headings.length);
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
    expect(html).toMatch(/<h2>[^<]*undergraduate class/i);
    expect(html).toContain('href="/schools/example/2024-25#q-2-0-' + digest + '">30 of 40</a>');
    expect(html).toContain("75.0%");
    expect(notes(html)).toBe(1);
    expect(html).toContain('href="/schools/example/2025-26"');
    expect(html).not.toMatch(/fall\s*(<!-- -->)?\s*2025/i);
  });

  it("pairs each class-size range with its own count in reading order", () => {
    const row = i3(2025);
    row.fields["30-39"] = reported(null);
    row.fields["50-99"] = reported(1);
    const html = opening([row]);
    expect(html).toContain('class="al-bins" aria-hidden="true"');
    expect(html).toContain("<li>10 to 19 students per section. 20 sections.</li>");
    expect(html).toContain("<li>30 to 39 students per section. Count unavailable.</li>");
    expect(html).toContain("<li>50 to 99 students per section. 1 section.</li>");
    expect(html).toContain("<li>100 or more students per section. 0 sections.</li>");
  });

  it("keeps a reported zero and skips a missing or held section count", () => {
    const zero = i3(2023);
    zero.fields["2-9"] = zero.fields["10-19"] = reported(0);
    zero.fields["20-29"] = reported(35);
    zero.share = 0;
    const missing = i3(2024);
    missing.fields["10-19"] = reported(null);
    const held = { ...i3(2025), withhold: ["total"] };
    const html = opening([zero, missing, held]);
    expect(html).toContain('href="/schools/example/2023-24#q-2-0-' + digest + '">0 of 40</a>');
    expect(html).toContain("0.0%");
    expect(opening([missing, held])).not.toContain("al-bins");
  });

  it("keeps the last year button focusable while announcing the end of the series", () => {
    const html = renderToStaticMarkup(
      createElement(Almanac, { records: [c1(2020), c1(2021)], links: null, admissions: null }),
    );
    const later = html.match(/<button[^>]*aria-label="Later fall[^>]*>/)?.[0];
    expect(later).toContain('aria-disabled="true"');
    expect(later).not.toMatch(/\sdisabled[ =>]/);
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

describe("Almanac chapter answers", () => {
  function lead(records: Observation[], id: string) {
    const html = renderToStaticMarkup(createElement(Almanac, { records, links: null, admissions: null }));
    return html.split('id="' + id + '">')[1].split("</p>")[0];
  }
  const early = (year: number) =>
    record(year, { applied: reported(80), admitted: reported(20) }, "C21", {
      id: "C1" + year, share: 0.25, path: "/edition/sections/2/questions/20",
    });

  it("links early and overall offers separately and falls back to applicants without matching offers", () => {
    const records = [early(2023), early(2024)];
    const matched = lead([...records, c1(2024)], "early-decision");
    expect(matched).toContain('2024-25#q-2-20-' + digest + '">20</a>');
    expect(matched).toContain('2024-25#q-2-0-' + digest + '">100</a>');
    expect(matched).toContain("20.0%");
    const held = lead([...records, c1(2023), { ...c1(2024), withhold: ["admitted"] }], "early-decision");
    expect(held).toContain('2024-25#q-2-20-' + digest + '">80</a>');
    expect(held).toContain("25.0%");
    expect(held).not.toContain("100");
    expect(held).not.toMatch(/<h2>[^<]*share/i);
  });

  it("uses joiners for the wait list, including a single fall with no admissions", () => {
    const wait = record(2022, { offered: reported(500), joined: reported(120), admitted: reported(0) }, "C2", { share: 0 });
    const held = { ...wait, period: "Fall 2023", share: null, reason: "Under review" };
    const html = lead([wait, held], "wait-list");
    expect(html).toContain('2022-23#q-2-0-' + digest + '">0 of 120</a>');
    expect(html).toContain("0.0%");
    expect(html).not.toContain("500");
    expect(lead([held], "wait-list")).not.toContain("0.0%");
  });
});
