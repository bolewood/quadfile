/** Budget for one attempt. Healthy reads can take 2 to 4 seconds. */
export const SUPABASE_QUERY_TIMEOUT_MS = 4_000;
/** Added to that for the single follow-up, so a read ends within 5.5 seconds. */
export const SUPABASE_FOLLOWUP_TIMEOUT_MS = 1_500;

const RETRY_DELAY_MS = 1_000;

// Fetch can reject with a bare string. PostgREST reads the error's message.
function abortReason(reason: unknown) {
  return typeof reason === "string" ? new DOMException(reason, "AbortError") : reason;
}

function wait(ms: number, signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortReason(signal.reason));
    const stop = () => {
      clearTimeout(timer);
      reject(abortReason(signal?.reason));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/** Retry-After in ms. Anything but whole seconds, such as a date, means do not repeat. */
function retryAfterMs(header: string): number {
  return /^\d+$/.test(header) ? Number(header) * 1_000 : Infinity;
}

/**
 * Fetch with a time budget. A GET or HEAD that gets no answer in time, loses its
 * connection, or gets a 503 or 520 is sent once more after the first attempt has
 * ended, all within timeoutMs + followupMs. Everything else is sent once.
 *
 * Use it with postgrest-js retries off (see supabase.ts), or they multiply.
 */
export function createTimedFetch(
  timeoutMs: number,
  followupMs: number = SUPABASE_FOLLOWUP_TIMEOUT_MS,
) {
  return async function timedFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const request = input instanceof Request ? input : undefined;
    // As in fetch(), init wins over the Request, and a null signal means none.
    const caller = init?.signal === undefined ? request?.signal : init.signal;
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    const deadline = performance.now() + timeoutMs + followupMs;
    const remaining = () => Math.floor(deadline - performance.now());

    const attempt = (budgetMs: number) => {
      const timeout = AbortSignal.timeout(budgetMs);
      return fetch(input, { ...init, signal: caller ? AbortSignal.any([caller, timeout]) : timeout })
        .catch((error) => { throw caller?.aborted ? abortReason(caller.reason) : error; });
    };
    if (method !== "GET" && method !== "HEAD") return attempt(timeoutMs);

    let response: Response | undefined;
    let failure: unknown;
    try {
      response = await attempt(timeoutMs);
      if (response.status !== 503 && response.status !== 520) return response;
    } catch (error) {
      // fetch() reports a lost connection as a TypeError.
      const { name } = (error ?? {}) as { name?: string };
      if (caller?.aborted || (name !== "TimeoutError" && name !== "TypeError")) throw error;
      failure = error;
    }

    // Wait only as long as still leaves the follow-up its own budget.
    const room = Math.max(0, remaining() - followupMs);
    const retryAfter = response?.headers.get("Retry-After");
    const delay = retryAfter == null ? Math.min(RETRY_DELAY_MS, room) : retryAfterMs(retryAfter);
    if (delay <= room) {
      await wait(delay, caller);
      const left = remaining();
      if (left > 0) {
        response?.body?.cancel().catch(() => {});
        return attempt(Math.min(timeoutMs, left));
      }
    }
    if (response) return response;
    throw failure;
  };
}

export const timedFetch = createTimedFetch(SUPABASE_QUERY_TIMEOUT_MS);
