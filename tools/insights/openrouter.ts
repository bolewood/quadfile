// OpenRouter client for the PRD 041 insight worker (D7). Native fetch, no SDK.
//
// One key (OPENROUTER_API_KEY) and two endpoints:
//   - Chat Completions, POST https://openrouter.ai/api/v1/chat/completions:
//     the writer, and any generative judge (google/gemini-2.5-flash, ...).
//   - Decisions (alpha), POST https://openrouter.ai/api/alpha/decisions:
//     the TypeSafe Jev decision model (~typesafe/jev-latest), a structured
//     pass/fail validator. Never sent to /v1/chat/completions.
//
// Every call goes through one Budget shared by the writer, the judge and any
// escalation, checked before the call is made. A response without
// usage.cost is charged a stated fallback, never $0, so the dollar cap cannot
// be silently bypassed.

export const OPENROUTER_BASE = "https://openrouter.ai";
export const CHAT_COMPLETIONS_URL = `${OPENROUTER_BASE}/api/v1/chat/completions`;
export const DECISIONS_URL = `${OPENROUTER_BASE}/api/alpha/decisions`;

export class BudgetExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BudgetExceededError";
  }
}

export class OpenRouterError extends Error {
  readonly status: number | null;
  readonly body: string;
  constructor(message: string, status: number | null, body: string) {
    super(message);
    this.name = "OpenRouterError";
    this.status = status;
    this.body = body;
  }
}

export type BudgetOptions = {
  /** Most HTTP calls this run may start (retries of one call count once each). */
  maxCalls: number;
  /** Most dollars this run may spend. A call is refused when spend + its assumed cost would pass it. */
  maxUsd: number;
  /** Charged when a response has no numeric usage.cost, and assumed before each call. */
  fallbackUsdPerCall: number;
};

export type BudgetEntry = { label: string; model: string; usd: number; estimated: boolean };

export class Budget {
  calls = 0;
  spentUsd = 0;
  estimatedCalls = 0;
  readonly ledger: BudgetEntry[] = [];
  readonly options: BudgetOptions;
  constructor(options: BudgetOptions) {
    this.options = options;
    if (!(options.maxCalls >= 0) || !(options.maxUsd >= 0) || !(options.fallbackUsdPerCall >= 0)) {
      throw new Error("budget limits must be non-negative numbers");
    }
  }

  /** Throws BudgetExceededError before a call that could pass either cap. */
  reserve(label: string): void {
    if (this.calls >= this.options.maxCalls) {
      throw new BudgetExceededError(`call cap reached (${this.calls}/${this.options.maxCalls}) before ${label}`);
    }
    if (this.spentUsd + this.options.fallbackUsdPerCall > this.options.maxUsd + 1e-9) {
      throw new BudgetExceededError(
        `dollar cap reached ($${this.spentUsd.toFixed(4)} spent + $${this.options.fallbackUsdPerCall} assumed > $${this.options.maxUsd}) before ${label}`,
      );
    }
    this.calls += 1;
  }

  record(label: string, model: string, cost: unknown): void {
    const known = typeof cost === "number" && Number.isFinite(cost) && cost >= 0;
    const usd = known ? cost : this.options.fallbackUsdPerCall;
    if (!known) this.estimatedCalls += 1;
    this.spentUsd += usd;
    this.ledger.push({ label, model, usd, estimated: !known });
  }

  summary() {
    return {
      calls: this.calls,
      max_calls: this.options.maxCalls,
      spent_usd: Number(this.spentUsd.toFixed(6)),
      max_usd: this.options.maxUsd,
      calls_with_estimated_cost: this.estimatedCalls,
      fallback_usd_per_call: this.options.fallbackUsdPerCall,
    };
  }
}

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type ChatRequest = {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  max_tokens?: number;
  /** { type: "json_object" } for the chat judge. */
  response_format?: { type: "json_object" };
  /**
   * OpenRouter's unified reasoning control. Reasoning models spend max_tokens
   * on thinking first, so a small budget can end with finish_reason "length"
   * and no content; callers pair a roomy max_tokens with a low effort.
   */
  reasoning?: ReasoningConfig;
};

export type ReasoningConfig = {
  effort?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh";
  max_tokens?: number;
  enabled?: boolean;
  exclude?: boolean;
};

export type ChatResult = { text: string; model: string; usd: number | null; raw: unknown };

export type DecisionQuestion = {
  type: "choice";
  instructions: string;
  criteria: Record<string, string>;
};

export type DecisionRequest = {
  model: string;
  state: string;
  questions: Record<string, DecisionQuestion>;
};

export type DecisionAnswer = {
  choice?: string;
  confidence?: number;
  probabilities?: Record<string, number>;
  [key: string]: unknown;
};

