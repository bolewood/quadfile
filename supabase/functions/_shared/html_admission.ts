// A new single HTML file waits for admission when the database says so
// ("held", reason html_pending; see fileSourceArrival). This module gives the
// database the original already in memory. It never fetches, touches Storage or
// files anything, so a failure (HtmlRetentionError) leaves the file private.
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import type { SourceArrival } from "./db.ts";
import { MAX_SOURCE_BYTES, sniffBytesForExt } from "./storage.ts";

export const HTML_PENDING = "html_pending";
export const HTML_CHUNK_BYTES = 256 * 1024;

export class HtmlRetentionError extends Error {}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function hex(bytes: Uint8Array): string {
  // Supabase's runtime can lag Deno.
  if ("toHex" in bytes && typeof bytes.toHex === "function") return bytes.toHex();
  let result = "";
  for (const b of bytes) result += (b < 16 ? "0" : "") + b.toString(16);
  return result;
}

// Sends the original in order, one encoded chunk at a time. A retry sends the
// same chunks again, and any reply may say the original is already complete.
export async function retainHtmlOriginal(
  client: SupabaseClient,
  uploadId: unknown,
  arrival: SourceArrival,
  original: Uint8Array | undefined,
  resolveIpedsId: () => Promise<string | null>,
): Promise<void> {
  if (
    typeof uploadId !== "string" || !UUID.test(uploadId) || arrival.ext !== "html" ||
    arrival.parts?.length || !original?.byteLength || original.byteLength > MAX_SOURCE_BYTES
  ) {
    throw new HtmlRetentionError("this arrival cannot be retained");
  }
  let ipedsId: string | null;
  try {
    ipedsId = await resolveIpedsId();
  } catch {
    throw new HtmlRetentionError("institution lookup failed");
  }
  const total = Math.ceil(original.byteLength / HTML_CHUNK_BYTES);
  for (let index = 0; index < total; index++) {
    const start = index * HTML_CHUNK_BYTES;
    if (await append(client, {
      p_id: uploadId,
      p_index: index,
      p_total: total,
      p_hex: hex(original.subarray(start, start + HTML_CHUNK_BYTES)),
      p_ipeds_id: ipedsId,
    })) return;
  }
  throw new HtmlRetentionError("the original is incomplete");
}

// Errors carry a code only: the message or details can repeat the file's text.
async function append(client: SupabaseClient, args: Record<string, unknown>): Promise<boolean> {
  let code = "no reply";
  try {
    const { data, error } = await client.rpc("html_admission_append", args);
    if (!error && typeof data?.complete === "boolean") return data.complete;
    code = !error ? "unexpected reply" : /^[A-Z0-9]{5,8}$/.test(error.code ?? "") ? error.code : "error";
  } catch {
    // Reported below.
  }
  throw new HtmlRetentionError(`html_admission_append: ${code}`);
}

// What may stand before the first tag: spaces, control bytes and comments.
const NOISE = "[\\s\\x00-\\x1f\\x85]|<!--[\\s\\S]*?-->";
const LEADING_NOISE = new RegExp(`^(?:${NOISE})+`);
const LEADING_NOISE_AND_INSTRUCTIONS = new RegExp(`^(?:${NOISE}|<\\?[\\s\\S]*?\\?>)+`);

const HTML_START = new RegExp(
  "^<(?:!doctype\\s+html|(?:html|head|body|title|meta|link|base|style|script|noscript|table|caption|colgroup|thead|" +
    "tbody|tfoot|tr|td|th|div|span|p|a|b|i|u|em|br|hr|center|font|form|fieldset|h[1-6]|header|footer|main|nav|" +
    "aside|section|article|figure|details|dialog|blockquote|address|ul|ol|dl|li|img|iframe|frameset|pre|label|" +
    "button|input|strong|small|big|marquee)[\\s/>])",
);

function startsAsHtml(decoded: string, pdfAllowed: boolean): boolean {
  const text = decoded.replaceAll("\ufffd", "").toLowerCase();
  const start = text.replace(LEADING_NOISE, "");
  // Everything the extraction worker reads as HTML (sniff_format_from_bytes).
  if (/^<(?:!doctype\s+html|html|head)/.test(start)) return true;
  if (start.startsWith("<?xml") && text.slice(0, 512).includes("<html")) return true;
  if (pdfAllowed && text.slice(0, 1024).includes("%pdf-")) return false;
  return start.startsWith("<!--") || HTML_START.test(start.replace(LEADING_NOISE_AND_INSTRUCTIONS, ""));
}

// True for HTML that sniffBytesForExt misses: stray bytes, a long comment or a
// bare <table> before any <html>, or UTF-16. extForResponse then trusts the
// label, so the page would be filed as a PDF or workbook. Only bytes with no
// known signature are read. A PDF behind stray output stays a PDF, as readers
// accept its header within the first 1024 bytes.
export function isUnsniffedHtml(bytes: Uint8Array): boolean {
  if (sniffBytesForExt(bytes) !== null) return false;
  const head = bytes.subarray(0, 64 * 1024);
  if (startsAsHtml(new TextDecoder().decode(head), true)) return true;
  const [a, b] = head;
  const utf16 = (a === 0xff && b === 0xfe) || (a && b === 0)
    ? "utf-16le"
    : (a === 0xfe && b === 0xff) || (a === 0 && b)
    ? "utf-16be"
    : null;
  return utf16 !== null && startsAsHtml(new TextDecoder(utf16).decode(head), false);
}
