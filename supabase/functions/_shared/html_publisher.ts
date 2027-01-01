// The private admission worker's only door into the archive, served by
// archive-upload to a request that carries x-html-admission.
//
// Two controls, and neither is enough alone. The worker signs each request with a
// key that only it and the database hold; this function never sees that key and
// cannot make or check a signature. The database takes a signed request only from
// the service role, which the worker does not hold. Until an operator gives the
// database a key, it refuses everything.
//
// The worker can ask for the actions in PASSED_THROUGH and for three that touch the
// private originals, which it names by filing and never by path:
//   bytes    returns one original, checked, once the database has allowed it
//   recover  checks an original whose upload never finished and has the database
//            count it as received; returns nothing of it
//   publish  checks the approved original, uploads it and commits it
//
// Every database call carries the exact text that was signed, its signature, and a
// ticket drawn here for this one request. The ticket ties the steps of a publish
// together, so a captured request cannot join or repeat one. It is never returned,
// logged or taken from the caller.
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import {
  confirmReceived,
  PrivateStorageError,
  readOriginal,
  sha256,
  toHex,
} from "./html_private_storage.ts";
import { MAX_SOURCE_BYTES, normalizedContentType, SOURCES_BUCKET } from "./storage.ts";

export const MAX_PUBLISH_BYTES = 4_000_000;
const MAX_BODY_BYTES = 4096;
const MARGIN_SECONDS = 60; // left on the approval when an upload starts
// The database takes a signature for 60 seconds, at every step. An upload starts
// only while enough of that is left to finish and commit it.
const SIGNATURE_SECONDS = 60;
const UPLOAD_SECONDS = 20;

const HEX64 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SOURCE_PATH = /^[a-z0-9][a-z0-9_-]*\/20[0-9]{2}-[0-9]{2}\/[0-9a-f]{64}\.html$/;
const PASSED_THROUGH = new Set(["status", "list", "bind", "decide"]);
const ACTIONS = new Set([...PASSED_THROUGH, "bytes", "recover", "publish"]);
const STORAGE_STATUS = { storage_not_private: 503, original_unavailable: 502, original_mismatch: 409 };

type Json = Record<string, unknown>;
type Reply = Json & { ok: boolean };

// The request as the database checks it: "body" is the signed text, unchanged.
interface Signed {
  body: string;
  proof: string;
  ticket: string;
}

// A failure with a fixed code. Nothing from the database, Storage or the request
// goes into it, so it is safe to return and to log.
class Refused extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

