import "server-only";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cache } from "react";
import type { Finance } from "@/components/finance-model";
import { isFinancePilotSchool } from "./finance-pilot-enabled";

// Independent of the local preview pin. A direct JSON import rounds some
// unrounded ratios during bundling. Parse the reviewed bytes at request time.
export const PILOT_SHA256 = "eae27bfbf90f0215a76771d4dd3b2233ac171c5ff7f833f951019245d8d23c2a";

// Share the read between metadata and page within this server render only.
const snapshot = cache((): Record<string, Finance> | null => {
  try {
    const bytes = readFileSync(join(process.cwd(), "src/data/finance-pilot.json"));
    if (createHash("sha256").update(bytes).digest("hex") === PILOT_SHA256) {
      return JSON.parse(bytes.toString("utf8"));
    }
  } catch {
    // No fallback to a local file or a previous release.
  }
  console.error("Reviewed finance pilot snapshot missing or invalid.");
  return null;
});

export function financePilot(slug: string): Finance | null {
  return isFinancePilotSchool(slug) ? (snapshot()?.[slug] ?? null) : null;
}
