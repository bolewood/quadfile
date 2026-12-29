import { assertEquals } from "jsr:@std/assert";
import { archiveOneCandidate } from "./archive.ts";
import { quarantineReplacement, queueQuarantine } from "./quarantine.ts";

const url = "https://example.edu/a.html";
const school = { school_id: "example", school_name: "Example", discovery_seed_url: url };
const single = {
  ...school, cds_year: "2025-26", source_url: url, ext: "pdf", source_sha256: "a".repeat(64),
};
type Packet = { sizes: number[]; file?: number; offset?: number; data?: string };
type Client = Parameters<typeof quarantineReplacement>[0];

Deno.test("queue capture needs explicit opt-in and a callable runtime hook, and never awaits its return", () => {
  const task = Promise.resolve();
  let calls = 0;
  const host = { EdgeRuntime: {
    waitUntil(work: Promise<void>) {
      calls++;
      assertEquals(work === task, true);
      return work;
    },
  } };
  for (const setting of [undefined, "", "off", "false", "1", "TRUE", "true "]) {
    assertEquals(queueQuarantine(setting, host), undefined);
  }
  for (const missing of [{}, { EdgeRuntime: null }, { EdgeRuntime: { waitUntil: 1 } }]) {
    assertEquals(queueQuarantine("true", missing), undefined);
  }
  assertEquals(queueQuarantine("true", host)?.(task), undefined);
  assertEquals(calls, 1);
});

Deno.test("lost reply, capacity and preflight denial never retry or log evidence", async () => {
  const warnings: unknown[][] = [];
  const previous = console.warn;
  console.warn = (...args) => warnings.push(args);
  try {
    for (const status of ["ready", "unavailable", "stored", "capacity"]) {
      const sent: Packet[] = [];
      const client = {
        rpc: (_: string, params: { p_files: Packet }) => ({
          abortSignal: () => {
            sent.push(params.p_files);
            if (params.p_files.data) throw new Error("untrusted response");
            return { data: status };
          },
        }),
      } as unknown as Client;
      const send = (body: Uint8Array, changes = {}) =>
        quarantineReplacement(client, 7, { ...single, ...changes }, [body]);
      await send(new Uint8Array(0));
      await send(new Uint8Array(1), { cds_year: "unknown" });
      await send(new Uint8Array(1), { source_provenance: "operator_manual" });
      await send(new Uint8Array(1), { parts: [{}] });
      assertEquals(sent, []);
      await send(new Uint8Array([255]));
      assertEquals(sent[0], { sizes: [1] });
      assertEquals(sent.length, status === "ready" ? 2 : 1);
    }
    assertEquals(warnings, [["quarantine_write_unconfirmed"], ["quarantine_capacity"]]);
  } finally {
    console.warn = previous;
  }
});

Deno.test("a slow transfer cannot pin an unbounded number of other holds", async () => {
  const warnings: unknown[][] = [];
  const previous = console.warn;
  console.warn = (...args) => warnings.push(args);
  try {
    let requests = 0;
    const client = {
      rpc: () => ({ abortSignal: () => { requests++; return { data: "stored" }; } }),
    } as unknown as Client;
    const send = () => quarantineReplacement(client, 1, single, [new Uint8Array(1)]);
    await Promise.all(Array.from({ length: 11 }, send));
    assertEquals(requests, 10);
    assertEquals(warnings, [["quarantine_capacity"]]);
    await send();
    assertEquals(requests, 11);
  } finally {
    console.warn = previous;
  }
});

Deno.test("large inputs travel in bounded serial chunks, including a partial tail", async () => {
  const size = 2 * 1024 * 1024;
  const bytes = new Uint8Array(2 * size + 5);
  bytes[size] = 255;
  bytes[2 * size + 4] = 7;
  const packets: Packet[] = [];
  const client = {
    rpc: (_: string, args: { p_files: Packet }) => ({
      abortSignal: () => {
        packets.push(args.p_files);
        return { data: packets.length === 4 ? "stored" : "ready" };
      },
    }),
  } as unknown as Client;
  await quarantineReplacement(client, 1, single, [bytes]);
  assertEquals(packets.slice(1).map((p) => [p.file, p.offset, atob(p.data!).length]),
    [[0, 0, size], [0, size, size], [0, 2 * size, 5]]);
  assertEquals(atob(packets[2].data!).charCodeAt(0), 255);
  assertEquals(atob(packets[3].data!).charCodeAt(4), 7);
});

