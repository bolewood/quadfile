import { describe, expect, it } from "vitest";
import { cdsHistory, historyFacts } from "./cds-history";
import published from "@/data/cds-history.json";
import type { ManifestRow } from "./types";

describe("published CDS histories", () => {
  for (const [school, filings] of Object.entries(published)) {
    it(`checks each share and source for ${school}`, () => {
      for (const [id, filing] of Object.entries(filings)) {
        const doc = {
          school_id: school, document_id: id, canonical_year: filing.year,
          latest_canonical_artifact_id: filing.artifact, participation_status: "published",
        } as ManifestRow;
        const rows = historyFacts(cdsHistory(school, [doc]));
        expect(rows.map(r => r.topic).sort()).toEqual(["C1", "C2", "C21", "I3"]);
        for (const r of rows) {
          const n = (k: string) => Number(r.counts[k].value);
          for (const count of Object.values(r.counts)) {
            if (count.basis === "Calculated")
              expect(count.inputs?.reduce((sum, item) => sum + item.value, 0)).toBe(count.value);
          }
          if (r.share === null) {
            expect(r.reason).toBeTruthy();
            continue;
          }
          expect(r.pages.length).toBeGreaterThan(0);
          expect(r.share).toBe(r.topic === "I3"
            ? (n("2-9") + n("10-19")) / n("total")
            : n("admitted") / n(r.topic === "C2" ? "joined" : "applied"));
        }
        for (const change of [{ removed_at: "2026-01-01" }, { participation_status: "withdrawn" },
          { latest_canonical_artifact_id: "replacement" }, { canonical_year: "unknown" }]) {
          expect(cdsHistory(school, [{...doc, ...change}])).toEqual([]);
        }
      }
    });
  }
});
