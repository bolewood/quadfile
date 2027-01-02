import { assertEquals } from "jsr:@std/assert";
import {
  DownloadError,
  PermanentError,
  RetentionError,
  TransientError,
} from "../_shared/archive.ts";
import {
  attemptCompletionFailure,
  buildAttemptCompletionParams,
  buildAttemptBudgetExhaustedUpdate,
  hasExceededAttemptBudget,
  isEmptyClaimResult,
  isProcessingError,
  MAX_ATTEMPTS,
  processHeartbeat,
} from "./queue.ts";

Deno.test("isEmptyClaimResult treats null-like composite rows as queue drained", () => {
  if (!isEmptyClaimResult(null)) {
    throw new Error("null should be empty");
  }
  if (!isEmptyClaimResult({ id: null, school_id: null, claimed_at: null })) {
    throw new Error("all-null composite should be empty");
  }
  if (!isEmptyClaimResult([{ id: null, school_id: null, claimed_at: null }])) {
    throw new Error("all-null composite array should be empty");
  }
});

Deno.test("isEmptyClaimResult keeps real claimed rows", () => {
  if (isEmptyClaimResult({
    id: "row-1",
    school_id: "example-school",
    claimed_at: "2026-05-07T00:00:00Z",
  })) {
    throw new Error("real row should not be empty");
  }
});

Deno.test("hasExceededAttemptBudget only short-circuits rows past the retry budget", () => {
  if (hasExceededAttemptBudget({ attempts: MAX_ATTEMPTS })) {
    throw new Error("final allowed attempt should still run");
  }
  if (!hasExceededAttemptBudget({ attempts: MAX_ATTEMPTS + 1 })) {
    throw new Error("attempts past budget should short-circuit");
  }
});

Deno.test("buildAttemptBudgetExhaustedUpdate marks poison rows terminal", () => {
  const update = buildAttemptBudgetExhaustedUpdate(
    { attempts: 2701 },
    "2026-05-07T18:00:00Z",
  );

  if (update.status !== "failed_permanent") {
    throw new Error(`unexpected status ${update.status}`);
  }
  if (update.last_outcome !== "transient") {
    throw new Error(`unexpected last_outcome ${update.last_outcome}`);
  }
  if (update.processed_at !== "2026-05-07T18:00:00Z") {
    throw new Error(`unexpected processed_at ${update.processed_at}`);
  }
  if (!String(update.last_error).includes("reclaimed 2701 times")) {
    throw new Error(`unexpected last_error ${update.last_error}`);
  }
});

Deno.test("buildAttemptCompletionParams records the exact claim lease", () => {
  const params = buildAttemptCompletionParams(
    {
      id: "queue-row-1",
      attempts: 3,
      claimed_at: "2026-07-15T02:00:00Z",
    },
    "failed_permanent",
    "transient",
    "upstream timed out",
    "2026-07-15T02:06:40Z",
  );

  if (params.p_queue_id !== "queue-row-1") {
    throw new Error(`unexpected queue id ${params.p_queue_id}`);
  }
  if (params.p_attempt_number !== 3) {
    throw new Error(`unexpected attempt ${params.p_attempt_number}`);
  }
  if (params.p_claimed_at !== "2026-07-15T02:00:00Z") {
    throw new Error(`unexpected lease ${params.p_claimed_at}`);
  }
  if (params.p_status !== "failed_permanent") {
    throw new Error(`unexpected status ${params.p_status}`);
  }
  if (params.p_last_outcome !== "transient") {
    throw new Error(`unexpected outcome ${params.p_last_outcome}`);
  }
  if (params.p_last_error !== "upstream timed out") {
    throw new Error(`unexpected error ${params.p_last_error}`);
  }
  if (params.p_finished_at !== "2026-07-15T02:06:40Z") {
    throw new Error(`unexpected finish ${params.p_finished_at}`);
  }
});

Deno.test("buildAttemptCompletionParams rejects a missing claim lease", () => {
  let threw = false;
  try {
    buildAttemptCompletionParams(
      { id: "queue-row-1", attempts: 1, claimed_at: null },
      "done",
      "unchanged_verified",
      null,
      "2026-07-15T02:06:40Z",
    );
  } catch (error) {
    threw = error instanceof Error &&
      error.message === "cannot complete archive attempt without a claim lease";
  }
  if (!threw) throw new Error("expected a missing claim lease to be rejected");
});

Deno.test("attemptCompletionFailure exposes RPC errors", () => {
  const failure = attemptCompletionFailure({
    completed: false,
    error: "database unavailable",
  });
  if (failure?.status !== 500) {
    throw new Error(`unexpected status ${failure?.status}`);
  }
  if (failure.error !== "terminal update failed: database unavailable") {
    throw new Error(`unexpected error ${failure.error}`);
  }
});