// Exercise the real download, hold and assembly paths. No Storage client,
// prior download, reader, or quarantine RPC on a pre-migration database.
async function held(ext: string, originals: Uint8Array[], enabled = true, reason = "different_bytes") {
  const parts = originals.map((_, i) => ({
    section: i ? "B" : "A", filename: i + "." + ext, url: "https://example.edu/" + i + "." + ext,
  }));
  const sent: Packet[] = [];
  const client = {
    rpc: (fn: string, args: { p_files: Packet }) => {
      if (fn === "record_source_arrival") {
        return { data: { action: "held", hold_id: 1, reason, new: false, source_sha256: "prior" } };
      }
      sent.push(args.p_files);
      return { abortSignal: () => ({ data: sent.length === args.p_files.sizes.length + 1 ? "stored" : "ready" }) };
    },
  } as unknown as Client;
  let calls = 0;
  const previous = globalThis.fetch;
  try {
    globalThis.fetch = (input) => {
      const address = String(input);
      const bytes = originals[parts.findIndex((p) => p.url === address)];
      const r = new Response(bytes.slice().buffer as ArrayBuffer, {
        headers: { "content-type": ext === "html" ? "text/html" : "application/octet-stream" },
      });
      Object.defineProperty(r, "url", { value: address });
      calls++;
      return Promise.resolve(r);
    };
    const result = await archiveOneCandidate(client, {
      ...school, quarantine: enabled ? (task) => task : undefined,
    }, {
      candidate_kind: originals.length > 1 ? "section_package" : "single_document",
      parts, url: parts[0].url, filename: "report." + ext, cds_year: "2025-26",
    } as Parameters<typeof archiveOneCandidate>[2]);
    assertEquals([calls, result.action, result.source_sha256], [originals.length, "held", "prior"]);
    if (!enabled || reason !== "different_bytes") {
      assertEquals(sent, []);
      return;
    }
    const captured = sent.slice(1).map((p) => Uint8Array.from(atob(p.data!), (ch) => ch.charCodeAt(0)));
    assertEquals(captured.slice(originals.length > 1 ? 1 : 0), originals, ext);
    return captured[0];
  } finally {
    globalThis.fetch = previous;
  }
}

Deno.test("single and ordered HTML, changed originals with identical assembly, disabled and protected holds", async () => {
  const pages = (stamp: string) => ["A", "B"].map((s) => new TextEncoder().encode(
    "<html><body><main>Common Data Set " + s + "<table><tr><td>123</td></tr></table></main>" +
    "<footer>" + stamp + "</footer></body></html>"));
  await held("html", [pages("prior")[0]]);
  for (const reason of ["flagged", "taken_down"]) await held("html", pages("new"), true, reason);
  await held("html", pages("new"), false);
  assertEquals(await held("html", pages("first")), await held("html", pages("second")));
});

Deno.test("Office binaries preserved independently of the ZIP extension guess", async () => {
  for (const ext of ["docx", "xlsx", "xlsm"]) await held(ext, [new Uint8Array([80, 75, 3, 4, 0, 255])]);
  await held("xls", [new Uint8Array([208, 207, 17, 224, 161, 177, 26, 225])]);
});

Deno.test("queue preserves flat, image-only, fillable and ordered PDF originals", async () => {
  const { PDFDocument } = await import("npm:pdf-lib@1.17.1");
  async function pdf(kind: string) {
    const doc = await PDFDocument.create({ updateMetadata: false });
    const page = doc.addPage();
    if (kind === "image") page.drawImage(await doc.embedPng("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC"));
    else if (kind === "form") doc.getForm().createTextField("answer").addToPage(page);
    else page.drawText("Common Data Set");
    return await doc.save();
  }
  const flat = await pdf("flat");
  const image = await pdf("image");
  for (const bytes of [flat, image, await pdf("form")]) await held("pdf", [bytes]);
  const appended = (b: Uint8Array) => new Uint8Array([...b, 10, 37, 120, 10]); // trailing comment
  assertEquals(await held("pdf", [image, flat]), await held("pdf", [appended(image), appended(flat)]));
});