// "service" builds the service-role client. It is called only for a request that is
// well formed and comes with the public anon JWT.
export async function handleHtmlAdmission(
  req: Request,
  service: () => SupabaseClient,
): Promise<Response> {
  let action = "none";
  try {
    const proof = req.headers.get("x-html-admission") ?? "";
    if (!HEX64.test(proof) || callerRole(req.headers.get("authorization")) !== "anon") {
      throw new Refused(403, "unauthorized");
    }
    const call = await readCall(req);
    action = call.action;
    const client = service();
    const work = bridge(client, { body: call.body, proof, ticket: toHex(crypto.getRandomValues(new Uint8Array(32))) });
    if (action === "publish") return respond(200, await publish(work, client, call));
    if (action === "bytes") return respond(200, await bytes(work, client, call.id!));
    if (action === "recover") return respond(200, await recover(work, client, call.id!));
    return respond(200, await work(action, call.id, call.payload));
  } catch (e) {
    const { status, code } = e instanceof PrivateStorageError
      ? new Refused(STORAGE_STATUS[e.code], e.code)
      : e instanceof Refused
      ? e
      : new Refused(503, "unavailable");
    console.log(JSON.stringify({
      ts: new Date().toISOString(),
      fn: "html_publisher.ts",
      event: "html_admission_refused",
      action,
      status,
      code,
    }));
    return respond(status, { error: code });
  }
}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactly(value: Json, keys: string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

interface Call {
  body: string;
  action: string;
  id: string | null;
  payload: Json;
  tick: number; // Unix microseconds
}

async function readCall(req: Request): Promise<Call> {
  if ((req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new Refused(415, "json_required");
  }
  const bytes = new Uint8Array(MAX_BODY_BYTES);
  let size = 0;
  for await (const part of req.body ?? []) {
    if (size + part.byteLength > MAX_BODY_BYTES) throw new Refused(413, "too_large");
    bytes.set(part, size);
    size += part.byteLength;
  }
  let body: string;
  let call: unknown;
  try {
    // Nothing is repaired or dropped, not even a byte order mark: the signature covers these bytes.
    body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, size));
    call = JSON.parse(body);
  } catch {
    throw new Refused(400, "invalid_request");
  }
  // The database decides whether p_tick is recent and new.
  if (!isObject(call) || !hasExactly(call, ["p_action", "p_id", "p_payload", "p_tick"]) || !Number.isSafeInteger(call.p_tick)) {
    throw new Refused(400, "invalid_request");
  }
  const { p_action: action, p_id: id, p_payload: payload } = call;
  if (typeof action !== "string" || !ACTIONS.has(action)) {
    throw new Refused(400, "invalid_action");
  }
  const needsId = action !== "status" && action !== "list";
  if (!isObject(payload) || (needsId ? typeof id !== "string" || !UUID.test(id) : id !== null)) {
    throw new Refused(400, "invalid_request");
  }
  if ((action === "bytes" || action === "recover") && !hasExactly(payload, [])) throw new Refused(400, "invalid_request");
  if (
    action === "publish" && !(hasExactly(payload, ["request_key", "stored_sha256"]) &&
      Object.values(payload).every((v) => typeof v === "string" && HEX64.test(v)))
  ) {
    throw new Refused(400, "invalid_request");
  }
  return { body, action, id: id as string | null, payload, tick: call.p_tick as number };
}

// The role in a well-formed bearer JWT. The gateway has already verified its signature.
function callerRole(authorization: string | null): unknown {
  const parts = authorization?.match(/^Bearer (\S+)$/)?.[1].split(".") ?? [];
  if (parts.length !== 3 || !parts.every((p) => /^[A-Za-z0-9_-]+$/.test(p))) return null;
  try {
    const claims = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
    return isObject(claims) ? claims.role : null;
  } catch {
    return null;
  }
}

type Work = (action: string, id: string | null, payload: Json) => Promise<Reply>;

function bridge(client: SupabaseClient, { body, proof, ticket }: Signed): Work {
  return async (action, id, payload) => {
    const { data, error } = await client.rpc("html_admission_bridge", {
      p_body: body,
      p_proof: proof,
      p_ticket: ticket,
      p_action: action,
      p_id: id,
      p_payload: payload,
    });
    if (error) {
      if (error.code === "42501") throw new Refused(403, "unauthorized");
      if (/^22[0-9A-Z]{3}$/.test(error.code ?? "")) throw new Refused(400, "invalid_request");
      // A lost reply or anything else proves nothing either way. Never retried here:
      // the worker looks at the filing's state and signs a new request.
      throw new Refused(503, "unavailable");
    }
    if (!isObject(data) || typeof data.ok !== "boolean") throw new Refused(503, "unavailable");
    return data as Reply;
  };
}

// One read of the original a signed "bytes" or "recover" names, after the database
// has allowed it. A refusal by the database comes back unchanged.
async function allowed(
  work: Work,
  client: SupabaseClient,
  action: "bytes" | "recover",
  id: string,
  limit: number,
): Promise<{ refusal: Reply } | { digest: string; size: number; original: Uint8Array }> {
  const answer = await work(action, id, {});
  if (!answer.ok) return { refusal: answer };
  const { sha256: digest, byte_count: size } = answer;
  if (typeof digest !== "string" || !Number.isSafeInteger(size)) throw new Refused(503, "unavailable");
  if (size as number > limit) throw new Refused(409, "too_large");
  return { digest, size: size as number, original: await readOriginal(client, id, digest, size as number, action === "recover") };
}

