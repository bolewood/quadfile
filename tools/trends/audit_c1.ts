// Offline triage only. One current, listed artifact per document per input file.
// Run canonical and selected snapshots separately. See the #753 audit notes.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { c1TemplateForArtifact, headlineSpecs } from "../../web/src/lib/c1-headline-totals.ts";

type Input = {
  document_id: string;
  year: string | null;
  producer: string;
  schema: string | null;
  values: Record<string, string | number | null>;
  binding: "match" | "unstamped" | "mismatch" | "selected";
  masters?: number | string | null; // B.305 from this same artifact
  // Optional independent comparisons in applied, admitted, enrolled order.
  browse?: (number | null)[] | null;
  trends?: (number | null)[] | null;
  approved?: (number | null)[] | null;
};

// A partial sum can disprove a total, but cannot establish equality.
function count(value: unknown): number | null {
  const s = String(value).trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.0+)?$/.test(s)) return null;
  const n = Number(s.replaceAll(",", ""));
  return Number.isSafeInteger(n) ? n : null;
}

export function auditC1(row: Input) {
  const year = row.year?.match(/^(\d{4})-/)?.[1];
  const { template, reason } = c1TemplateForArtifact({
    producer: row.producer, schemaVersion: row.schema, yearStart: year ? Number(year) : null,
  });
  if (!template || !year || !["match", "unstamped", "selected"].includes(row.binding)) {
    return { excluded: reason ?? (!year ? "unknown year" : "source unresolved") };
  }
  const specs = headlineSpecs(template);
  const read = (k: string) => count(row.values[k]);
  const stages = (["applied", "admitted", "enrolled"] as const).map((stage, i) => {
    const spec = specs[stage];
    const total = read(spec.total);
    const alias = spec.bySexTotal && row.schema === "2026-27" ? read(spec.bySexTotal) : null;
    const flags: string[] = [];
    if (alias != null && total != null && alias !== total) flags.push("two totals disagree");
    const groups = {
      gender: spec.gender,
      // 2023-24 shares the residency numbering with 2024-25.
      residency: Object.values(spec.residency ?? headlineSpecs("2024-25")[stage].residency!),
    };
    const target = total ?? alias;
    const yearLike = [spec.total, ...groups.residency].filter((id) => {
      const n = read(id);
      return n != null && (n === Number(year) || n === Number(year) + 1);
    });
    for (const [name, keys] of Object.entries(groups)) {
      const parts = keys.map(read).filter((n) => n != null);
      const sum = parts.reduce((a, b) => a + b, 0);
      if (target != null && (sum > target || (parts.length === keys.length && sum < target))) {
        flags.push(name + " conflict");
      }
      if (target == null || sum <= target) continue;
      const extra = sum - target;
      if (parts.filter((n) => n === extra).length >= 2) flags.push(name + " repeated excess");
    }
    for (const surface of ["browse", "trends", "approved"] as const) {
      const other = count(row[surface]?.[i]);
      if (target != null && other != null && target !== other) flags.push(surface + " differs");
    }
    return { stage, field: spec.total, total, alias, yearLike, flags };
  });
  const fall = Number(year);
  const signals: string[] = [];
  if (row.producer === "tier4_docling" && template === "2025-26") {
    // Preserve the review lead even when a verified total masks the error.
    const n = read("C.124");
    if (n != null && n >= 1900 && n <= 2099 && read("C.121") === n - 1 && read("C.127") === n - 1) {
      signals.push(read("C.118") === n ? "alternating years" : "alternating residency years");
      if (n !== fall) signals.push("sequence outside edition");
    }
    if (read("C.130") === fall && read("C.118") === fall + 1) {
      signals.push("adjacent heading years");
      if (read("C.127") != null && read("C.127") === count(row.masters)) signals.push("masters count repeated");
    }
  }
  const stop = signals.length > 0;
  return { template, stages, signals, stop };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const seen = new Set<string>();
  for (const line of readFileSync(process.argv[2], "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const row: Input = JSON.parse(line);
    const id = row.document_id;
    if (!id || seen.has(id)) throw new Error("Missing or duplicate document_id");
    seen.add(id);
    const result = auditC1(row);
    if (process.argv.includes("--preflight") && (result.stop || result.excluded || row.binding === "unstamped")) {
      process.exitCode = 1;
    }
    console.log(JSON.stringify({ document_id: id, binding: row.binding, ...result }));
  }
  if (!seen.size) throw new Error("Empty snapshot");
}
