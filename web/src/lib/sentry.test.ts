import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  SENTRY_DENY_URLS,
  SENTRY_DSN,
  SENTRY_IGNORE_ERRORS,
  SENTRY_ORG,
  SENTRY_PRODUCTION_TRACES_SAMPLE_RATE,
  SENTRY_PROJECT,
  SENTRY_READER_SELF_NOISE,
  isHeadlessReaderNoise,
  isJsonLdContextExtensionNoise,
  isStudentScoreKey,
  isSentryVerifyAllowed,
  sentryBeforeSend,
  sentryBeforeSendTransaction,
  sentryBeforeBreadcrumb,
  scrubSensitiveUrl,
  sentryEnabled,
  sentryEnvironment,
  sentryInitOptions,
  sentryRelease,
  sentrySourceMapsEnabled,
  sentryTracesSampleRate,
} from "./sentry";

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("sentry project identity", () => {
  it("defaults the project slug to collegedata-fyi in one config module", () => {
    expect(SENTRY_PROJECT).toBe("collegedata-fyi");
    expect(SENTRY_ORG).toBe("bolewood");
    expect(SENTRY_DSN).toContain("o4510665526673408.ingest.us.sentry.io");
  });
});

describe("sentryEnvironment", () => {
  it("prefers VERCEL_ENV over NODE_ENV so preview is distinct from production", () => {
    expect(
      sentryEnvironment({
        NEXT_PUBLIC_VERCEL_ENV: "preview",
        VERCEL_ENV: "preview",
        NODE_ENV: "production",
      }),
    ).toBe("preview");
    expect(
      sentryEnvironment({
        VERCEL_ENV: "production",
        NODE_ENV: "production",
      }),
    ).toBe("production");
    expect(sentryEnvironment({ NODE_ENV: "development" })).toBe("development");
  });

  it("reads process.env on the no-arg path used by client/server/edge init", () => {
    process.env.NEXT_PUBLIC_VERCEL_ENV = "production";
    process.env.VERCEL_ENV = "production";
    expect(sentryEnvironment()).toBe("production");
    expect(sentryInitOptions().environment).toBe("production");

    process.env.NEXT_PUBLIC_VERCEL_ENV = "preview";
    process.env.VERCEL_ENV = "preview";
    expect(sentryEnvironment()).toBe("preview");
  });
});

describe("sentryRelease", () => {
  it("uses the Vercel git SHA when present", () => {
    expect(
      sentryRelease({
        NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA: "abc1234deadbeef",
      }),
    ).toBe("abc1234deadbeef");
    expect(sentryRelease({})).toBeUndefined();
  });
});

describe("sentryTracesSampleRate", () => {
  it("samples every trace in development and 20% otherwise", () => {
    expect(sentryTracesSampleRate("development")).toBe(1.0);
    expect(sentryTracesSampleRate("production")).toBe(
      SENTRY_PRODUCTION_TRACES_SAMPLE_RATE,
    );
    expect(SENTRY_PRODUCTION_TRACES_SAMPLE_RATE).toBe(0.2);
  });
});

describe("sentrySourceMapsEnabled", () => {
  it("is on only when an auth token is present", () => {
    expect(sentrySourceMapsEnabled("sntrys_example")).toBe(true);
    expect(sentrySourceMapsEnabled(undefined)).toBe(false);
    expect(sentrySourceMapsEnabled("")).toBe(false);
  });
});

describe("isSentryVerifyAllowed", () => {
  it("blocks only Vercel production", () => {
    expect(isSentryVerifyAllowed("production")).toBe(false);
    expect(isSentryVerifyAllowed("preview")).toBe(true);
    expect(isSentryVerifyAllowed("development")).toBe(true);
    expect(isSentryVerifyAllowed(undefined)).toBe(true);
  });
});

