import "server-only";
import { cache } from "react";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { financePreviewEnabled } from "./finance-preview-enabled";
import type { Finance } from "@/components/finance-model";

// One immutable preview. A new roster, revised filing or changed calculation
// requires a fresh review. Never read the file in deployed or production builds.
const REVIEWED = "eae27bfbf90f0215a76771d4dd3b2233ac171c5ff7f833f951019245d8d23c2a";

// Share a verified read within one server render. A later request must
// notice a removed or replaced snapshot, even in the same dev process.
const snapshot = cache(() => {
  let bytes: Buffer;
  try {
    bytes = readFileSync(join(process.cwd(), ".finance-preview.json"));
  } catch {
    console.error("Finance snapshot unavailable. Rebuild from the pinned IPEDS files.");
    return null;
  }
  if (createHash("sha256").update(bytes).digest("hex") !== REVIEWED) {
    console.error("Unreviewed finance preview. Rebuild from the pinned IPEDS files.");
    return null;
  }
  return new Map(Object.entries<Finance>(JSON.parse(bytes.toString("utf8"))));
});

export function financePreview(slug: string): Finance | null {
  if (!financePreviewEnabled()) return null;
  return snapshot()?.get(slug) ?? null;
}