export type DecisionResult = {
  answers: Record<string, DecisionAnswer>;
  /** Top-level confidence, when the API gives one. */
  confidence: number | null;
  model: string;
  usd: number | null;
  raw: unknown;
};

export type ClientOptions = {
  apiKey: string;
  budget: Budget;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Tries per call, retrying only 408, 429, 5xx and network errors. */
  attempts?: number;
  baseDelayMs?: number;
  timeoutMs?: number;
  /** Sent as X-Title so the OpenRouter dashboard shows which job spent what. */
  appTitle?: string;
};

export function retryableStatus(status: number): boolean {
  return status === 429 || status === 408 || status >= 500;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function retryAfterMs(res: Response): number | null {
  const header = res.headers.get("retry-after");
  if (!header) return null;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds * 1000, 60_000) : null;
}

export type OpenRouterClient = {
  chat(request: ChatRequest, label: string): Promise<ChatResult>;
  decide(request: DecisionRequest, label: string): Promise<DecisionResult>;
  readonly budget: Budget;
};

export function createOpenRouterClient(options: ClientOptions): OpenRouterClient {
  const {
    apiKey,
    budget,
    fetchImpl = fetch,
    sleepImpl = sleep,
    attempts = 4,
    baseDelayMs = 1_000,
    timeoutMs = 90_000,
    appTitle = "Quadfile insights (PRD 041)",
  } = options;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set");

  async function post(url: string, body: unknown, label: string, model: string): Promise<unknown> {
    budget.reserve(label);
    let lastError: unknown;
    for (let attempt = 0; attempt < attempts; attempt++) {
      let wait = baseDelayMs * 2 ** attempt;
      try {
        const res = await fetchImpl(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "X-Title": appTitle,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.ok) {
          const json = (await res.json()) as { usage?: { cost?: unknown } };
          budget.record(label, model, json?.usage?.cost);
          return json;
        }
        const text = await res.text();
        const error = new OpenRouterError(`OpenRouter ${res.status} on ${label}: ${text.slice(0, 500)}`, res.status, text);
        if (!retryableStatus(res.status)) {
          budget.record(label, model, 0);
          throw Object.assign(error, { fatal: true });
        }
        lastError = error;
        wait = retryAfterMs(res) ?? wait;
      } catch (error) {
        if ((error as { fatal?: boolean }).fatal) throw error;
        lastError = error;
      }
      if (attempt < attempts - 1) await sleepImpl(wait);
    }
    // Gave up after retries: charge the assumed cost (a timed-out call may still have been billed).
    budget.record(label, model, undefined);
    throw lastError instanceof Error ? lastError : new OpenRouterError(String(lastError), null, "");
  }

  return {
    budget,
    async chat(request, label) {
      const json = (await post(CHAT_COMPLETIONS_URL, { ...request, usage: { include: true } }, label, request.model)) as {
        choices?: { message?: { content?: unknown }; finish_reason?: unknown }[];
        model?: string;
        usage?: { cost?: unknown; completion_tokens_details?: { reasoning_tokens?: unknown } };
      };
      const choice = json?.choices?.[0];
      const content = choice?.message?.content;
      if (typeof content !== "string" || !content.trim()) {
        // Name the cutoff: a reasoning model that spent max_tokens thinking
        // returns finish_reason "length" with null or empty content.
        const detail = [
          `finish_reason=${choice?.finish_reason == null ? "unknown" : String(choice.finish_reason)}`,
          ...(json?.usage?.completion_tokens_details?.reasoning_tokens != null
            ? [`reasoning_tokens=${String(json.usage.completion_tokens_details.reasoning_tokens)}`]
            : []),
        ].join(", ");
        throw new OpenRouterError(`OpenRouter chat on ${label}: no message content (${detail})`, 200, JSON.stringify(json).slice(0, 500));
      }
      const cost = json.usage?.cost;
      return { text: content, model: json.model ?? request.model, usd: typeof cost === "number" ? cost : null, raw: json };
    },
    async decide(request, label) {
      const json = (await post(DECISIONS_URL, request, label, request.model)) as {
        answers?: Record<string, DecisionAnswer>;
        confidence?: unknown;
        model?: string;
        usage?: { cost?: unknown };
      };
      if (!json || typeof json.answers !== "object" || json.answers === null) {
        throw new OpenRouterError(`OpenRouter decisions on ${label}: no answers`, 200, JSON.stringify(json).slice(0, 500));
      }
      const cost = json.usage?.cost;
      return {
        answers: json.answers,
        confidence: typeof json.confidence === "number" ? json.confidence : null,
        model: json.model ?? request.model,
        usd: typeof cost === "number" ? cost : null,
        raw: json,
      };
    },
  };
}
