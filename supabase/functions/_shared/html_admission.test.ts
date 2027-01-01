import { assertEquals, assertRejects } from "jsr:@std/assert";
import { HTML_CHUNK_BYTES, HtmlRetentionError, isUnsniffedHtml, retainHtmlOriginal } from "./html_admission.ts";
import { MAX_SOURCE_BYTES } from "./storage.ts";

type Client = Parameters<typeof retainHtmlOriginal>[0];
type Arrival = Parameters<typeof retainHtmlOriginal>[2];
type Chunk = { p_id: string; p_index: number; p_total: number; p_hex: string; p_ipeds_id: string | null };
const ID = "00000000-0000-4000-8000-000000000001";
const HTML = { ext: "html" } as Arrival;

async function retain(
  original: Uint8Array | undefined,
  reply: (c: Chunk) => unknown = (c) => ({ data: { complete: c.p_index === c.p_total - 1 }, error: null }),
  { id = ID as unknown, arrival = HTML, ipeds = () => Promise.resolve<string | null>("1") } = {},
) {
  const sent: Chunk[] = [];
  const names = new Set<string>();
  const client = {
    rpc: (fn: string, c: Chunk) => (names.add(fn), sent.push(c), Promise.resolve(reply(c))),
  } as unknown as Client;
  const error = await retainHtmlOriginal(client, id, arrival, original, ipeds).then(() => null, (e: Error) => e);
  return { sent, names: [...names], error };
}

Deno.test("an original travels in exact ordered chunks and rebuilds byte for byte", async () => {
  for (const size of [1, HTML_CHUNK_BYTES, HTML_CHUNK_BYTES + 1, 2 * HTML_CHUNK_BYTES]) {
    const bytes = Uint8Array.from({ length: size }, (_, i) => (i * 7 + (i >> 8)) % 256);
    const { sent, names, error } = await retain(bytes);
    const total = Math.ceil(size / HTML_CHUNK_BYTES);
    assertEquals([error, names, sent.length], [null, ["html_admission_append"], total]);
    assertEquals(sent.map((c) => [c.p_id, c.p_index, c.p_total, c.p_ipeds_id]), sent.map((_, i) => [ID, i, total, "1"]));
    assertEquals(sent.slice(0, -1).every((c) => c.p_hex.length === 2 * HTML_CHUNK_BYTES), true);
    const all = sent.map((c) => c.p_hex).join("");
    assertEquals(/^[0-9a-f]+$/.test(all), true);
    assertEquals(Uint8Array.from(all.match(/../g)!, (h) => parseInt(h, 16)), bytes);
  }
});

Deno.test("a replay of a finished original stops at the first complete reply", async () => {
  const { sent, error } = await retain(new Uint8Array(3 * HTML_CHUNK_BYTES), () => ({ data: { complete: true }, error: null }));
  assertEquals([error, sent.length], [null, 1]);
});

Deno.test("an incomplete, failed or malformed reply is an error that repeats no input", async () => {
  const bytes = new TextEncoder().encode("<table>PRIVATE</table>");
  const replies: [unknown, string][] = [
    [{ data: { complete: false }, error: null }, "the original is incomplete"],
    [{ data: { complete: "true" }, error: null }, "html_admission_append: unexpected reply"],
    [{ data: null, error: null }, "html_admission_append: unexpected reply"],
    [{ data: { complete: true }, error: { code: "57014", message: "PRIVATE" } }, "html_admission_append: 57014"],
    [{ data: null, error: { code: "PRIVATE text", details: "PRIVATE" } }, "html_admission_append: error"],
  ];
  for (const [reply, message] of replies) {
    const { sent, error } = await retain(bytes, () => reply);
    assertEquals([error instanceof HtmlRetentionError, error?.message, sent.length], [true, message, 1]);
  }
  const lost = await retain(bytes, () => { throw new Error("PRIVATE"); });
  assertEquals(lost.error?.message, "html_admission_append: no reply");
});

Deno.test("an arrival that cannot be kept makes no call", async () => {
  const one = new Uint8Array(1);
  const cases = [
    retain(undefined), retain(new Uint8Array(0)), retain(new Uint8Array(MAX_SOURCE_BYTES + 1)),
    retain(one, undefined, { id: null }), retain(one, undefined, { id: "1" }),
    retain(one, undefined, { arrival: { ext: "pdf" } as Arrival }),
    retain(one, undefined, { arrival: { ext: "html", parts: [{}] } as Arrival }),
    retain(one, undefined, { ipeds: () => Promise.reject(new Error("PRIVATE")) }),
  ];
  for (const { sent, error } of await Promise.all(cases)) {
    assertEquals([error instanceof HtmlRetentionError, sent.length, error?.message.includes("PRIVATE")], [true, 0, false]);
  }
  await assertRejects(() => retainHtmlOriginal({} as Client, ID, HTML, one, () => Promise.resolve(null)), HtmlRetentionError);
});

Deno.test("isUnsniffedHtml finds what the sniffer misses and nothing else", () => {
  const latin = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  const wide = (s: string, big = false) => latin([...s].map((c) => big ? `\0${c}` : `${c}\0`).join(""));
  const page = "<html><body>x</body></html>";
  const html = [
    `\xff${page}`, `\x1c${page}`, `\x85${page}`, `\xff\xfe${page}`, `<\xffhtml>`, `\xff${page}%PDF-1.4`,
    "<table><tr>", "<BODY>", `<!--${"x".repeat(600)}-->${page}`, `<!--${"x".repeat(70000)}`,
    `\xff<?xml version="1.0"?>${page}`, `<?xml version="1.0"?><!--c--><div>`,
    `<?xml version="1.0"?><!--${"x".repeat(520)}-->${page}`, `<?xml version="1.0"?><head><title>x</title></head>`,
    `<?php ?>${page}`, `<?php ?><header>`,
    ...["\0", "\x08", "\x0e", "\x1f", "\xc2\x85"].map((c) => `<?php ?>${c}${page}`),
    `<?xml version="1.0"?>\0<table><tr><td>`, `<?xml version="1.0"?><!--${"x".repeat(520)}-->\0${page}`,
    ...["\t", "  ", "\r\n"].map((s) => `<!DOCTYPE${s}html><p>%PDF-1.4`),
  ].map(latin).concat([
    wide(page), wide(page, true), wide("<table>"),
    new Uint8Array([0xff, 0xfe, ...wide(page)]), new Uint8Array([0xfe, 0xff, ...wide(page, true)]),
  ]);
  for (const bytes of html) assertEquals(isUnsniffedHtml(bytes), true, new TextDecoder().decode(bytes.slice(0, 40)));
  const other = [
    page, "%PDF-1.7", "PK\x03\x04<html>", "\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1", // known signatures
    "<br />Notice\n%PDF-1.4", "\0\0%PDF-1.4", "\x09\x08\x10\0\0\x06\x05\0", "\x09\0\x04\0", "", "abc", "1 < 2 <table>",
    "<?php ?>\0%PDF-1.4", "<?php ?>\0\x01abc", `<?xml version="1.0"?>\0<Workbook><Table>`,
    `<?xml version="1.0"?><Workbook><Table>`, "<w:wordDocument><p>", "<Workbook><Table>",
  ].map(latin);
  for (const bytes of other) assertEquals(isUnsniffedHtml(bytes), false, new TextDecoder().decode(bytes.slice(0, 40)));
});
