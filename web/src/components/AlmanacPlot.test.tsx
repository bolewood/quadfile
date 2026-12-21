import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import raw from "@/data/cds-history.json";
import { absence, fallAbsence, observations, spans, type Metric, type Topic } from "@/lib/almanac";
import type { Observation } from "@/lib/annual-links";
import Library from "./Library";
import { Plot } from "./AlmanacPlot";

const digest = "a".repeat(64);
type Fields = Observation["fields"];
function record(year: number, fields: Fields, topic = "C1", extra: Partial<Observation> = {}): Observation {
  return {
    school: "example",
    id: String(year),
    topic,
    period: "Fall " + year,
    reason: null,
    share: 0.1,
    fields,
    source: { edition: year + "-" + String(year + 1).slice(2), institution: "Example", source_url: null, source_sha256: "b".repeat(64) },
    path: "/edition/sections/2/questions/0",
    pages: [],
    editionHash: digest,
    ...extra,
  };
}
const reported = (value: number | null, status = "Reported") => ({ value, status });
const c1 = (year: number, enrolled: number | null = 50, extra: Partial<Observation> = {}) =>
  record(year, { applied: reported(1000), admitted: reported(100), enrolled: reported(enrolled) }, "C1", extra);

function draw(records: Observation[], keys: Metric[], topic: Topic = "C1", bars = false) {
  const points = observations(records, topic);
  return renderToStaticMarkup(
    createElement(Plot, { points, keys, bars, why: (yr: number, k: Metric) => absence(records, topic, yr, k) }),
  );
}
const bands = (html: string) => html.match(/class="al-gap"/g)?.length ?? 0;

describe("absent observations in a plot", () => {
  it("leaves a complete control unshaded and uncaptioned", () => {
    const html = draw([2019, 2020, 2021].map((y) => c1(y)), ["rate"]);
    expect(bands(html)).toBe(0);
    expect(html).not.toContain("al-absent");
  });

  it("shades an absent fall, names it, and never draws a line across it", () => {
    const records = [2018, 2019, 2021, 2022].map((y) => c1(y));
    const html = draw(records, ["rate"]);
    expect(bands(html)).toBe(1);
    expect(html).toContain("No reviewed figure for fall 2020.");
    // The 2021 segment starts a new subpath instead of joining 2019.
    const d = html.match(/ d="([^"]+)"/)![1];
    expect(d.match(/M/g)).toHaveLength(2);
  });

  it("keeps a reported zero as a mark, not a gap", () => {
    const zero = (y: number, admitted: number) =>
      record(y, { joined: reported(200), admitted: reported(admitted) }, "C2", { share: admitted / 200 });
    const html = draw([zero(2019, 0), zero(2020, 10), zero(2021, 0)], ["rate"], "C2");
    expect(bands(html)).toBe(0);
    expect(html.match(/<circle/g)).toHaveLength(3);
    // Zero bars render as a mark at the baseline, never as an empty column.
    const bar = draw([zero(2019, 0), zero(2020, 10), zero(2021, 0)], ["admitted"], "C2", true);
    expect(bands(bar)).toBe(0);
    expect(bar.match(/<circle/g)).toHaveLength(2);
  });

  it("lists a partially reported fall by measure without shading what is present", () => {
    const records = [c1(2019), c1(2020, null), c1(2021, null, { fields: { applied: reported(1000), admitted: reported(100), enrolled: reported(null, "Conflict") } })];
    const html = draw(records, ["applied", "enrolled"]);
    expect(bands(html)).toBe(0);
    expect(html).toContain("Enrolled · No reviewed figure for fall 2020. Counts disagree for fall 2021.");
  });

  it("shades a single-measure series where only that measure is missing", () => {
    const records = [c1(2019), c1(2020, null), c1(2021)];
    const html = draw(records, ["yieldRate"]);
    expect(bands(html)).toBe(1);
    expect(html).toContain("No reviewed figure for fall 2020.");
  });

  it("says so when every observation is missing", () => {
    const html = draw([c1(2019, null), c1(2020, null)], ["enrolled"]);
    expect(html).toContain("There are no comparable counts for this measure.");
  });

  it("names a withheld value without revealing it", () => {
    const held = c1(2020, 77, { withhold: ["enrolled"] });
    const html = draw([c1(2019), held, c1(2021)], ["yieldRate"]);
    expect(html).toContain("Withheld for fall 2020.");
    expect(html).not.toContain("77");
  });
});

