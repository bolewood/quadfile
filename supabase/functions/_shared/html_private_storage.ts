// The private home of HTML originals that wait for admission. Each one is a single
// object that is created once, never replaced and never deleted. Its path is built
// here from the filing's id and digest and from nothing else.
//
// The bucket is checked before every use. If it is missing, public or unreadable,
// nothing is sent or read. An object counts only once its bytes were read back and
// found right, whatever the upload answered. Errors are fixed codes: Storage's own
// text can repeat a path.
import { createHash } from "node:crypto";
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { MAX_SOURCE_BYTES } from "./storage.ts";

export const HTML_PRIVATE_BUCKET = "html-admission-private";

export type PrivateStorageCode = "storage_not_private" | "original_unavailable" | "original_mismatch";

export class PrivateStorageError extends Error {
  code: PrivateStorageCode;
  constructor(code: PrivateStorageCode) {
    super(code);
    this.code = code;
  }
}

const HEX64 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>)));
}

export function originalPath(id: string, digest: string): string {
  if (!UUID.test(id) || !HEX64.test(digest)) throw new PrivateStorageError("original_mismatch");
  return `v1/${id}/${digest}.bin`;
}

async function privateBucket(client: SupabaseClient) {
  const { data } = await client.storage.getBucket(HTML_PRIVATE_BUCKET).catch(() => ({ data: null }));
  if (data?.id !== HTML_PRIVATE_BUCKET || data.public !== false) throw new PrivateStorageError("storage_not_private");
  return client.storage.from(HTML_PRIVATE_BUCKET);
}

// Reads exactly `size` bytes, in pieces, and stops at the first one too many.
async function readPieces(
  bucket: Awaited<ReturnType<typeof privateBucket>>,
  path: string,
  size: number,
  take: (piece: Uint8Array, at: number) => void,
): Promise<void> {
  let at = 0;
  try {
    const { data } = await bucket.download(path).asStream();
    if (!data) throw new PrivateStorageError("original_unavailable");
    for await (const piece of data as ReadableStream<Uint8Array>) {
      if (at + piece.byteLength > size) throw new PrivateStorageError("original_mismatch");
      take(piece, at);
      at += piece.byteLength;
    }
  } catch (e) {
    throw e instanceof PrivateStorageError ? e : new PrivateStorageError("original_unavailable");
  }
  if (at !== size) throw new PrivateStorageError("original_mismatch");
}

// Keeps an original. The object may exist already, from a run that lost its reply,
// so it is read back and compared piece by piece, without a second copy in memory.
export async function storeOriginal(client: SupabaseClient, id: string, digest: string, original: Uint8Array): Promise<void> {
  const path = originalPath(id, digest);
  // What is stored stays for good, so nothing goes in under a digest that is not its own.
  if (await sha256(original) !== digest) throw new PrivateStorageError("original_mismatch");
  const bucket = await privateBucket(client);
  await bucket.upload(path, original, { contentType: "application/octet-stream", upsert: false }).catch(() => null);
  await readPieces(bucket, path, original.byteLength, (piece, at) => {
    for (let i = 0; i < piece.length; i++) {
      if (piece[i] !== original[at + i]) throw new PrivateStorageError("original_mismatch");
    }
  });
}

// A receipt needs only a digest. Never accumulate the 50 MiB recovery
// stream. Only a bounded decision or publication read needs the bytes.
export async function readOriginal(
  client: SupabaseClient, id: string, digest: string, size: number, verifyOnly = false,
): Promise<Uint8Array> {
  const path = originalPath(id, digest);
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_SOURCE_BYTES) throw new PrivateStorageError("original_mismatch");
  const bucket = await privateBucket(client);
  const original = new Uint8Array(verifyOnly ? 0 : size);
  const hash = createHash("sha256");
  await readPieces(bucket, path, size, (piece, at) => {
    hash.update(piece);
    if (!verifyOnly) original.set(piece, at);
  });
  if (hash.digest("hex") !== digest) throw new PrivateStorageError("original_mismatch");
  return original;
}

// Tells the database that the object is there and right. Call it only after
// storeOriginal or readOriginal. Returns null, or a short code for what went wrong.
export async function confirmReceived(
  client: SupabaseClient,
  receipt: { id: string; digest: string; size: number; ipedsId: string | null },
): Promise<string | null> {
  try {
    const { data, error } = await client.rpc("html_admission_received", {
      p_id: receipt.id,
      p_sha256: receipt.digest,
      p_bytes: receipt.size,
      p_ipeds_id: receipt.ipedsId,
    });
    if (error) return /^[A-Z0-9]{5,8}$/.test(error.code ?? "") ? error.code : "error";
    return data?.complete === true ? null : "unexpected reply";
  } catch {
    return "no reply";
  }
}
