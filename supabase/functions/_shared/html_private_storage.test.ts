import { assertEquals } from "jsr:@std/assert";
import { confirmReceived, HTML_PRIVATE_BUCKET, originalPath, readOriginal, sha256, storeOriginal } from "./html_private_storage.ts";
import { privateStorage } from "./html_private_storage.fixture.ts";
import { MAX_SOURCE_BYTES } from "./storage.ts";

type Client = Parameters<typeof storeOriginal>[0];
const ID = "00000000-0000-4000-8000-0000000000ab";
const PAGE = new TextEncoder().encode("<table>PRIVATE fictional</table>");
const DIGEST = await sha256(PAGE);
const PATH = `v1/${ID}/${DIGEST}.bin`;
const KEPT = [`bucket ${HTML_PRIVATE_BUCKET}`, "private upload upsert=false", "private download"];
const READ = [KEPT[0], KEPT[2]];

function setUp() {
  const steps: string[] = [];
  const storage = privateStorage(steps);
  return { steps, storage, client: { storage } as unknown as Client };
}
const failure = (run: Promise<unknown>) => run.then(() => null, (e: Error) => e.message);

Deno.test("the path is built from a lowercase id and digest only", () => {
  assertEquals(originalPath(ID, DIGEST), PATH);
  const wrong: [string, string][] = [
    [ID.toUpperCase(), DIGEST], [ID, DIGEST.toUpperCase()], [`${ID}/..`, DIGEST], [ID, `${DIGEST}\n`], ["", DIGEST], [ID, ""], [`../${ID}`, DIGEST],
  ];
  for (const [id, digest] of wrong) {
    let message = "";
    try { originalPath(id, digest); } catch (e) { message = (e as Error).message; }
    assertEquals(message, "original_mismatch", `${id} ${digest}`);
  }
});

Deno.test("an original is created once, read back and rebuilt byte for byte", async () => {
  for (const size of [1, 64 * 1024, 200_001]) {
    const { steps, storage, client } = setUp();
    const bytes = Uint8Array.from({ length: size }, (_, i) => (i * 7 + (i >> 8)) % 256);
    const digest = await sha256(bytes);
    await storeOriginal(client, ID, digest, bytes);
    assertEquals([steps, storage.types], [KEPT, ["application/octet-stream"]]);
    assertEquals([...storage.objects.keys()], [`v1/${ID}/${digest}.bin`]);
    assertEquals(await readOriginal(client, ID, digest, size), bytes);
    assertEquals((await readOriginal(client, ID, digest, size, true)).length, 0);
    // The same bytes again: the refused duplicate is fine, because the object is right.
    await storeOriginal(client, ID, digest, bytes);
    assertEquals([storage.objects.size, storage.types.length], [1, 1]);
  }
});

Deno.test("a bucket that is missing, public or unclear gets no bytes and gives none", async () => {
  const buckets: (() => Promise<unknown>)[] = [
    () => Promise.resolve({ data: { id: HTML_PRIVATE_BUCKET, public: true }, error: null }),
    () => Promise.resolve({ data: { id: HTML_PRIVATE_BUCKET }, error: null }),
    () => Promise.resolve({ data: { id: HTML_PRIVATE_BUCKET, public: "false" }, error: null }),
    () => Promise.resolve({ data: { id: "sources", public: false }, error: null }),
    () => Promise.resolve({ data: null, error: { message: "PRIVATE" } }),
    () => Promise.reject(new Error("PRIVATE")),
  ];
  for (const bucket of buckets) {
    const { steps, storage, client } = setUp();
    storage.objects.set(PATH, PAGE);
    storage.bucket = bucket;
    assertEquals(await failure(storeOriginal(client, ID, DIGEST, PAGE)), "storage_not_private");
    assertEquals(await failure(readOriginal(client, ID, DIGEST, PAGE.length)), "storage_not_private");
    assertEquals(steps, [KEPT[0], KEPT[0]]);
  }
});

Deno.test("the object read back decides, whatever the upload answered", async () => {
  for (const reply of [() => Promise.reject(new Error("PRIVATE")), () => Promise.resolve({ data: null, error: { message: "PRIVATE" } })]) {
    const { storage, client } = setUp();
    storage.uploadReply = reply;
    assertEquals(await failure(storeOriginal(client, ID, DIGEST, PAGE)), null);
  }
  const lost = setUp();
  lost.storage.uploadReply = () => (lost.storage.objects.clear(), Promise.resolve({ data: {}, error: null }));
  assertEquals(await failure(storeOriginal(lost.client, ID, DIGEST, PAGE)), "original_unavailable");
  // Another object in its place is never replaced, and never counts.
  for (const other of [PAGE.slice(1), PAGE.map((b) => b ^ 1), new Uint8Array([...PAGE, 0]), new Uint8Array(0)]) {
    const { storage, client } = setUp();
    storage.objects.set(PATH, other);
    assertEquals(await failure(storeOriginal(client, ID, DIGEST, PAGE)), "original_mismatch");
    assertEquals(await failure(readOriginal(client, ID, DIGEST, PAGE.length)), "original_mismatch");
    assertEquals(storage.objects.get(PATH), other);
  }
});

Deno.test("nothing is stored under a digest that is not its own", async () => {
  const { steps, client } = setUp();
  assertEquals([await failure(storeOriginal(client, ID, "0".repeat(64), PAGE)), steps], ["original_mismatch", []]);
});

Deno.test("a read is bounded, and a failed or cut one is not an original", async () => {
  const endless = setUp();
  endless.storage.objects.set(PATH, new Uint8Array(4_000_000));
  endless.storage.pieceSize = 16;
  assertEquals(await failure(readOriginal(endless.client, ID, DIGEST, PAGE.length)), "original_mismatch");
  assertEquals(endless.storage.cancelled, true);
  const { steps, storage, client } = setUp();
  storage.objects.set(PATH, PAGE);
  for (const size of [0, -1, 1.5, NaN, MAX_SOURCE_BYTES + 1]) {
    assertEquals(await failure(readOriginal(client, ID, DIGEST, size)), "original_mismatch");
  }
  assertEquals(steps, []);
  storage.stream = () => null;
  assertEquals([await failure(readOriginal(client, ID, DIGEST, PAGE.length)), steps], ["original_unavailable", READ]);
  storage.stream = () => new ReadableStream({ pull: (c) => c.error(new Error("PRIVATE")) });
  assertEquals(await failure(readOriginal(client, ID, DIGEST, PAGE.length)), "original_unavailable");
});

Deno.test("a receipt counts only when the database says complete, and an error keeps a code only", async () => {
  const replies: [unknown, string | null][] = [
    [{ data: { complete: true }, error: null }, null],
    [{ data: { complete: "true" }, error: null }, "unexpected reply"], [{ data: { complete: false }, error: null }, "unexpected reply"],
    [{ data: null, error: null }, "unexpected reply"],
    [{ data: { complete: true }, error: { code: "57014", message: "PRIVATE" } }, "57014"],
    [{ data: null, error: { code: "PRIVATE text", details: "PRIVATE" } }, "error"], [new Error("PRIVATE"), "no reply"],
  ];
  for (const [reply, fault] of replies) {
    const sent: unknown[] = [];
    const client = {
      rpc: (...call: unknown[]) => (sent.push(call), reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply)),
    } as unknown as Client;
    assertEquals(await confirmReceived(client, { id: ID, digest: DIGEST, size: 5, ipedsId: null }), fault);
    assertEquals(sent, [["html_admission_received", { p_id: ID, p_sha256: DIGEST, p_bytes: 5, p_ipeds_id: null }]]);
  }
});
