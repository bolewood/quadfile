import { assert, assertEquals, assertFalse } from "jsr:@std/assert";
import { parse as parseYaml } from "jsr:@std/yaml";
import { namesOtherCampus, resolveCdsForSchool } from "./resolve.ts";
import { campusRule, type SchoolOverride } from "./schools.ts";

const FILES = "https://idr.umn.edu/sites/idr.umn.edu/files";
const RO = `${FILES}/cds_2025_2026_ro_0.pdf`;
const TC = `${FILES}/cds_2025_2026_tc_0.pdf`;
const PAGE = "https://idr.umn.edu/institutional-metrics-compliance-reporting/common-data-set";

// The checked-in entry, not a copy of it.
async function umnRule() {
  const yaml = await Deno.readTextFile(new URL("../../../tools/finder/school_overrides.yaml", import.meta.url));
  const overrides = (parseYaml(yaml) as { overrides: SchoolOverride[] }).overrides;
  const rule = campusRule(overrides.find((o) => o.school_id === "university-of-minnesota-twin-cities"));
  assert(rule, "UMN has no campus_tokens rule");
  return rule;
}

async function withPages<T>(body: string, run: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    const response = url === PAGE
      ? new Response(body, { headers: { "content-type": "text/html" } })
      : new Response("", { status: 404 });
    // A constructed Response has no url, which the resolver treats as unsafe.
    Object.defineProperty(response, "url", { value: url });
    return Promise.resolve(response);
  };
  try {
    return await run();
  } finally {
    globalThis.fetch = real;
  }
}

const link = (url: string) => `<a href="${url}">Common Data Set 2025-26</a>`;

Deno.test("campus guard: whole tokens decide, from the URL or the file name", async () => {
  const rule = await umnRule();
  assert(namesOtherCampus(RO, "cds_2025_2026_ro_0.pdf", rule));
  assertFalse(namesOtherCampus(TC, "cds_2025_2026_tc_0.pdf", rule));
  assert(namesOtherCampus("https://morris.umn.edu/cds.pdf", "cds.pdf", rule));
  assert(namesOtherCampus(`${FILES}/x`, "CDS%20Duluth%202025.pdf", rule));
  // "ro" inside a longer word is not the token, and a file naming no campus is kept.
  assertFalse(namesOtherCampus(`${FILES}/enrollment-profile.pdf`, "enrollment-profile.pdf", rule));
});

Deno.test("campus guard: the Twin Cities file wins the year the Rochester link came first", async () => {
  const rule = await umnRule();
  const page = link(RO) + link(TC);
  const unguarded = await withPages(page, () => resolveCdsForSchool(PAGE, "x", null));
  assert(unguarded.kind === "resolved");
  assertEquals(unguarded.docs.map((d) => d.url), [RO]); // #706
  const guarded = await withPages(page, () => resolveCdsForSchool(PAGE, "x", rule));
  assert(guarded.kind === "resolved");
  assertEquals(guarded.docs.map((d) => d.url), [TC]);
});

Deno.test("campus guard: a page with only another campus's files resolves nothing", async () => {
  const rule = await umnRule();
  const onlyRo = await withPages(link(RO), () => resolveCdsForSchool(PAGE, "x", rule));
  assertEquals(onlyRo.kind, "no_cds_found");
  const directRo = await withPages("", () => resolveCdsForSchool(RO, "x", rule));
  assertEquals(directRo.kind, "no_cds_found");
});

// Production passes no rule (archive.ts, discover): the school's checked-in
// entry has to be found through the real loader.
Deno.test("campus guard: with no rule passed, the school_overrides.yaml entry applies", async () => {
  const read = (name: string) => Deno.readTextFile(new URL(`../../../tools/finder/${name}`, import.meta.url));
  const files: Record<string, [string, string]> = {
    "school_overrides.yaml": [await read("school_overrides.yaml"), "text/yaml"],
    "schools.yaml": [await read("schools.yaml"), "text/yaml"],
    "common-data-set": [link(RO) + link(TC), "text/html"],
  };
  const real = globalThis.fetch;
  globalThis.fetch = (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    const file = url === PAGE || url.endsWith(".yaml") ? files[url.split("/").pop()!] : undefined;
    const response = file
      ? new Response(file[0], { headers: { "content-type": file[1] } })
      : new Response("", { status: 404 });
    Object.defineProperty(response, "url", { value: url });
    return Promise.resolve(response);
  };
  try {
    const result = await resolveCdsForSchool(PAGE, "university-of-minnesota-twin-cities");
    assert(result.kind === "resolved");
    assertEquals(result.docs.map((d) => d.url), [TC]);
  } finally {
    globalThis.fetch = real;
  }
});