describe("sentryInitOptions", () => {
  it("sets environment, release, and sample rate together", () => {
    const options = sentryInitOptions({
      NEXT_PUBLIC_VERCEL_ENV: "production",
      VERCEL_ENV: "production",
      NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA: "deadbeef",
      NODE_ENV: "production",
    });
    expect(options.environment).toBe("production");
    expect(options.release).toBe("deadbeef");
    expect(options.tracesSampleRate).toBe(0.2);
    expect(options.dsn).toBe(SENTRY_DSN);
    expect(options.debug).toBe(false);
    expect(options.ignoreErrors).toBe(SENTRY_IGNORE_ERRORS);
    expect(options.denyUrls).toBe(SENTRY_DENY_URLS);
    expect(options.enabled).toBe(true);
    expect(options.beforeSend).toBe(sentryBeforeSend);
    expect(SENTRY_IGNORE_ERRORS).toContain("Object Not Found Matching Id");
    expect(SENTRY_IGNORE_ERRORS).toContain(SENTRY_READER_SELF_NOISE);
    expect(SENTRY_READER_SELF_NOISE.test("TypeError: Failed to fetch via reader.self")).toBe(true);
    expect(SENTRY_DENY_URLS.some((p) => p.test("/49d0ab2abf43d524/script.js"))).toBe(true);
    expect(SENTRY_DENY_URLS.some((p) => p.test("/_vercel/insights/view"))).toBe(true);
    expect(sentryEnabled({ CI: "true", NODE_ENV: "production" })).toBe(false);
    expect(sentryEnabled({ NODE_ENV: "ci" })).toBe(false);
    expect(sentryBeforeSend({ request: { url: "http://localhost:3000/" } })).toBeNull();
  });
});

describe("client env inlining", () => {
  it("reads Vercel env via static process.env members the bundler can replace", () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "sentry.ts"),
      "utf8",
    );
    expect(source).toContain("process.env.NEXT_PUBLIC_VERCEL_ENV");
    expect(source).toContain("process.env.VERCEL_ENV");
    expect(source).toContain("process.env.NODE_ENV");
    expect(source).toContain("process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA");
    expect(source).toContain("process.env.CI");
  });
});

describe("isJsonLdContextExtensionNoise", () => {
  it("matches the Safari @context scraper TypeError and ignores first-party errors", () => {
    expect(
      isJsonLdContextExtensionNoise(
        "undefined is not an object (evaluating 'r[\"@context\"].toLowerCase')",
      ),
    ).toBe(true);
    expect(
      isJsonLdContextExtensionNoise("TypeError: Cannot read properties of undefined"),
    ).toBe(false);
    expect(isJsonLdContextExtensionNoise(undefined)).toBe(false);
  });
});

describe("isHeadlessReaderNoise", () => {
  it("drops reader.self messages and magicRPC frames, but keeps first-party fetch errors", () => {
    expect(isHeadlessReaderNoise({ exception: { values: [{ value: "Failed to fetch via reader.self" }] } })).toBe(
      true,
    );
    expect(
      sentryBeforeSend({
        exception: { values: [{ value: "Failed to fetch", stacktrace: { frames: [{ function: "magicRPC" }] } }] },
      }),
    ).toBeNull();
    expect(
      sentryBeforeSend({
        exception: { values: [{ value: "Failed to fetch", stacktrace: { frames: [{ function: "loadSchoolFacts" }] } }] },
      }),
    ).not.toBeNull();
  });
});

describe("sentry URL scrubbing", () => {
  it("filters code and q values but keeps other params", () => {
    expect(scrubSensitiveUrl("https://x.test/match?code=abc123&tab=1")).toBe(
      "https://x.test/match?code=[Filtered]&tab=1",
    );
    expect(scrubSensitiveUrl("/api/schools/search?limit=5&q=mit")).toBe(
      "/api/schools/search?limit=5&q=[Filtered]",
    );
    expect(scrubSensitiveUrl("/schools?query=x&decode=y")).toBe("/schools?query=x&decode=y");
  });

  it("scrubs request, breadcrumbs, spans, and transaction name in beforeSend", () => {
    const event = sentryBeforeSend({
      request: { url: "https://x.test/match?code=SECRET", query_string: "code=SECRET&a=1" },
      transaction: "GET /match?code=SECRET",
      breadcrumbs: [{ category: "navigation", data: { to: "/match?code=SECRET", from: "/?q=harvard" } }],
      spans: [{ description: "GET /api/schools/search?q=harvard" }],
    } as never) as unknown as Record<string, any>;
    const json = JSON.stringify(event);
    expect(json).not.toContain("SECRET");
    expect(json).not.toContain("harvard");
    expect(event.request.url).toBe("https://x.test/match?code=[Filtered]");
    expect(event.request.query_string).toBe("code=[Filtered]&a=1");
  });

  it("scrubs transactions and breadcrumbs", () => {
    const tx = sentryBeforeSendTransaction({
      transaction: "/match?code=SECRET",
      request: { url: "https://x.test/match?code=SECRET" },
      contexts: { trace: { data: { "url.full": "https://x.test/match?code=SECRET" } } },
    }) as unknown as Record<string, unknown>;
    expect(JSON.stringify(tx)).not.toContain("SECRET");
    const crumb = sentryBeforeBreadcrumb({
      category: "fetch",
      data: { url: "/api/schools/search?q=mit", status_code: 200 },
    }) as unknown as { data: { url: string; status_code: number } };
    expect(crumb.data.url).toBe("/api/schools/search?q=[Filtered]");
    expect(crumb.data.status_code).toBe(200);
  });
});

