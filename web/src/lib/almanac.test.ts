import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { observations, perspectives, ratio } from "./almanac";
import { annualHref, questionTarget, reportedFall, type Observation } from "./annual-links";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Library from "@/components/Library";
import { almanacSchools, showAlmanac } from "./almanac-pilot";

it("keeps the original 26 schools and enables only the reviewed phase-one and phase-two IDs", () => {
  // Written out independently of the switch: any added or removed ID fails here.
  const approved = [
    "bates",
    "brown",
    "colby",
    "providence-college",
    "uf",
    "vanderbilt",
    "case-western-reserve-university",
    "wesleyan-university",
    "unc",
    "nyu",
    "santa-clara-university",
    "rice",
    "washington-university-in-st-louis",
    "harvard",
    "middlebury-college",
    "stanford",
    "duke",
    "georgia-tech",
    "georgetown",
    "upenn",
    "ut-austin",
    "boston-university",
    "university-of-notre-dame",
    "pomona-college",
    "cornell",
    "carnegie-mellon",
  ];
  expect(approved).toHaveLength(26);
  const phaseTwo = [
    "barnard",
    "boston-college",
    "caltech",
    "claremont-mckenna",
    "colgate-university",
    "college-of-the-holy-cross",
    "colorado",
    "columbia",
    "davidson-college",
    "denison-university",
    "depauw-university",
    "franklin-and-marshall-college",
    "grinnell-college",
    "haverford-college",
    "johns-hopkins",
    "lehigh",
    "macalester-college",
    "michigan-state-university",
    "mississippi-state-university",
    "mit",
    "northeastern",
    "northwestern",
    "occidental-college",
    "pitzer-college",
    "purdue",
    "scripps-college",
    "skidmore-college",
    "smith-college",
    "soka-university-of-america",
    "st-lawrence-university",
    "swarthmore",
    "texas-am",
    "trinity-university",
    "uc-davis",
    "uc-irvine",
    "uc-santa-barbara",
    "uchicago",
    "ucla",
    "united-states-air-force-academy",
    "united-states-naval-academy",
    "university-of-illinois-chicago",
    "university-of-mississippi",
    "university-of-oregon",
    "university-of-rochester",
    "uw-madison",
    "wake-forest",
    "washington-and-lee",
    "wellesley-college",
    "williams-college",
    "yale",
  ];
  expect(phaseTwo).toHaveLength(50);
  for (const id of phaseTwo) expect(showAlmanac(id)).toBe(true);
  const additions = [...almanacSchools].filter((id) => !approved.includes(id) && !phaseTwo.includes(id)).sort();
  expect(almanacSchools.size).toBe(26 + 284 + 50);
  expect(additions).toHaveLength(284);
  // Fingerprint of the independently screened IDs, sorted and joined without a trailing newline.
  expect(createHash("sha256").update(additions.join("\n")).digest("hex")).toBe(
    "2a0dc5a8483e511d4122fd91bcd2e2423f28392011ae2da7932166b84f7783e4",
  );
  for (const id of ["tufts", "san-diego-state-university", "bucknell"]) expect(showAlmanac(id)).toBe(true);
  for (const id of approved) expect(showAlmanac(id)).toBe(true);
  for (const id of ["", "Bates", "bates-college", "michigan", "notre-dame", "cmu", "penn", "Stanford", "yale-university", "california-institute-of-technology", "purdue-university", "columbia-college", "university-of-massachusetts-lowell"]) {
    expect(showAlmanac(id)).toBe(false);
  }
});

const digest = "a".repeat(64);
function record(year: number, admitted = 10, topic = "C1"): Observation {
  const field = (value: number) => ({ status: "Reported", value });
  return {
    school: "example",
    id: String(year),
    topic,
    period: "Fall " + year,
    reason: null,
    share: admitted / 100,
    fields: { applied: field(100), admitted: field(admitted), joined: field(100) },
    source: { edition: "2025-26", institution: "Example", source_url: null, source_sha256: "b".repeat(64) },
    path: "/edition/sections/2/questions/0",
    pages: [],
    editionHash: digest,
  };
}
describe("reading a cited report", () => {
  it("scopes ordered targets to the edition, including unnumbered prompts", () => {
    const a = record(2024);
    const b = { ...a, path: "/edition/sections/2/questions/1/answers/0" };
    expect(annualHref(a)).toBe("/schools/example/2025-26#q-2-0-" + digest);
    expect(annualHref(b)).toContain("#q-2-1-");
    expect(annualHref({ ...b, editionHash: "c".repeat(64) })).not.toBe(annualHref(b));
    expect(questionTarget(digest, "/edition/sections/2")).toBeNull();
    expect(annualHref({ ...a, path: null })).toMatch(/#library$/);
  });
  it("renders the calculation and the supplied qualification in a partial report", () => {
    const d = record(2024);
    d.note = "The printed total disagrees with the sum.";
    d.fields.admitted = {
      status: "Calculated",
      value: 10,
      inputs: [
        { label: "Men", value: 3 },
        { label: "Women", value: 7 },
      ],
    };
    const html = renderToStaticMarkup(createElement(Library, { records: [d], annual: true, almanac: true }));
    expect(html).toContain(d.note);
    expect(html).toContain("Calculated · 10");
    expect(html).toContain('id="q-2-0-' + digest + '"');
    expect(html).toContain("<table");
  });
});
describe("entering classes", () => {
  it("never infers fall from edition or silently resolves duplicate periods", () => {
    const a = record(2024);
    expect(reportedFall("2024–25")).toBeNull();
    expect(observations([a], "C1")[0].year).toBe(2024);
    expect(observations([a, { ...a, id: "different" }], "C1")).toEqual([]);
    expect(observations([{ ...a, period: null }], "C1")).toEqual([]);
  });
  it("distinguishes explicit zero, missing enrollment, disputed counts and a held rate", () => {
    const a = record(2024, 0, "C2");
    expect(observations([a], "C2")[0]).toMatchObject({ rate: 0, enrolled: null, yieldRate: null });
    expect(observations([{ ...a, reason: "Conflicting figures" }], "C2")).toEqual([]);
    expect(observations([{ ...record(2024), withhold: ["admit_rate"] }], "C1")).toEqual([]);
    expect(ratio(0, 0)).toBeNull();
    expect(ratio(21, 20)).toBeNull();
  });
  it("uses matching reviewed C1 offers for the ED share", () => {
    const d = record(2024, 5, "C21"),
      all = record(2024);
    const share = (other: Observation) => observations([d, other], "C21")[0].earlyShare;
    expect(share(all)).toBe(0.5);
    for (const change of [
      { period: "Fall 2025" },
      { editionHash: "x" },
      { school: "another" },
      { id: "z" },
      { share: null },
      { withhold: ["admitted"] },
    ]) {
      expect(share({ ...all, ...change })).toBeNull();
    }
  });
  it("keeps historical and adjacent comparisons distinct across gaps", () => {
    const rows = observations(
      [10, 12, 72, 45, 47, 48, 50].map((v, i) => record(2017 + i, v)),
      "C1",
    );
    const p = perspectives(rows);
    expect(p.recent?.map((r) => r.year)).toEqual([2022, 2023]);
    expect(p.span?.map((r) => r.year)).toEqual([2017, 2023]);
    expect(p.unusual?.map((r) => r.year)).toEqual([2018, 2019]);
    expect(perspectives([rows[0], rows[6]])).toMatchObject({ recent: null, unusual: null });
    expect(perspectives(rows.slice(0, 3)).unusual).toBeNull();
  });
});