describe("why a figure is absent", () => {
  it("does not call duplicate reports a disagreement", () => {
    const a = c1(2020),
      b = { ...c1(2020), id: "other" };
    expect(absence([a, b], "C1", 2020, "rate")).toBe("incomparable");
  });
  it("only calls a measure withheld when the hold covers that measure", () => {
    const d = c1(2020, null, { withhold: ["offered"] });
    expect(absence([d], "C1", 2020, "enrolled")).toBe("unreviewed");
    expect(absence([c1(2020, null, { withhold: ["enrolled"] })], "C1", 2020, "enrolled")).toBe("withheld");
  });
  it("reads the Bates C21 hold from its own counts", () => {
    const d = record(
      2024,
      { applied: reported(800), admitted: reported(300) },
      "C21",
      { share: null, reason: "Two reports disagree.", withhold: ["ed_applicants", "ed_admitted"] },
    );
    expect(absence([d], "C21", 2024, "rate")).toBe("withheld");
    expect(absence([{ ...d, withhold: undefined }], "C21", 2024, "rate")).toBe("incomparable");
  });
  it("reads Withheld when every report for the fall holds the measure, never a disagreement", () => {
    // The real Bates shape: two editions both name fall 2024 and both hold the ED counts.
    const hold = (id: string) =>
      record(2024, { applied: reported(800), admitted: reported(300) }, "C21", {
        id,
        share: null,
        reason: "Two reports disagree.",
        withhold: ["ed_applicants", "ed_admitted"],
      });
    expect(fallAbsence([hold("a"), hold("b")], "C21", 2024)).toBe("withheld");
    // One unheld duplicate is not a hold and not a conflict.
    expect(fallAbsence([hold("a"), { ...hold("b"), withhold: undefined }], "C21", 2024)).toBe("incomparable");
  });
  it("explains a missing fall with the chapter's own operands", () => {
    const c2 = (fields: Fields, extra: Partial<Observation> = {}) => record(2020, fields, "C2", extra);
    expect(fallAbsence([c2({ joined: reported(null, "Conflict"), admitted: reported(4) })], "C2", 2020)).toBe("disputed");
    // A hold on C1's applicants is unrelated to the wait-list rate.
    expect(fallAbsence([c2({ joined: reported(null), admitted: reported(4) }, { withhold: ["applicants"] })], "C2", 2020)).toBe("unreviewed");
    const i3 = record(2020, { "2-9": reported(10), "10-19": reported(5), total: reported(null, "Conflict") }, "I3");
    expect(fallAbsence([i3], "I3", 2020)).toBe("disputed");
    // An enrollment conflict does not explain a missing C1 acceptance rate.
    const c1Gap = c1(2020, null, { fields: { applied: reported(null), admitted: reported(100), enrolled: reported(null, "Conflict") } });
    expect(fallAbsence([c1Gap], "C1", 2020)).toBe("unreviewed");
  });
  it("names each measure when an empty fall's measures are missing for different reasons", () => {
    const gap = c1(2020, null, {
      fields: { applied: reported(1000), admitted: reported(100), enrolled: reported(null, "Conflict") },
      withhold: ["applicants"],
    });
    const records = [c1(2019), gap, c1(2021)];
    const html = renderToStaticMarkup(
      createElement(Plot, {
        points: observations(records, "C1"),
        keys: ["applied", "enrolled"],
        why: (yr: number, k: Metric) => absence(records, "C1", yr, k),
      }),
    );
    expect(html).toContain("Applicants: withheld, Enrolled: counts disagree for fall 2020.");
  });
  it("formats runs of falls", () => {
    expect(spans([2005, 2006, 2007, 2009])).toBe("2005–2007 and 2009");
    expect(spans([2021])).toBe("2021");
  });
});

describe("returning from an annual response", () => {
  it("links back to the chapter and the same fall, or the chapter alone when the fall is not in the series", () => {
    const point = c1(2024);
    const html = renderToStaticMarkup(createElement(Library, { records: [point], annual: true, almanac: true }));
    expect(html).toContain('href="/schools/example#admissions-trends/2024"');
    const held = { ...point, share: null, reason: "Held." };
    const other = renderToStaticMarkup(createElement(Library, { records: [held], annual: true, almanac: true }));
    expect(other).toContain('href="/schools/example#admissions-trends"');
    expect(other).not.toContain("Compare fall 2024");
  });
});

describe("Brown 2020–2025 as a portability control", () => {
  type Filing = { year: string; edition: string; pdf: string; topics: Omit<Observation, "school" | "id" | "source" | "editionHash">[] };
  const brown = (raw as unknown as Record<string, Record<string, Filing>>).brown;
  const records = Object.entries(brown).flatMap(([id, f]) =>
    f.topics.map((t) => ({
      ...t,
      school: "brown",
      id,
      editionHash: f.edition,
      source: { edition: f.year, institution: "Brown", source_url: null, source_sha256: f.pdf },
    })),
  ) as Observation[];
  it("renders the reviewed series without inventing gaps at the edges", () => {
    for (const [topic, key] of [["C1", "rate"], ["C21", "rate"], ["I3", "rate"]] as [Topic, Metric][]) {
      const points = observations(records, topic);
      expect(points.length).toBeGreaterThan(1);
      const html = draw(records, [key], topic);
      // Fall 2024 and 2025 have no C21 reading, but they lie past the last point.
      expect(bands(html)).toBe(0);
    }
  });
});
