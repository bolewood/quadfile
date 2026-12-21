export const SUPABASE_QUERY_TIMEOUT_MS = 4_000;

// postgrest-js retries a failed GET up to three times unless the error is named
// AbortError or carries this code. AbortSignal.timeout() rejects with a
// TimeoutError, which it took for a network blip: one stalled read became four
// (23 seconds). The code marks a spent budget as final; the name and message
// still say it was a timeout. Failures inside the budget (a dropped connection,
// a 503 or 520) pass through untouched, so the SDK still retries those.
function asFinal(error: unknown): unknown {
  const { name, message } = (error ?? {}) as { name?: string; message?: string };
  if (name === "AbortError") return error;
  return Object.assign(new Error(message ?? String(error), { cause: error }), {
    name: name ?? "AbortError",
    code: "ABORT_ERR",
  });
}

export function createTimedFetch(timeoutMs: number) {
  return async function timedFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = init?.signal
      ? AbortSignal.any([init.signal, timeoutSignal])
      : timeoutSignal;
    try {
      return await fetch(input, { ...init, signal });
    } catch (error) {
      throw signal.aborted ? asFinal(error) : error;
    }
  };
}

export const timedFetch = createTimedFetch(SUPABASE_QUERY_TIMEOUT_MS);