Deno.test("attemptCompletionFailure exposes stale leases", () => {
  const failure = attemptCompletionFailure({ completed: false, error: null });
  if (failure?.status !== 409) {
    throw new Error(`unexpected status ${failure?.status}`);
  }
  if (failure.error !== "claim lease is no longer current") {
    throw new Error(`unexpected error ${failure.error}`);
  }
});

Deno.test("attemptCompletionFailure accepts an atomic completion", () => {
  const failure = attemptCompletionFailure({ completed: true, error: null });
  if (failure !== null) throw new Error("successful completion was rejected");
});

Deno.test("isProcessingError: the site's answers are not ours", () => {
  for (const error of [
    new PermanentError("resolve no cds found: no anchors", "no_pdfs_found"),
    new PermanentError("resolve refused: HTTP 403", "http_403"),
    new PermanentError("refusal", "http_403", { cause: new DownloadError("reset") }),
    new PermanentError("refusal", "http_403", { cause: new TransientError("resolve transient: HTTP 503") }),
    new DownloadError("HTTP 503 at https://synthetic.example.edu/cds.pdf"),
    new TransientError("resolve transient: HTTP 503"),
  ]) assertEquals(isProcessingError(error), false, error.message);
});

Deno.test("isProcessingError: our faults are ours, whatever class carries them", () => {
  for (const error of [
    new Error("bumpVerified: connection lost"),
    new TypeError("x is undefined"),
    "a thrown string",
    new RetentionError("HTML for 2025-26 is held but not kept"),
    new TransientError("storage upload failed at a/b.pdf: 500"),
    new TransientError("school rules unavailable: HTTP 503"),
    new TransientError("resolve transient: school rules unavailable: HTTP 503"),
    new PermanentError("refusal", "http_403", { cause: new Error("connection lost") }),
  ]) assertEquals(isProcessingError(error), true, String(error));
});

Deno.test("processHeartbeat: every failed tick is an error, a recorded school failure is not", () => {
  const ok = { status: "ok", errorCode: "none" } as const;
  const error = { status: "error", errorCode: "job_failed" } as const;
  assertEquals(processHeartbeat(200, false), ok);
  assertEquals(processHeartbeat(200, true), error);
  assertEquals(processHeartbeat(409, false), error); // stale lease
  assertEquals(processHeartbeat(500, false), error);
});

Deno.test("the processor records failed and stale closures, including the budget stop", async () => {
  // Run the real handler against a fake RPC transport without opening a listener.
  const serve = Deno.serve, fetch = globalThis.fetch;
  const env = { SUPABASE_URL: "https://offline.invalid", SUPABASE_SERVICE_ROLE_KEY: "fiction" };
  const prior = Object.keys(env).map((k) => [k, Deno.env.get(k)] as const);
  let handler!: (req: Request) => Promise<Response>;
  try {
    Deno.serve = ((h: typeof handler) => { handler = h; }) as unknown as typeof Deno.serve;
    for (const [key, value] of Object.entries(env)) Deno.env.set(key, value);
    await import("./index.ts");
    for (const [mode, status, expected] of [
      ["empty", 200, "ok"], ["claim", 500, "error"], ["recorded", 200, "ok"],
      ["completion", 500, "error"], ["stale", 409, "error"],
    ] as const) {
      const beats: string[] = [];
      globalThis.fetch = ((url: string, options: RequestInit) => {
        const fail = () => Response.json({ message: "injected" }, { status: 400 });
        switch (new URL(url).pathname.split("/").pop()) {
          case "claim_archive_queue_row":
            if (mode === "claim") return fail();
            return Response.json(mode === "empty" ? null : {
              id: "row", school_id: "example", claimed_at: "2026-07-01T00:00:00Z", attempts: 4,
            });
          case "complete_archive_queue_attempt":
            return mode === "completion" ? fail() : Response.json(mode !== "stale");
          case "archive_queue":
            return new Response(null, { headers: { "content-range": "*/0" } });
          case "record_pipeline_heartbeat":
            beats.push(JSON.parse(String(options.body)).p_status);
            return Response.json(true);
          default:
            throw new Error("unexpected fetch");
        }
      }) as unknown as typeof fetch;
      const response = await handler(new Request(env.SUPABASE_URL, {
        headers: { Authorization: "Bearer fiction" },
      }));
      assertEquals([response.status, beats], [status, [expected]], mode);
    }
  } finally {
    Deno.serve = serve;
    globalThis.fetch = fetch;
    for (const [k, v] of prior) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
  }
});