describe("sentry scrubbing for /browse discovery (PRD 049)", () => {
  it("filters the schools shortlist and URL fragments", () => {
    expect(scrubSensitiveUrl("https://x.test/browse?schools=mit,reed&view=table")).toBe(
      "https://x.test/browse?schools=[Filtered]&view=table",
    );
    expect(scrubSensitiveUrl("https://x.test/browse#groups=black,pell")).toBe("https://x.test/browse#[Filtered]");
    expect(scrubSensitiveUrl("/browse?schools=mit#major=nursing")).toBe("/browse?schools=[Filtered]#[Filtered]");
    expect(scrubSensitiveUrl('navigated to "/browse#x" from /a#b')).toBe(
      'navigated to "/browse#[Filtered]" from /a#[Filtered]',
    );
  });

  it("leaves a '#' outside a URL alone and is idempotent", () => {
    expect(scrubSensitiveUrl("Error #5 in step a/b#c")).toBe("Error #5 in step a/b#c");
    const once = scrubSensitiveUrl("https://x.test/browse?schools=a#b");
    expect(scrubSensitiveUrl(once)).toBe(once);
    expect(scrubSensitiveUrl("querySelector('div#app') failed at div#app > span")).toBe(
      "querySelector('div#app') failed at div#app > span",
    );
  });

  it("filters hash-only URLs and href/to attributes", () => {
    expect(scrubSensitiveUrl("#groups=black,pell")).toBe("#[Filtered]");
    expect(scrubSensitiveUrl('a[href="#groups=black"]')).toBe('a[href="#[Filtered]"]');
    expect(scrubSensitiveUrl("to: '#groups=black'")).toBe("to: '#[Filtered]'");
    expect(scrubSensitiveUrl("href=#major=nursing")).toBe("href=#[Filtered]");
    const crumb = sentryBeforeBreadcrumb({ category: "navigation", data: { to: "#groups=black,pell", from: "/browse" } }) as unknown as {
      data: { to: string; from: string };
    };
    expect(crumb.data).toEqual({ to: "#[Filtered]", from: "/browse" });
  });

  it("keeps the closing parenthesis of a stack frame", () => {
    expect(scrubSensitiveUrl("at render (https://www.quadfile.org/browse?schools=mit#groups=black)")).toBe(
      "at render (https://www.quadfile.org/browse?schools=[Filtered]#[Filtered])",
    );
    expect(scrubSensitiveUrl("at x (/browse#groups=black:12:3)")).toBe("at x (/browse#[Filtered])");
  });

  it("scrubs message, exception, logentry and culprit", () => {
    const href = "https://www.quadfile.org/browse?schools=harvard,yale#groups=black";
    const event = sentryBeforeSend({
      message: `Failed on ${href}`,
      logentry: { message: `at ${href}`, params: [href] },
      culprit: `render(${href})`,
      exception: {
        values: [
          {
            value: `Cannot load ${href}`,
            stacktrace: { frames: [{ function: "load", abs_path: href, filename: href }] },
          },
        ],
      },
    } as never) as unknown as Record<string, any>;
    const json = JSON.stringify(event);
    expect(json).not.toMatch(/harvard|yale|groups=black/);
    expect(event.culprit).toBe("render(https://www.quadfile.org/browse?schools=[Filtered]#[Filtered])");
    expect(event.exception.values[0].stacktrace.frames[0].function).toBe("load");
  });

  it("removes shortlist and hash from a whole event", () => {
    const event = sentryBeforeSend({
      request: { url: "https://x.test/browse?schools=harvard,yale#groups=black", query_string: "schools=harvard,yale" },
      breadcrumbs: [{ category: "navigation", data: { to: "/browse#groups=black", params: { schools: "harvard" } } }],
    } as never) as unknown as Record<string, any>;
    const json = JSON.stringify(event);
    expect(json).not.toMatch(/harvard|yale|groups=black/);
    expect(event.request.query_string).toBe("schools=[Filtered]");
  });
});

