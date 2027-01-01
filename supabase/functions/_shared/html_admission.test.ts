import { assertEquals } from "jsr:@std/assert";
import { HtmlRetentionError, isUnsniffedHtml, retainHtmlOriginal } from "./html_admission.ts";
import { sha256 } from "./html_private_storage.ts";
import { privateStorage } from "./html_private_storage.fixture.ts";
import { MAX_SOURCE_BYTES } from "./storage.ts";

type Client = Parameters<typeof retainHtmlOriginal>[0];
type Arrival = Parameters<typeof retainHtmlOriginal>[2];
const ID = "00000000-0000-4000-8000-000000000001";
const PAGE = new TextEncoder().encode("<table>PRIVATE</table>");
const KEPT = ["bucket html-admission-private", "private upload upsert=false", "private download"];

async function retain(
  original: Uint8Array | undefined,
  reply: () => unknown = () => ({ data: { complete: true }, error: null }),
  { id = ID as unknown, arrival = {} as Partial<Arrival>, ipeds = () => Promise.resolve<string | null>("1") } = {},
  spoil: (storage: ReturnType<typeof privateStorage>) => void = () => {},
) {
  const steps: string[] = [];
  const sent: unknown[] = [];
  const storage = privateStorage(steps);
  spoil(storage);
  const client = {
    rpc: (fn: string, args: unknown) => (steps.push(fn), sent.push(args), Promise.resolve(reply())),
    storage,
  } as unknown as Client;
  const digest = await sha256(original ?? new Uint8Array());
  const error = await retainHtmlOriginal(client, id, { ext: "html", source_sha256: digest, ...arrival } as Arrival, original, ipeds)
    .then(() => null, (e: Error) => e);
  return { steps, sent, storage, digest, error };
}

Deno.test("an original is stored, read back and only then reported as received", async () => {
  for (const ipeds of ["1", null]) {
    const { steps, sent, storage, digest, error } = await retain(PAGE, undefined, { ipeds: () => Promise.resolve(ipeds) });
    assertEquals([error, steps], [null, [...KEPT, "html_admission_received"]]);
    assertEquals(sent, [{ p_id: ID, p_sha256: digest, p_bytes: PAGE.length, p_ipeds_id: ipeds }]);
    assertEquals([...storage.objects], [[`v1/${ID}/${digest}.bin`, PAGE]]);
  }
});

Deno.test("an unfinished or failed receipt is an error that repeats no input", async () => {
  const replies: [() => unknown, string][] = [
    [() => ({ data: { complete: false }, error: null }), "unexpected reply"],
    [() => ({ data: null, error: { code: "57014", message: "PRIVATE" } }), "57014"],
    [() => { throw new Error("PRIVATE"); }, "no reply"],
  ];
  for (const [reply, code] of replies) {
    const { steps, error } = await retain(PAGE, reply);
    assertEquals([error instanceof HtmlRetentionError, error?.message], [true, `html_admission_received: ${code}`]);
    assertEquals(steps, [...KEPT, "html_admission_received"]);
  }
});

Deno.test("a storage failure is visible and nothing is reported as received", async () => {
  const cases: [Parameters<typeof retain>[3], string][] = [
    [(s) => s!.bucket = () => Promise.resolve({ data: { id: "html-admission-private", public: true }, error: null }), "storage_not_private"],
    [(s) => s!.uploadReply = () => (s!.objects.clear(), Promise.reject(new Error("PRIVATE"))), "original_unavailable"],
    [(s) => s!.stream = () => new Response(PAGE.slice(1)).body, "original_mismatch"],
  ];
  for (const [spoil, code] of cases) {
    const { sent, error } = await retain(PAGE, undefined, undefined, spoil);
    assertEquals([error instanceof HtmlRetentionError, error?.message, sent], [true, `private storage: ${code}`, []]);
  }
});

Deno.test("an arrival that cannot be kept makes no call", async () => {
  const cases = [
    retain(undefined), retain(new Uint8Array(0)), retain(new Uint8Array(MAX_SOURCE_BYTES + 1)),
    retain(PAGE, undefined, { id: null }), retain(PAGE, undefined, { id: "1" }), retain(PAGE, undefined, { id: ID.replace("8", "A") }),
    retain(PAGE, undefined, { arrival: { ext: "pdf" } }),
    retain(PAGE, undefined, { arrival: { parts: [{}] } as Partial<Arrival> }),
    retain(PAGE, undefined, { arrival: { source_sha256: "0".repeat(64) } }),
    retain(PAGE, undefined, { ipeds: () => Promise.reject(new Error("PRIVATE")) }),
  ];
  for (const { steps, error } of await Promise.all(cases)) {
    assertEquals([error instanceof HtmlRetentionError, steps, error?.message.includes("PRIVATE")], [true, [], false]);
  }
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
