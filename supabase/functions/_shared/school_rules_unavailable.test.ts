import { assert, assertEquals, assertRejects } from "jsr:@std/assert";
import { resolveCdsForSchool } from "./resolve.ts";
import { resolveSchoolCampusRule, resolveSchoolPinnedUrls } from "./schools.ts";

const SCHOOL = "university-of-minnesota-twin-cities";
const FILE = "https://idr.umn.edu/files/cds_2025_2026_ro_0.pdf";

// The school's file answers; one of the two school lists does not.
async function withOutage<T>(broken: string, status: number, run: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    const response = url.endsWith(broken)
      ? new Response("", { status })
      : url.endsWith("schools.yaml")
      ? new Response("schools: []")
      : url.endsWith("school_overrides.yaml")
      ? new Response("overrides: []")
      : new Response("%PDF-1.7", { headers: { "content-type": "application/pdf" } });
    Object.defineProperty(response, "url", { value: url });
    return Promise.resolve(response);
  };
  try {
    return await run();
  } finally {
    globalThis.fetch = real;
  }
}

// 404 too: the file is checked in, so its absence means the guard cannot run.
for (const [broken, status] of [["/schools.yaml", 503], ["school_overrides.yaml", 503], ["school_overrides.yaml", 404]] as const) {
  Deno.test(`school rules: nothing is accepted while ${broken} answers ${status}`, async () => {
    await withOutage(broken, status, async () => {
      const result = await resolveCdsForSchool(FILE, SCHOOL);
      assertEquals(result.kind, "transient");
      await assertRejects(() => resolveSchoolPinnedUrls(SCHOOL), Error, "school rules unavailable");
      await assertRejects(() => resolveSchoolCampusRule(SCHOOL), Error, "school rules unavailable");
    });
  });
}

Deno.test("school rules: a failed read is not cached", async () => {
  await withOutage("school_overrides.yaml", 503, async () => {
    await assertRejects(() => resolveSchoolCampusRule(SCHOOL));
  });
  await withOutage("nothing-is-broken", 503, async () => {
    assertEquals(await resolveSchoolCampusRule(SCHOOL), null);
    assertEquals(await resolveSchoolPinnedUrls(SCHOOL), []);
    assert((await resolveCdsForSchool(FILE, SCHOOL)).kind !== "transient");
  });
});
