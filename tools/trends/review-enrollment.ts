// #753 correction ledger. Offline proposals only. No writes or automatic imports by the site.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { approvedFiling, type HistoryManifest } from "../../web/src/lib/cds-history.ts";
import { loadVerifications } from "./trend-builder.ts";

const root = "/edition/sections/2/questions/0";
const before = new Set([
  // Hash of [school, document, entire prior filing]. Includes both content
  // digests, schema, decisions, qualifications and every annual mapping.
  "58fd1c9787d02d07d6bfbe96ffa4a63f689b2380e3bc602ad0f4e41870551aa3", // BYU
  "40ca955b888ca288dfe145c9d6954faf96dfe0f1244c848b15b3dbddb265d549", // Chico
  "250c855b92d7c19c5acd38fd8296ce72bbe1ef56d4c4dcf6cf59aafe26c11b50", // WMU
]);

const row = (answer: number, index: number, label: string, value: number) => ({
  label, value, status: "Reported", pointer: `${root}/answers/${answer}/rows/${index}/values/0`,
});
const sum = (inputs: ReturnType<typeof row>[]) => ({
  status: "Calculated", inputs, value: inputs.reduce((n, part) => n + part.value, 0),
});

export function previewEnrollment(doc: HistoryManifest & { source_sha256: string }) {
  const current = approvedFiling(doc);
  const key = JSON.stringify([doc.school_id, doc.document_id, current]);
  if (!current || doc.source_sha256 !== current.pdf || doc.removed_at !== null || doc.data_quality_flag !== null ||
      !before.has(createHash("sha256").update(key).digest("hex")))
    throw new Error("Source or prior decision changed. Review again.");
  if (loadVerifications().some(check => check.document_id === doc.document_id))
    throw new Error("Review existing source checks first.");

  const next = structuredClone(current);
  const cells = next.annualCells!;
  cells["C.118"] = "C1.enrolled";
  cells["C.127"] = null;
  if (doc.school_id === "brigham-young-university") {
    const totals = (a: number, men: number, women: number) =>
      sum([row(a, 0, "Men", men), row(a, 1, "Women", women), row(a, 2, "Unknown sex", 0)]);
    const applied = totals(0, 5831, 6310);
    const admitted = totals(1, 3541, 4790);
    next.topics.push({
      topic: "C1", period: "Fall 2025", pages: [8], path: root, reason: null,
      fields: { applied, admitted, enrolled: totals(2, 2890, 3853) },
      share: admitted.value / applied.value,
      note: "C1 adds up to 6,743 students. B1 lists one more part-time man and adds up to 6,744.",
    });
    cells["C.130"] = null;
  } else {
    const topic = next.topics.find(t => t.topic === "C1")!;
    if (topic.fields.enrolled?.status !== "Conflict") throw new Error("Expected a pending enrollment conflict");
    const chico = doc.school_id === "california-state-university-chico";
    const numbers = chico ? [835, 26, 1039, 26] : [1032, 11, 1052, 17];
    const parts = ["Full-time men", "Part-time men", "Full-time women", "Part-time women"]
      .map((label, i) => row(chico ? 0 : 2, chico ? i + 4 : i, label, numbers[i]));
    topic.note = chico
      ? "C1 adds up to 1,926 students. B1 lists 838 full-time men, three more than C1. B1 and B2 give a total of 1,929."
      : "C1 reports 2,112 students. Its full-time and part-time counts add up to 2,112, and B1 agrees.";
    topic.fields.enrolled = chico ? sum(parts) : row(3, 2, "Enrolled", 2112);
    topic.fields.annual_men = sum(parts.slice(0, 2));
    topic.fields.annual_women = sum(parts.slice(2));
    topic.fields.annual_fullTimeMen = parts[0];
    Object.assign(cells, {
      "C.107": "C1.annual_men", "C.108": "C1.annual_women", "C.110": "C1.annual_fullTimeMen",
      "C.121": null, "C.124": null,
    });
  }
  return { decision: "pending review", filing: next };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3) throw new Error("Usage: review-enrollment.ts manifest.json");
  console.log(JSON.stringify(previewEnrollment(JSON.parse(readFileSync(process.argv[2], "utf8"))), null, 2));
}
