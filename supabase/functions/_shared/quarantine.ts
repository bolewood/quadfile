// Optional write-only side effect after the normal hold commits. Never call
// Storage, the resolver or the filing RPC here, even on a lost response.
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import type { SourceArrival } from "./db.ts";
import { MAX_SOURCE_BYTES } from "./storage.ts";

// The hosted runtime can supply waitUntil even when its ambient types
// are absent. Only opt in when the actual background hook is callable.
export function queueQuarantine(setting: string | undefined, host: object) {
  if (setting !== "true") return undefined;
  const runtime = (host as { EdgeRuntime?: { waitUntil(task: Promise<void>): unknown } }).EdgeRuntime;
  if (typeof runtime?.waitUntil !== "function") return undefined;
  return (task: Promise<void>) => { runtime.waitUntil(task); };
}

const CHUNK = 2 * 1024 * 1024;

function encode(bytes: Uint8Array): string {
  // Supabase's runtime can lag Deno. Bound the fallback's argument list.
  if ("toBase64" in bytes && typeof bytes.toBase64 === "function") return bytes.toBase64();
  let result = "";
  for (let i = 0; i < bytes.length; i += 12288) {
    result += btoa(String.fromCharCode(...bytes.subarray(i, i + 12288)));
  }
  return result;
}

// One transfer at a time per isolate. Bound both the number and the
// total size of retained buffers. A larger assembly must run alone.
let tail = Promise.resolve();
let pending = 0;
let retained = 0;

export async function quarantineReplacement(
  client: SupabaseClient,
  holdId: number,
  arrival: SourceArrival,
  files: Uint8Array[],
): Promise<void> {
  const size = files.reduce((n, f) => n + f.byteLength, 0);
  if (pending >= 10 || (pending && retained + size > MAX_SOURCE_BYTES)) {
    console.warn("quarantine_capacity");
    return;
  }
  retained += size;
  pending++;
  try {
    tail = tail.then(() => transfer(client, holdId, arrival, files));
    await tail;
  } finally {
    retained -= size;
    pending--;
  }
}

async function transfer(
  client: SupabaseClient,
  holdId: number,
  arrival: SourceArrival,
  files: Uint8Array[],
): Promise<void> {
  try {
    if (!Number.isSafeInteger(holdId) || holdId <= 0 || arrival.cds_year === "unknown" ||
        (arrival.source_provenance ?? "school_direct") !== "school_direct" ||
        files.length !== 1 + (arrival.parts?.length ?? 0) || files.some((f) => !f.byteLength)) return;

    const sizes = files.map((f) => f.byteLength);
    if (sizes.some((n, i) => (i > 0 || files.length === 1) && n > MAX_SOURCE_BYTES) ||
        sizes.reduce((sum, n) => sum + n, 0) > 512 * 1024 * 1024) {
      console.warn("quarantine_capacity");
      return;
    }
    const { school_id, cds_year, source_url, source_sha256, ext, notes = {} } = arrival;
    const signal = AbortSignal.timeout(90000);
    const send = async (chunk?: { file: number; offset: number; data: string }) => {
      const { data, error } = await client.rpc("quarantine_replacement", {
        p_hold_id: holdId,
        p_arrival: { school_id, cds_year, source_url, source_sha256, ext, notes, source_provenance: "school_direct" },
        p_files: { sizes, ...chunk },
      }).abortSignal(signal);
      if (error) throw error;
      if (data === "capacity") console.warn("quarantine_capacity");
      else if (data !== "ready" && data !== "stored" && data !== "unavailable") throw new Error();
      return data;
    };

    // Permission check first. A reply never authorizes the next transaction.
    if (await send() !== "ready") return;
    for (const [file, bytes] of files.entries()) {
      for (let offset = 0; offset < bytes.length; offset += CHUNK) {
        if (await send({ file, offset, data: encode(bytes.subarray(offset, offset + CHUNK)) }) !== "ready") return;
      }
    }
    console.warn("quarantine_write_unconfirmed");
  } catch {
    // Even an error response may contain source material. Never log it.
    console.warn("quarantine_write_unconfirmed");
  }
}
