import { AsyncLocalStorage } from "node:async_hooks";
import type { ArtifactRow } from "./types";
import type { supabase } from "./supabase";

type ReportRead = {
  id: string;
  source_sha256: string | null;
  canonical: ArtifactRow[];
  fallback: ArtifactRow[];
};

// Keep the large notes payload bounded. Both nested limits apply PER document.
// A missing parent (including RLS), a malformed response or an unsupported
// join falls back to the existing single-document read, never an empty result.
async function readReports(db: typeof supabase, ids: string[]): Promise<Map<string, ReportRead>> {
  const { data, error } = await db.from("cds_documents")
    .select("id,source_sha256,canonical:cds_artifacts(*),fallback:cds_artifacts(*)")
    .in("id", ids)
    .eq("canonical.kind", "canonical")
    .eq("fallback.producer", "tier4_llm_fallback")
    .order("created_at", { referencedTable: "canonical", ascending: false })
    .order("id", { referencedTable: "canonical", ascending: false })
    .limit(1, { referencedTable: "canonical" })
    .order("created_at", { referencedTable: "fallback", ascending: false })
    .order("id", { referencedTable: "fallback", ascending: false })
    .limit(1, { referencedTable: "fallback" });
  if (error || !Array.isArray(data)) throw new Error(error?.code || "unknown");
  const reports = new Map<string, ReportRead>();
  for (const row of data) {
    if ((row.source_sha256 === null || typeof row.source_sha256 === "string") &&
        Array.isArray(row.canonical) && row.canonical.length <= 1 &&
        Array.isArray(row.fallback) && row.fallback.length <= 1 &&
        row.canonical.every(a => a.document_id === row.id && a.kind === "canonical") &&
        row.fallback.every(a => a.document_id === row.id && a.producer === "tier4_llm_fallback")) {
      reports.set(row.id, row);
    }
  }
  return reports;
}

type Group = { ids: string[]; pending?: ReturnType<typeof readReports> };
const storage = new AsyncLocalStorage<Group>();

// Preserve the two-argument React cache identity and each report's existing
// Next cache entry. Only a cache miss initiates a read for its group.
export function currentExtractBatch(documentId: string) {
  const group = storage.getStore();
  if (!group?.ids.includes(documentId)) return;
  return async (db: typeof supabase) => {
    group.pending ??= readReports(db, group.ids).catch((error: unknown) => {
      const code = error instanceof Error && /^(?:PGRST[0-9]{3}|[A-Z0-9]{5})$/.test(error.message)
        ? error.message : "unknown";
      console.warn("Report group unavailable. Retrying individual documents.", code);
      return new Map<string, ReportRead>();
    });
    return (await group.pending).get(documentId);
  };
}

export function inExtractBatch<T>(documentIds: string[], read: (id: string) => Promise<T>): Promise<T[]> {
  const groups = new Map<string, Group>();
  const ids = [...new Set(documentIds)];
  // A single cache miss reads the entire group, including warm neighbors.
  // Bound that extra payload to three reports while sharing cold history reads.
  const size = 4;
  for (let i = 0; i < ids.length; i += size) {
    const group = { ids: ids.slice(i, i + size) };
    for (const id of group.ids) groups.set(id, group);
  }
  return Promise.all(documentIds.map(id => storage.run(groups.get(id)!, () => read(id))));
}
