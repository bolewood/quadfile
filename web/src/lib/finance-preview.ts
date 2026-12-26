import "server-only";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { financePreviewEnabled } from "./finance-preview-enabled";
import type { Finance } from "@/components/finance-model";

// One immutable preview. A new roster, revised filing or changed calculation
// requires a fresh review. Never read the file in deployed or production builds.
const REVIEWED = "8c1b4295039a2d04239ab7af00985263df5eddda337babe5b91af66eeb579116";
let schools: Map<string, Finance> | undefined;

export function financePreview(slug: string): Finance | null {
  if (!financePreviewEnabled()) return null;
  if (!schools) {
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
    schools = new Map(Object.entries<Finance>(JSON.parse(bytes.toString("utf8"))));
  }
  return schools.get(slug) ?? null;
}