describe("sentry scrub keeps error codes", () => {
  it("does not filter object keys named code or q in extra, contexts, tags, or spans", () => {
    const event = sentryBeforeSend({
      extra: { code: "57014", q: "internal" },
      contexts: { postgrest: { code: "57014" } },
      tags: { code: "ECONNRESET" },
      spans: [{ data: { code: "57014" } }],
    } as never) as unknown as Record<string, any>;
    expect(event.extra).toEqual({ code: "57014", q: "internal" });
    expect(event.contexts).toEqual({ postgrest: { code: "57014" } });
    expect(event.tags).toEqual({ code: "ECONNRESET" });
    expect(event.spans[0].data.code).toBe("57014");
  });

  it("filters request url and query_string in string and pair forms", () => {
    const a = sentryBeforeSend({
      request: { url: "https://x.test/s?q=harvard&code=abc", query_string: "q=harvard&x=1" },
    } as never) as unknown as Record<string, any>;
    expect(a.request.url).toBe("https://x.test/s?q=[Filtered]&code=[Filtered]");
    expect(a.request.query_string).toBe("q=[Filtered]&x=1");
    const b = sentryBeforeSend({
      request: { query_string: [["code", "abc"], ["x", "1"]] },
    } as never) as unknown as Record<string, any>;
    expect(b.request.query_string).toEqual([["code", "[Filtered]"], ["x", "1"]]);
  });

  it("filters breadcrumb data.url and params but not other keys", () => {
    const crumb = sentryBeforeBreadcrumb({
      category: "navigation",
      data: { url: "/match?code=abc", params: { code: "abc", page: "2" }, code: "57014" },
    }) as unknown as { data: Record<string, any> };
    expect(crumb.data.url).toBe("/match?code=[Filtered]");
    expect(crumb.data.params).toEqual({ code: "[Filtered]", page: "2" });
    expect(crumb.data.code).toBe("57014");
  });
});

