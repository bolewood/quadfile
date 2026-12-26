import "server-only";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { financePreviewEnabled } from "./finance-preview-enabled";
import type { Finance } from "@/components/finance-model";

// One immutable preview. A new roster, revised filing or changed calculation
// requires a fresh review. Never read the file in deployed or production builds.
const REVIEWED = "d5404860fe917d77fe9e72ba59eb8983636913ed68e5a0e53ec0a5ec3a7a0f06";
let schools: Map<string, Finance> | undefined;

export function financePreview(slug: string): Finance | null {
  if (!financePreviewEnabled()) return null;
  if (!schools) {
    const bytes = readFileSync(join(process.cwd(), ".finance-preview.json"));
    if (createHash("sha256").update(bytes).digest("hex") !== REVIEWED) {
      throw new Error("Unreviewed finance preview. Rebuild from the pinned IPEDS files.");
    }
    schools = new Map(Object.entries<Finance>(JSON.parse(bytes.toString("utf8"))));
  }
  return schools.get(slug) ?? null;
}
