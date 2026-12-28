import "server-only";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cache } from "react";
import type { Finance } from "@/components/finance-model";
import { FINANCE_PILOT_SHA256 } from "./finance-pilot-digests";

// One school's file per request, shared between metadata and page within this
// server render only. A direct JSON import rounds some unrounded ratios during
// bundling, so parse the reviewed bytes here.
// The callers decide who may read. This only decides what counts as reviewed.
export const reviewedFinance = cache((slug: string): Finance | null => {
  // Only a listed slug ever reaches the file path.
  if (!Object.hasOwn(FINANCE_PILOT_SHA256, slug)) return null;
  try {
    const bytes = readFileSync(join(process.cwd(), "src/data/finance", `${slug}.json`));
    if (createHash("sha256").update(bytes).digest("hex") === FINANCE_PILOT_SHA256[slug]) {
      return JSON.parse(bytes.toString("utf8"));
    }
  } catch {
    // No fallback to a local draft or a previous release.
  }
  console.error(`Reviewed finance file missing or invalid: ${slug}`);
  return null;
});