describe("PRD 046 /api/* scrubbing: no student scores or cookies reach Sentry", () => {
  // Minimal events on purpose: no timestamps, ids or SDK versions that could
  // contain "33" or "3.9" by chance and make the leak check meaningless.
  function apiEvent(path: string) {
    return {
      message: "boom",
      request: {
        url: `https://www.quadfile.org${path}`,
        method: "POST",
        data: { sat: 1420, gpa: 3.9, act: 33 },
        cookies: { session: "cookie-value-xyz" },
        headers: { Cookie: "session=cookie-value-xyz", "content-type": "application/json" },
      },
      extra: { sat: 1420, act: 33, gpa: 3.9, nested: { student_gpa: 3.9, sat_score: 1420 }, kept: "ok" },
      contexts: { debug: { act_composite: 33, hs_gpa: 3.9, note: "fine" } },
    };
  }

  for (const path of ["/api/mcp", "/api/shortlist/positioning-bands"]) {
    it(`drops request body, cookies and score keys on ${path}`, () => {
      const scrubbed = sentryBeforeSend(apiEvent(path) as never) as unknown as Record<string, any>;
      const text = JSON.stringify(scrubbed);
      for (const leaked of ["1420", "33", "3.9", "cookie-value-xyz"]) expect(text).not.toContain(leaked);
      expect(scrubbed.request.data).toBeUndefined();
      expect(scrubbed.request.cookies).toBeUndefined();
      expect(scrubbed.request.headers).toEqual({ "content-type": "application/json" });
      expect(scrubbed.extra).toEqual({ nested: {}, kept: "ok" });
      expect(scrubbed.contexts).toEqual({ debug: { note: "fine" } });
    });
  }

  it("filters score-shaped query params from the URL, query string and breadcrumbs of a refused request", () => {
    const scrubbed = sentryBeforeSendTransaction({
      transaction: "GET /api/shortlist/positioning-bands",
      request: {
        url: "https://www.quadfile.org/api/shortlist/positioning-bands?schools=mit&sat=1420&act_composite=33&gpa=3.9",
        query_string: "schools=mit&sat=1420&student_gpa=3.9",
      },
      breadcrumbs: [{ data: { url: "/api/shortlist/positioning-bands?hs_gpa=3.9", params: [["sat_score", "1420"]] } }],
    } as never) as unknown as Record<string, any>;
    const text = JSON.stringify(scrubbed);
    for (const leaked of ["1420", "33", "3.9"]) expect(text).not.toContain(leaked);
    expect(scrubbed.request.url).toContain("sat=[Filtered]");
    // Non-score params and look-alike names survive.
    expect(scrubSensitiveUrl("/api/compare?view=admissions&saturday=1&action=x")).toBe("/api/compare?view=admissions&saturday=1&action=x");
  });

  // Same names the positioning-bands route refuses (positioning-bands.test.ts).
  it.each(["sat", "SAT", "act", "gpa", "sat_score", "act_composite", "student_sat", "student-gpa", "hs_gpa", "hsgpa", "score", "scores", "psat"])(
    "filters %s from a refused request's URL and query string",
    (name) => {
      const scrubbed = sentryBeforeSendTransaction({
        transaction: "GET /api/shortlist/positioning-bands",
        request: {
          url: `https://www.quadfile.org/api/shortlist/positioning-bands?schools=mit&${name}=1417`,
          query_string: `schools=mit&${name}=1417`,
        },
      } as never) as unknown as Record<string, any>;
      expect(JSON.stringify(scrubbed)).not.toContain("1417");
      expect(scrubbed.request.query_string).toContain(`${name}=[Filtered]`);
    },
  );

  it("recognizes API transactions by name as well as by url", () => {
    const event = { transaction: "POST /api/mcp", request: { data: { sat: 1420 } } };
    const scrubbed = sentryBeforeSendTransaction(event as never) as unknown as Record<string, any>;
    expect(JSON.stringify(scrubbed)).not.toContain("1420");
  });

  it("keeps request data on non-API pages but still drops score keys from extra", () => {
    const event = {
      request: { url: "https://www.quadfile.org/schools/mit", data: { section: "c9" } },
      extra: { gpa: 3.9, page: "c9" },
    };
    const scrubbed = sentryBeforeSend(event as never) as unknown as Record<string, any>;
    expect(scrubbed.request.data).toEqual({ section: "c9" });
    expect(scrubbed.extra).toEqual({ page: "c9" });
  });

  it("leaves keys that only start with the same letters alone", () => {
    const scrubbed = sentryBeforeSend({
      request: { url: "https://www.quadfile.org/api/compare" },
      extra: { action: "compare", saturday: true, gpa_scale: "4.0" },
    } as never) as unknown as Record<string, any>;
    expect(scrubbed.extra).toEqual({ action: "compare", saturday: true });
  });
});

