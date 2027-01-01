// A new single HTML file waits for admission when the database says so
// ("held", reason html_pending; see fileSourceArrival). This module puts the
// original already in memory into private storage and tells the database once it
// has been read back. It never fetches or files anything, so a failure
// (HtmlRetentionError) leaves the file private and its place reserved: the same
// bytes finish it on a later try.
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import type { SourceArrival } from "./db.ts";
import { confirmReceived, PrivateStorageError, storeOriginal } from "./html_private_storage.ts";
import { MAX_SOURCE_BYTES, sniffBytesForExt } from "./storage.ts";

export const HTML_PENDING = "html_pending";

export class HtmlRetentionError extends Error {}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// Errors carry a fixed code only: a message or details can repeat the file's text.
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
  try {
    await storeOriginal(client, uploadId, arrival.source_sha256, original);
  } catch (e) {
    throw new HtmlRetentionError(`private storage: ${e instanceof PrivateStorageError ? e.code : "error"}`);
  }
  const fault = await confirmReceived(client, {
    id: uploadId,
    digest: arrival.source_sha256,
    size: original.byteLength,
    ipedsId,
  });
  if (fault) throw new HtmlRetentionError(`html_admission_received: ${fault}`);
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