async function bytes(work: Work, client: SupabaseClient, id: string): Promise<Reply> {
  const read = await allowed(work, client, "bytes", id, MAX_PUBLISH_BYTES);
  return "refusal" in read ? read.refusal : { ok: true, base64: toBase64(read.original) };
}

// The institution stays as the writer recorded it, so none is sent.
async function recover(work: Work, client: SupabaseClient, id: string): Promise<Reply> {
  const read = await allowed(work, client, "recover", id, MAX_SOURCE_BYTES);
  if ("refusal" in read) return read.refusal;
  const receipt = { id, digest: read.digest, size: read.size, ipedsId: null };
  if (await confirmReceived(client, receipt)) throw new Refused(503, "unavailable");
  return { ok: true };
}

async function publish(work: Work, client: SupabaseClient, call: Call): Promise<Reply> {
  const id = call.id!;
  const { request_key, stored_sha256: digest } = call.payload;
  const target = await work("target", id, {});
  if (!target.ok) return target;
  const row = isObject(target.item) ? target.item : {};

  // Every check that can fail comes before "authorize", which marks the path as
  // possibly public.
  const path = `${row.school_id}/${row.cds_year}/${row.sha256}.html`;
  const size = row.byte_count as number;
  if (
    row.id !== id || !(row.state === "approved" || row.state === "authorized") ||
    row.sha256 !== digest || row.request_key !== request_key
  ) {
    throw new Refused(409, "not_approved");
  }
  if (!SOURCE_PATH.test(path) || !Number.isSafeInteger(size) || size < 1 || size > MAX_PUBLISH_BYTES) {
    throw new Refused(409, "not_publishable");
  }
  if (!Number.isSafeInteger(row.expires_at)) throw new Refused(409, "expiring");
  const startBy = Math.min(
    (row.expires_at as number) - MARGIN_SECONDS,
    call.tick / 1e6 + SIGNATURE_SECONDS - UPLOAD_SECONDS,
  );
  if (Date.now() / 1000 >= startBy) throw new Refused(409, "expiring");
  const original = await readOriginal(client, id, digest as string, size);
  if (Date.now() / 1000 >= startBy) throw new Refused(409, "expiring");

  const ready = await work("authorize", id, { request_key });
  if (!ready.ok) return ready;
  if (ready.state !== "authorized" || ready.storage_path !== path || ready.sha256 !== digest || ready.byte_count !== size) {
    throw new Refused(409, "authorization_mismatch");
  }
  if (Date.now() / 1000 >= startBy) throw new Refused(409, "expiring");

  // Create only. The object may exist already, from a run that stopped before its
  // commit or lost its reply, so what decides is the object read back, not the
  // upload's own answer.
  const bucket = client.storage.from(SOURCES_BUCKET);
  const contentType = normalizedContentType("html");
  await bucket.upload(path, original, { contentType, upsert: false }).catch(() => null);
  try {
    const { data: stored } = await bucket.download(path);
    if (
      !stored || stored.size !== size || stored.type.split(";")[0].trim().toLowerCase() !== contentType ||
      await sha256(new Uint8Array(await stored.arrayBuffer())) !== digest
    ) {
      throw new Error();
    }
  } catch {
    throw new Refused(502, "object_unconfirmed");
  }
  return await work("commit", id, { request_key, stored_sha256: digest });
}

// In pieces of a whole number of base64 groups, so that they join into one text.
function toBase64(bytes: Uint8Array): string {
  const piece = 3 * 8192;
  let result = "";
  for (let i = 0; i < bytes.length; i += piece) result += btoa(String.fromCharCode(...bytes.subarray(i, i + piece)));
  return result;
}

function respond(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