describe("PRD 046 M2 round 2: Sentry leak paths", () => {
  const send = (event: unknown) => sentryBeforeSend(event as never) as unknown as Record<string, any>;
  const sendTx = (event: unknown) => sentryBeforeSendTransaction(event as never) as unknown as Record<string, any>;

  it("matches camelCase and compound score names, and leaves look-alikes", () => {
    for (const key of ["satScore", "actScore", "satComposite", "actComposite", "weighted_gpa", "unweighted_gpa", "cumulative_gpa", "my_sat", "user_gpa", "test_score", "HSGPA"]) {
      expect([key, isStudentScoreKey(key)]).toEqual([key, true]);
    }
    for (const key of ["saturday", "action", "state", "satisfaction", "react", "school_count"]) {
      expect([key, isStudentScoreKey(key)]).toEqual([key, false]);
    }
    const scrubbed = send({
      request: { url: "https://www.quadfile.org/api/compare?satScore=1417&weighted_gpa=4.21" },
      extra: { satScore: 1417, weighted_gpa: 4.21, saturday: true },
    });
    expect(JSON.stringify(scrubbed)).not.toMatch(/1417|4\.21/);
    expect(scrubbed.extra).toEqual({ saturday: true });
  });

  it("filters every parameter outside the positioning-bands allowlist", () => {
    const scrubbed = sendTx({
      transaction: "GET /api/shortlist/positioning-bands",
      request: {
        url: "https://www.quadfile.org/api/shortlist/positioning-bands?schools=mit&my_exam=1417&cd_client=claude",
        query_string: "schools=mit&my_exam=1417&cd_client=claude",
      },
      contexts: { trace: { data: { "http.query": "?schools=mit&my_exam=1417", "url.path": "/api/shortlist/positioning-bands" } } },
    });
    expect(JSON.stringify(scrubbed)).not.toContain("1417");
    expect(scrubbed.request.url).toContain("my_exam=[Filtered]");
    expect(scrubbed.request.url).toContain("cd_client=claude");
    expect(scrubbed.request.query_string).toContain("cd_client=claude");
    // The allowlist only applies to that route: other routes keep their parameters.
    expect(scrubSensitiveUrl("https://www.quadfile.org/api/compare?view=overview&my_exam=1")).toContain("my_exam=1");
  });

  it("filters score params in contexts.trace.data http.query", () => {
    const scrubbed = sendTx({
      transaction: "GET /api/compare",
      contexts: { trace: { data: { "http.query": "?schools=mit&sat=1417" } } },
    });
    expect(JSON.stringify(scrubbed)).not.toContain("1417");
  });

  it("treats an event as an API event when any candidate names /api, not just the first", () => {
    const scrubbed = send({
      transaction: "POST /api/mcp",
      request: { url: "/", data: { sat: 1417 }, cookies: { s: "cookie-value-xyz" } },
    });
    expect(scrubbed.request.data).toBeUndefined();
    expect(scrubbed.request.cookies).toBeUndefined();
  });

  it("normalizes repeated leading slashes and case", () => {
    for (const url of ["//api/mcp", "///API/mcp"]) {
      const scrubbed = send({ request: { url, data: { body: "x" } } });
      expect([url, scrubbed.request.data]).toEqual([url, undefined]);
    }
  });

  it("scrubs a parenthesized value whole, and keeps a stack frame's closing parenthesis", () => {
    expect(scrubSensitiveUrl("/api/compare?sat=(1417)")).toBe("/api/compare?sat=[Filtered]");
    expect(scrubSensitiveUrl("at handler (https://www.quadfile.org/api/compare?sat=1417)")).toBe(
      "at handler (https://www.quadfile.org/api/compare?sat=[Filtered])",
    );
    expect(scrubSensitiveUrl("at f (https://www.quadfile.org/match?q=(abc))")).toBe("at f (https://www.quadfile.org/match?q=[Filtered])");
  });

  it("fails closed below depth 8", () => {
    let deep: Record<string, unknown> = { secret: "deep-value-xyz" };
    for (let i = 0; i < 9; i += 1) deep = { level: deep };
    const scrubbed = send({ request: { url: "https://www.quadfile.org/api/compare" }, extra: deep });
    expect(JSON.stringify(scrubbed)).not.toContain("deep-value-xyz");
    expect(JSON.stringify(scrubbed)).toContain("[Filtered]");
  });

  it("drops score keys from tags and breadcrumb data", () => {
    const scrubbed = send({
      request: { url: "https://www.quadfile.org/api/compare" },
      tags: { satScore: "1417", route: "compare" },
      breadcrumbs: [{ category: "fetch", data: { user_gpa: 3.97, method: "GET" } }],
    });
    expect(JSON.stringify(scrubbed)).not.toMatch(/1417|3\.97/);
    expect(scrubbed.tags).toEqual({ route: "compare" });
    expect(scrubbed.breadcrumbs[0].data).toEqual({ method: "GET" });
    const crumb = sentryBeforeBreadcrumb({ category: "ui", data: { actScore: 34, kept: 1 } } as never) as unknown as Record<string, any>;
    expect(crumb.data).toEqual({ kept: 1 });
  });
});
