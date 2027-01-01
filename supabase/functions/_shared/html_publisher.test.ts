import { assertEquals } from "jsr:@std/assert";
import { handleHtmlAdmission, MAX_PUBLISH_BYTES } from "./html_publisher.ts";
import { HTML_PRIVATE_BUCKET } from "./html_private_storage.ts";
import { privateStorage } from "./html_private_storage.fixture.ts";

// Everything here is fictional, including the signing keys: they are drawn at run time.
const ROOT = crypto.getRandomValues(new Uint8Array(32));
const DOMAIN = "quadfile/HTML/admission/v1/archive-upload\n";
const ID = "00000000-0000-4000-8000-000000000010";
const KEY = "1".repeat(64);
const PAGE = new TextEncoder().encode("<html><table><tr><td>Fictional College 123</td></tr></table></html>");

const text = (s: string) => new TextEncoder().encode(s);
const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const sha = async (data: Uint8Array) => toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", data.slice().buffer as ArrayBuffer)));
async function mac(body: string, root: Uint8Array = ROOT, domain = DOMAIN): Promise<string> {
  const key = await crypto.subtle.importKey("raw", root.slice().buffer as ArrayBuffer, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(new Uint8Array(await crypto.subtle.sign("HMAC", key, text(domain + body))));
}
const now = () => Math.floor(Date.now() / 1000);
let lastTick = 0;
const tick = () => lastTick = Math.max(lastTick + 1, Date.now() * 1000);
const part = (v: unknown) => btoa(JSON.stringify(v)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const jwt = (role: unknown) => [part({ alg: "HS256" }), part({ role, exp: now() + 3000 }), "c2ln"].join(".");
const ANON = `Bearer ${jwt("anon")}`;

type Reply = Record<string, unknown>;
type World = Awaited<ReturnType<typeof world>>;
interface Sent {
  p_body: string;
  p_proof: string;
  p_ticket: string;
  p_action: string;
  p_id: string | null;
  p_payload: Reply;
}

// The database's side of the contract, with one filing, and the two buckets.
async function world(original = PAGE) {
  const digest = await sha(original);
  const path = `example/2025-26/${digest}.html`;
  const steps: string[] = [];
  const kept = privateStorage(steps);
  const keptPath = `v1/${ID}/${digest}.bin`;
  kept.objects.set(keptPath, original);
  const w = {
    kept, keptPath, received: [] as Reply[], receipt: (): unknown => ({ data: { complete: true }, error: null }),
    digest, path, original, steps, sent: [] as Sent[], clients: 0,
    root: ROOT as Uint8Array | null, floor: 0, open: null as { tick: number; ticket: string } | null,
    lose: new Set<string>(), // actions that take effect and whose reply never arrives
    row: {
      id: ID, state: "approved", school_id: "example", cds_year: "2025-26", sha256: digest,
      byte_count: original.length, request_key: KEY, expires_at: now() + 3000,
    } as Reply,
    replies: {} as Record<string, (reply: Reply) => unknown>, // change or replace one action's reply
    objects: new Map<string, { bytes: Uint8Array; type: string }>(),
    uploadReply: (stored: boolean): Promise<unknown> =>
      Promise.resolve({ error: stored ? null : { message: "exists", statusCode: "409" } }),
    filed: 0, failDownload: false,
  };
  return w;
}

// The database's half of the protocol: a good signature, a new tick, and one ticket
// for all the steps of a publish.
async function admits(w: World, a: Sent): Promise<boolean> {
  if (!w.root || a.p_proof !== await mac(a.p_body, w.root) || !/^[0-9a-f]{64}$/.test(a.p_ticket)) return false;
  const signed = JSON.parse(a.p_body);
  if (["p_action", "p_id", "p_payload", "p_tick"].some((k) => a.p_body.split(`"${k}":`).length !== 2)) return false; // a field given twice
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  const fresh = signed.p_tick > w.floor && Math.abs(signed.p_tick / 1e6 - Date.now() / 1000) <= 60;
  if (a.p_id !== signed.p_id) return false;
  if (signed.p_action !== "publish") {
    if (!fresh || a.p_action !== signed.p_action || !same(a.p_payload, signed.p_payload)) return false;
    w.floor = signed.p_tick;
    return true;
  }
  if (a.p_action === "target") {
    if (!fresh || !same(a.p_payload, {})) return false;
    w.floor = signed.p_tick;
    w.open = { tick: signed.p_tick, ticket: a.p_ticket };
    return true;
  }
  const { request_key, stored_sha256 } = signed.p_payload;
  const expected: Record<string, unknown> = {
    authorize: { request_key }, commit: { request_key, stored_sha256 },
  };
  if (!same(w.open, { tick: signed.p_tick, ticket: a.p_ticket }) || !same(a.p_payload, expected[a.p_action])) return false;
  if (a.p_action === "commit") w.open = null;
  return true;
}

function answer(w: World, action: string, id: string | null, p: Reply): Reply {
  if (action === "target") return { ok: true, item: { ...w.row } };
  if (action === "bytes" || action === "recover") return { ok: true, sha256: w.digest, byte_count: w.original.length };
  if (action === "authorize") {
    w.row.state = "authorized";
    return { ok: true, state: "authorized", storage_path: w.path, sha256: w.digest, byte_count: w.original.length };
  }
  if (action === "commit") {
    w.row.state = "filed";
    w.filed++;
    return { ok: true, state: "filed", document_id: "d", storage_path: w.path };
  }
  return { ok: true, echoed: [action, id, p] };
}

function client(w: World): ReturnType<Parameters<typeof handleHtmlAdmission>[1]> {
  w.clients++;
  return {
    rpc: async (fn: string, a: Sent) => {
      if (fn === "html_admission_received") {
        w.steps.push(fn);
        w.received.push(a as unknown as Reply);
        return w.receipt();
      }
      w.steps.push(`${fn} ${a.p_action}`);
      w.sent.push(a);
      const refused = (code: string) => ({ data: null, error: { code, message: "PRIVATE", details: "PRIVATE" } });
      if (!await admits(w, a)) return refused("42501");
      const reply = answer(w, a.p_action, a.p_id, a.p_payload);
      const changed = w.replies[a.p_action]?.(reply) ?? reply;
      if (w.lose.has(a.p_action)) return refused("");
      return changed instanceof Error ? refused(changed.message) : { data: changed, error: null };
    },
    storage: {
      getBucket: w.kept.getBucket,
      from: (bucket: string) => bucket === HTML_PRIVATE_BUCKET ? w.kept.from() : ({
        upload: (path: string, bytes: Uint8Array, o: { contentType: string; upsert: boolean }) => {
          w.steps.push(`upload ${bucket} upsert=${o.upsert}`);
          const free = !w.objects.has(path);
          if (free) w.objects.set(path, { bytes: bytes.slice(), type: o.contentType });
          return w.uploadReply(free);
        },
        download: (path: string) => {
          w.steps.push("download");
          if (w.failDownload) throw new Error("PRIVATE " + path);
          const o = w.objects.get(path);
          return Promise.resolve(
            o ? { data: new Blob([o.bytes.slice().buffer as ArrayBuffer], { type: o.type }), error: null } : { data: null, error: { message: "PRIVATE" } },
          );
        },
      }),
    },
  } as unknown as ReturnType<typeof client>;
}

interface Options {
  proof?: string | null; // what to send in place of the right signature; null sends no header
  type?: string;
  headers?: Record<string, string>;
  service?: () => ReturnType<typeof client>;
  raw?: Uint8Array; // bytes to send in place of the text
}

// Signs and sends as the worker does: one line of JSON, with a new tick unless the
// body is already text.
async function send(w: World, call: unknown, { proof, type = "application/json", headers = {}, service, raw }: Options = {}) {
  w.steps.length = w.sent.length = w.received.length = w.clients = 0;
  const body = typeof call === "string" ? call : JSON.stringify({ p_tick: tick(), ...call as Reply }) + "\n";
  const signature = proof === undefined ? await mac(body) : proof;
  const logs: string[] = [];
  const previous = console.log;
  console.log = (...a) => logs.push(a.join(" "));
  try {
    const response = await handleHtmlAdmission(
      new Request("https://edge.invalid/archive-upload", {
        method: "POST",
        headers: { "content-type": type, authorization: ANON, ...(signature === null ? {} : { "x-html-admission": signature }), ...headers },
        body: raw?.slice().buffer as ArrayBuffer | undefined ?? body,
      }),
      service ?? (() => client(w)),
    );
    const reply = await response.text();
    // Every step carries the signed text, its signature and one ticket. None of them comes back out.
    const tickets = [...new Set(w.sent.map((a) => a.p_ticket))];
    assertEquals(w.sent.every((a) => a.p_body === body && a.p_proof === signature && Object.keys(a).length === 6), true);
    assertEquals(tickets.length, w.sent.length ? 1 : 0);
    const never = ["PRIVATE", "Fictional", HTML_PRIVATE_BUCKET, "v1/", "c2ln", toHex(ROOT), ...tickets, ...(signature ? [signature] : [])];
    assertEquals(never.filter((s) => logs.join().includes(s) || reply.includes(s)), []);
    assertEquals([KEY, ID, w.digest].filter((s) => logs.join().includes(s) || (response.status !== 200 && reply.includes(s))), []);
    return { status: response.status, body: JSON.parse(reply) as Reply, steps: [...w.steps], logs, ticket: tickets[0], text: body, proof: signature };
  } finally {
    console.log = previous;
  }
}

const call = (p_action: string, p_id: string | null, p_payload: unknown = {}) => ({ p_action, p_id, p_payload });
const publishing = (w: World, changes: Reply = {}) =>
  call("publish", ID, { request_key: KEY, stored_sha256: w.digest, ...changes });
const READ = [`bucket ${HTML_PRIVATE_BUCKET}`, "private download"];
// A private object, or its bucket, that must not be used.
const SPOILED: [(w: World) => void, number, string][] = [
  [(w) => w.kept.bucket = () => Promise.resolve({ data: { id: HTML_PRIVATE_BUCKET, public: true }, error: null }), 503, "storage_not_private"],
  [(w) => w.kept.bucket = () => Promise.resolve({ data: null, error: { message: "PRIVATE" } }), 503, "storage_not_private"],
  [(w) => w.kept.objects.clear(), 502, "original_unavailable"],
  [(w) => w.kept.stream = () => null, 502, "original_unavailable"],
  [(w) => w.kept.objects.set(w.keptPath, w.original.slice(1)), 409, "original_mismatch"],
  [(w) => w.kept.objects.set(w.keptPath, w.original.map((b) => b ^ 1)), 409, "original_mismatch"],
  [(w) => w.kept.objects.set(w.keptPath, new Uint8Array([...w.original, 0])), 409, "original_mismatch"],
];
const PUBLISHED = [
  "html_admission_bridge target", ...READ, "html_admission_bridge authorize",
  "upload sources upsert=false", "download", "html_admission_bridge commit",
];

Deno.test("without a well-formed signature nothing is called, whoever asks", async () => {
  const w = await world();
  for (const body of [call("status", null), publishing(w)]) {
    const good = await mac(JSON.stringify(body));
    for (const proof of [null, "", good.toUpperCase().replace(/^./, "A"), good.slice(1), `${good}0`, `${good}, ${good}`, `sha256=${good}`]) {
      for (const role of ["anon", "service_role"]) {
        const r = await send(w, body, { proof, headers: { authorization: `Bearer ${jwt(role)}` } });
        assertEquals([r.status, r.body, r.steps, w.clients], [403, { error: "unauthorized" }, [], 0]);
      }
    }
  }
});

Deno.test("a good signature works only beside the anon JWT, whatever else the caller holds", async () => {
  const w = await world();
  const anon = jwt("anon");
  const others = [
    "", "Bearer ", anon, `Basic ${anon}`, `Bearer ${toHex(ROOT)}`, `Bearer ${anon}, Bearer ${anon}`, `Bearer ${anon.split(".").slice(0, 2).join(".")}`,
    ...["service_role", "authenticated", "Anon", undefined, ["anon"]].map((role) => `Bearer ${jwt(role)}`),
  ];
  for (const authorization of others) {
    for (const body of [call("status", null), publishing(w)]) {
      const r = await send(w, body, { headers: { authorization } });
      assertEquals([r.status, r.body, r.steps, w.clients], [403, { error: "unauthorized" }, [], 0], authorization);
    }
  }
  assertEquals((await send(w, call("status", null))).status, 200);
});

Deno.test("a wrong signature, an old or repeated tick, or a database without a key ends at the first call", async () => {
  const w = await world();
  const refused = async (action: string, body: unknown, options: Options = {}) => {
    const r = await send(w, body, options);
    assertEquals([r.status, r.body, r.steps], [403, { error: "unauthorized" }, [`html_admission_bridge ${action}`]]);
    assertEquals([w.objects.size, w.filed, w.row.state], [0, 0, "approved"]);
  };
  for (const [action, body] of [["status", call("status", null)], ["target", publishing(w)]] as const) {
    const signed = JSON.stringify({ ...body, p_tick: tick() });
    await refused(action, signed, { proof: "0".repeat(64) });
    await refused(action, signed, { proof: await mac(signed, crypto.getRandomValues(new Uint8Array(32))) });
    await refused(action, signed, { proof: await mac(signed, ROOT, "") });
    await refused(action, signed + "\n", { proof: await mac(signed) });
    for (const seconds of [-61, 61]) await refused(action, { ...body, p_tick: (now() + seconds) * 1e6 });
    w.root = null;
    await refused(action, body);
    w.root = ROOT;
  }
  const first = await send(w, call("status", null));
  assertEquals(first.status, 200);
  await refused("status", first.text);
  await refused("target", { ...publishing(w), p_tick: JSON.parse(first.text).p_tick });
});

Deno.test("each request has its own ticket, and the caller cannot supply one", async () => {
  const w = await world();
  const tickets = new Set<unknown>();
  for (let i = 0; i < 20; i++) tickets.add((await send(w, call("status", null), { headers: { "x-html-ticket": "a".repeat(64) } })).ticket);
  assertEquals([tickets.size, tickets.has("a".repeat(64))], [20, false]);
  assertEquals([...tickets].every((t) => /^[0-9a-f]{64}$/.test(String(t))), true);
  const r = await send(w, { ...call("status", null), p_ticket: "a".repeat(64) });
  assertEquals([r.status, r.steps], [400, []]);
});

Deno.test("the signed text reaches the database byte for byte", async () => {
  const w = await world();
  // Spacing, escapes, key order and characters that a re-encoding would change.
  const bodies = [
    `{"p_payload":{"any":"\\u00e9 caf\u00e9 \u{1f393} e\u0301"}, "p_id":null,"p_tick":${tick()},  "p_action":"status"}\n`,
    `\n{"p_action":"status","p_id":null,"p_payload":{"n":1.0},"p_tick":${tick()}}\r\n\n`,
  ];
  for (const body of bodies) {
    const r = await send(w, body);
    assertEquals([r.status, w.sent[0].p_body, r.body.echoed], [200, body, ["status", null, JSON.parse(body).p_payload]]);
  }
  // A byte order mark is part of the text, so it is refused rather than dropped.
  const r = await send(w, "\ufeff" + JSON.stringify({ ...call("status", null), p_tick: tick() }));
  assertEquals([r.status, r.body, r.steps], [400, { error: "invalid_request" }, []]);
  // Nor is a broken character repaired.
  const raw = text(JSON.stringify({ ...call("status", null, { any: "?" }), p_tick: tick() })).map((b) => b === 63 ? 0xff : b);
  assertEquals([(await send(w, "", { raw })).status, w.clients], [400, 0]);
});

Deno.test("the request must be exact, small and one of the allowed actions", async () => {
  const w = await world();
  const ok = { ...call("status", null), p_tick: tick() };
  const cases: [unknown, number, string][] = [
    ["", 400, "invalid_request"], ["[]", 400, "invalid_request"], ["{", 400, "invalid_request"],
    [{ ...ok, url: "https://x.invalid" }, 400, "invalid_request"], [{ p_action: "status", p_payload: {} }, 400, "invalid_request"],
    [JSON.stringify(call("status", null)), 400, "invalid_request"],
    ...["1", 1.5, null, 2 ** 53, [1]].map((p_tick) => [{ ...ok, p_tick }, 400, "invalid_request"] as [unknown, number, string]),
    [call("status", ID), 400, "invalid_request"],
    ...["bytes", "recover"].flatMap((a) => [call(a, null), call(a, "1"), call(a, ID, { index: 0 }), call(a, ID, { sha256: w.digest }), call(a, ID, [])])
      .map((body) => [body, 400, "invalid_request"] as [unknown, number, string]), [call("status", null, []), 400, "invalid_request"],
    [call("status", null, { x: "y".repeat(5000) }), 413, "too_large"],
    ...["target", "authorize", "commit", "received", "measure", "meter_start", "meter_finish", "set_state", "append", "Status", "", "__proto__"].map((a) => [call(a, ID), 400, "invalid_action"] as [unknown, number, string]),
    [publishing(w, { path: "example/2025-26/x.html" }), 400, "invalid_request"], [publishing(w, { hex: "00" }), 400, "invalid_request"],
    [publishing(w, { stored_sha256: w.digest.toUpperCase() }), 400, "invalid_request"],
    [call("publish", ID, { request_key: KEY }), 400, "invalid_request"],
    // Two names run together in one key are not two keys.
    [call("publish", ID, { "request_key,stored_sha256": KEY }), 400, "invalid_request"],
    [{ "p_action,p_id": "status", p_payload: {} }, 400, "invalid_request"], [{ "p_action,p_id,p_payload": {} }, 400, "invalid_request"],
  ];
  for (const [body, status, error] of cases) {
    const r = await send(w, body);
    assertEquals([r.status, r.body, r.steps, w.clients], [status, { error }, [], 0], JSON.stringify(body).slice(0, 80));
  }
  assertEquals([(await send(w, ok, { type: "multipart/form-data; boundary=x" })).status, w.clients], [415, 0]);
});

Deno.test("allowed actions reach the one function unchanged, and errors keep no text", async () => {
  const w = await world();
  for (const [action, id] of [["status", null], ["list", null], ["bind", ID], ["decide", ID]] as const) {
    const r = await send(w, call(action, id, { any: 1 }));
    assertEquals([r.status, r.body.echoed, r.steps], [200, [action, id, { any: 1 }], [`html_admission_bridge ${action}`]]);
  }
  w.replies.status = () => ({ ok: false, code: "off" });
  assertEquals((await send(w, call("status", null))).body.code, "off");
  for (const [reply, status] of [[new Error("22023"), 400], [new Error("42501"), 403], [new Error("PGRST202"), 503], [[], 503], [{}, 503]]) {
    w.replies.status = () => reply;
    assertEquals((await send(w, call("status", null))).status, status);
  }
  const broken = () => { throw new Error("PRIVATE"); };
  assertEquals((await send(w, call("status", null), { service: broken })).body, { error: "unavailable" });
  const offline = () => ({ rpc: () => Promise.reject(new Error("PRIVATE")) }) as unknown as ReturnType<typeof client>;
  assertEquals((await send(w, publishing(w), { service: offline })).body, { error: "unavailable" });
});

Deno.test("publish uploads the retained original once, as plain text, and commits what it read back", async () => {
  for (const size of [PAGE.length, 300_000, MAX_PUBLISH_BYTES]) {
    const w = await world(Uint8Array.from({ length: size }, (_, i) => PAGE[i % PAGE.length] ^ (i >> 9 & 1)));
    const r = await send(w, publishing(w));
    assertEquals([r.status, r.body], [200, { ok: true, state: "filed", document_id: "d", storage_path: w.path }]);
    assertEquals(r.steps, PUBLISHED);
    assertEquals([...w.objects], [[w.path, { bytes: w.original, type: "text/plain" }]]);
  }
});

Deno.test("nothing is authorized or uploaded unless the filing, its bytes and the time all check out", async () => {
  const rows: [Reply, string][] = [
    [{ id: ID.replace("10", "11") }, "not_approved"], [{ state: "ready" }, "not_approved"], [{ state: "filed" }, "not_approved"], [{ request_key: "2".repeat(64) }, "not_approved"],
    [{ sha256: "0".repeat(64) }, "not_approved"], [{ byte_count: MAX_PUBLISH_BYTES + 1 }, "not_publishable"],
    [{ byte_count: 0 }, "not_publishable"], [{ cds_year: "unknown" }, "not_publishable"], [{ school_id: "../x" }, "not_publishable"],
    [{ school_id: "a/b" }, "not_publishable"], [{ byte_count: PAGE.length - 1 }, "original_mismatch"],
    [{ expires_at: now() + 30 }, "expiring"], [{ expires_at: null }, "expiring"],
  ];
  for (const [change, error] of rows) {
    const w = await world();
    Object.assign(w.row, change);
    const r = await send(w, publishing(w));
    assertEquals([r.status, r.body, w.objects.size], [409, { error }, 0], JSON.stringify(change));
    assertEquals(r.steps.some((s) => /authorize|commit|upload/.test(s)), false);
  }
  for (const [spoil, status, error] of SPOILED) {
    const w = await world();
    spoil(w);
    const r = await send(w, publishing(w));
    assertEquals([r.status, r.body, w.objects.size, w.row.state], [status, { error }, 0, "approved"]);
    assertEquals(r.steps.some((s) => /authorize|commit|upload/.test(s)), false);
  }
});

Deno.test("an upload starts only while the signature has time to see it committed", async () => {
  const slow = await world();
  assertEquals((await send(slow, { ...publishing(slow), p_tick: (now() - 35) * 1e6 })).body.state, "filed");
  const late = await world();
  const r = await send(late, { ...publishing(late), p_tick: (now() - 45) * 1e6 });
  assertEquals([r.status, r.body, r.steps.at(-1), late.row.state], [409, { error: "expiring" }, "html_admission_bridge target", "approved"]);
  // The time runs out while the original is read, or while the database is authorizing.
  const real = Date.now;
  for (const [action, seconds] of [["read", 30], ["read", 45], ["authorize", 30], ["authorize", 45]] as const) {
    const w = await world();
    const pass = <T>(value: T): T => { Date.now = () => real() + seconds * 1000; return value; };
    if (action === "read") w.kept.stream = pass;
    else w.replies[action] = pass;
    try {
      const r = await send(w, publishing(w));
      assertEquals([r.status, w.objects.size, w.filed], seconds < 40 ? [200, 1, 1] : [409, 0, 0]);
      if (seconds > 40) assertEquals(r.steps.at(-1), action === "read" ? "private download" : "html_admission_bridge authorize");
    } finally {
      Date.now = real;
    }
  }
});

Deno.test("a refused, unknown or different authorization uploads nothing", async () => {
  const cases: [(reply: Reply) => unknown, number][] = [
    [() => ({ ok: false, code: "restricted", cleanup_path: null }), 200], [() => new Error("57014"), 503],
    [(r) => ({ ...r, storage_path: "example/2024-25/x.html" }), 409], [(r) => ({ ...r, sha256: "0".repeat(64) }), 409],
    [(r) => ({ ...r, byte_count: 1 }), 409], [(r) => ({ ...r, state: "approved" }), 409],
  ];
  for (const [change, status] of cases) {
    const w = await world();
    w.replies.authorize = change;
    const r = await send(w, publishing(w));
    assertEquals([r.status, w.objects.size, w.filed, r.steps.at(-1)], [status, 0, 0, "html_admission_bridge authorize"]);
    if (status === 200) assertEquals(r.body.code, "restricted");
  }
  const unusable = await world();
  unusable.replies.target = () => ({ ok: true, items: [unusable.row] });
  assertEquals([(await send(unusable, publishing(unusable))).body, unusable.objects.size], [{ error: "not_approved" }, 0]);
  const paused = await world();
  paused.replies.target = () => ({ ok: false, code: "paused" });
  const r = await send(paused, publishing(paused));
  assertEquals([r.body, r.steps], [{ ok: false, code: "paused" }, PUBLISHED.slice(0, 1)]);
});

Deno.test("failed public readback after approval never commits or discloses a path", async () => {
  const w = await world();
  w.failDownload = true;
  const r = await send(w, publishing(w));
  assertEquals([r.status, r.body, w.filed], [502, { error: "object_unconfirmed" }, 0]);
  assertEquals(JSON.stringify(r.logs).includes(w.path), false);
});

Deno.test("an existing object is never replaced, and is committed only if it is exactly the original", async () => {
  const others: [Uint8Array, string][] = [[PAGE.slice(1), "text/plain"], [PAGE.map((b) => b ^ 1), "text/plain"], [PAGE, "text/html"], [PAGE, ""]];
  for (const [bytes, type] of others) {
    const w = await world();
    w.objects.set(w.path, { bytes, type });
    const r = await send(w, publishing(w));
    assertEquals([r.status, r.body, w.filed, w.objects.get(w.path)], [502, { error: "object_unconfirmed" }, 0, { bytes, type }]);
  }
  const w = await world();
  w.objects.set(w.path, { bytes: PAGE, type: "text/plain" });
  assertEquals([(await send(w, publishing(w))).status, w.filed], [200, 1]);
});

Deno.test("a run that stops part way is finished by the next, with one object and one filing", async () => {
  // Upload reply lost: the object read back decides.
  const lost = await world();
  lost.uploadReply = () => Promise.reject(new Error("PRIVATE"));
  assertEquals([(await send(lost, publishing(lost))).status, lost.filed], [200, 1]);
  // Commit failed: still authorized, and a new request completes it.
  const failed = await world();
  failed.replies.commit = () => { failed.row.state = "authorized"; failed.filed = 0; return new Error("08006"); };
  assertEquals((await send(failed, publishing(failed))).body, { error: "unavailable" });
  delete failed.replies.commit;
  assertEquals([(await send(failed, publishing(failed))).status, failed.filed, failed.objects.size], [200, 1, 1]);
});

Deno.test("a lost reply is never retried here, and a new request settles it", async () => {
  for (const action of ["target", "authorize", "commit"]) {
    const w = await world();
    w.lose.add(action);
    const r = await send(w, publishing(w));
    assertEquals([r.status, r.body, r.steps.at(-1)], [503, { error: "unavailable" }, `html_admission_bridge ${action}`]);
    assertEquals(r.steps.filter((s) => s.endsWith(action)).length, 1);
    assertEquals([w.objects.size, w.filed], action === "commit" ? [1, 1] : [0, 0]);
    w.lose.clear();
    // The same request again gets nowhere: its tick is spent and its ticket is gone.
    const same = await send(w, r.text);
    assertEquals([same.status, same.steps, same.proof === r.proof], [403, ["html_admission_bridge target"], true]);
    const again = await send(w, publishing(w));
    assertEquals([again.status, w.filed, w.objects.size, again.ticket === r.ticket], [action === "commit" ? 409 : 200, 1, 1, false]);
    if (action === "commit") assertEquals([again.body, again.steps], [{ error: "not_approved" }, ["html_admission_bridge target"]]);
  }
});

Deno.test("a publish that a newer request overtakes stops without filing", async () => {
  // The newer request takes the ticket after the older one was authorized and uploaded.
  const w = await world();
  w.uploadReply = () => { w.open = { tick: tick(), ticket: "b".repeat(64) }; return Promise.resolve({ error: null }); };
  const r = await send(w, publishing(w));
  assertEquals([r.status, r.body, r.steps.at(-1), w.filed], [403, { error: "unauthorized" }, "html_admission_bridge commit", 0]);
  // Overtaken before that, nothing is uploaded.
  const early = await world();
  early.kept.stream = (body) => { early.open = null; return body; };
  assertEquals([(await send(early, publishing(early))).status, early.objects.size, early.filed], [403, 0, 0]);
});

const RECEIVED = "html_admission_received";

Deno.test("bytes returns the one allowed original, read once and checked", async () => {
  for (const size of [1, 2, 3, 24_577, MAX_PUBLISH_BYTES]) {
    const w = await world(Uint8Array.from({ length: size }, (_, i) => (i * 7 + (i >> 8)) % 256));
    const r = await send(w, call("bytes", ID));
    assertEquals([r.status, Object.keys(r.body), r.steps], [200, ["ok", "base64"], ["html_admission_bridge bytes", ...READ]]);
    assertEquals(Uint8Array.from(atob(r.body.base64 as string), (c) => c.charCodeAt(0)), w.original);
    assertEquals([w.sent[0].p_payload, r.logs], [{}, []]);
  }
});

Deno.test("recover has the database count a finished upload, and returns nothing of it", async () => {
  for (const size of [PAGE.length, MAX_PUBLISH_BYTES + 1]) {
    const w = await world(size === PAGE.length ? PAGE : new Uint8Array(size).fill(65));
    const r = await send(w, call("recover", ID));
    assertEquals([r.status, r.body, r.logs], [200, { ok: true }, []]);
    assertEquals(r.steps, ["html_admission_bridge recover", ...READ, RECEIVED]);
    assertEquals(w.received, [{ p_id: ID, p_sha256: w.digest, p_bytes: size, p_ipeds_id: null }]);
    assertEquals([w.objects.size, w.filed], [0, 0]);
  }
});

Deno.test("bytes and recover read nothing until the database allows it, and pass its refusal on", async () => {
  for (const action of ["bytes", "recover"]) {
    const first = [`html_admission_bridge ${action}`];
    const w = await world();
    const signed = JSON.stringify({ ...call(action, ID), p_tick: tick() });
    const forged = await send(w, signed, { proof: "0".repeat(64) });
    assertEquals([forged.status, forged.steps], [403, first]);
    const refusal = { ok: false, code: "restricted", state: "held" };
    const replies: [unknown, number, Reply][] = [
      [refusal, 200, refusal], [new Error("57014"), 503, { error: "unavailable" }],
      [{ ok: true }, 503, { error: "unavailable" }], [{ ok: true, sha256: w.digest, byte_count: "5" }, 503, { error: "unavailable" }],
      [{ ok: true, sha256: w.digest, byte_count: (action === "bytes" ? MAX_PUBLISH_BYTES : 50 * 1024 * 1024) + 1 }, 409, { error: "too_large" }],
      [{ ok: true, sha256: w.digest, byte_count: 0 }, 409, { error: "original_mismatch" }],
      [{ ok: true, sha256: "../" + w.digest, byte_count: PAGE.length }, 409, { error: "original_mismatch" }],
    ];
    for (const [reply, status, body] of replies) {
      w.replies[action] = () => reply;
      const r = await send(w, call(action, ID));
      assertEquals([r.status, r.body, r.steps], [status, body, first]);
    }
  }
});

Deno.test("an original that is absent, wrong or not private is neither returned nor counted", async () => {
  for (const action of ["bytes", "recover"]) {
    for (const [spoil, status, error] of SPOILED) {
      const w = await world();
      spoil(w);
      const r = await send(w, call(action, ID));
      assertEquals([r.status, r.body, w.received, r.logs.length], [status, { error }, [], 1]);
    }
  }
});

Deno.test("a receipt that is lost or not complete is a failure, sent once", async () => {
  const lost = () => Promise.reject(new Error("PRIVATE"));
  const refused = () => ({ data: null, error: { code: "22023", message: "PRIVATE" } });
  for (const receipt of [lost, refused, () => ({ data: { complete: false }, error: null }), () => ({ data: null, error: null })]) {
    const w = await world();
    w.receipt = receipt;
    const r = await send(w, call("recover", ID));
    assertEquals([r.status, r.body, w.received.length], [503, { error: "unavailable" }, 1]);
  }
});
