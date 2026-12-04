// The one rule for reading a document's extract values: the deterministic
// cleaner's canonical artifact, with the LLM fallback filling only the
// question numbers the cleaner left blank (PRD 006 Mode B), and only when the
// fallback was produced from that same canonical artifact.
//
// Pure (no Supabase, React or Next imports) so the PRD 041 trend builder in
// tools/trends/ can import it and read extracts exactly as the site does.
import { createHash } from "crypto";
import type { ArtifactNotes, FieldValue } from "./types";

/** The artifact columns the merge reads. ArtifactRow satisfies it. */
export type MergeableArtifact = {
  id: string;
  producer: string;
  producer_version: string | null;
  notes: unknown;
};

function sha256Text(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function fallbackMatchesCanonical(
  canonical: MergeableArtifact | null,
  fallback: MergeableArtifact | null,
): boolean {
  if (!canonical || !fallback || canonical.producer !== "tier4_docling") return false;
  // PRD 038: only the LLM fallback may be treated as one. The template overlay is `kind='cleaned'` too and has its
  // own merge (overlay-serving.ts); it must never be read through this legacy fill-gaps path.
  if (fallback.producer !== "tier4_llm_fallback") return false;

  const canonicalNotes = canonical.notes as ArtifactNotes | null;
  const fallbackNotes = fallback.notes as ArtifactNotes | null;
  if (!canonicalNotes || !fallbackNotes) return false;

  if (fallbackNotes.base_artifact_id) {
    return (
      fallbackNotes.base_artifact_id === canonical.id &&
      (!fallbackNotes.base_producer_version ||
        fallbackNotes.base_producer_version === canonical.producer_version)
    );
  }

  if (!canonicalNotes.markdown || !fallbackNotes.markdown_sha256) return false;
  return (
    fallbackNotes.markdown_sha256 === sha256Text(canonicalNotes.markdown) &&
    (fallbackNotes.cleaner_version ?? "") === (canonical.producer_version ?? "")
  );
}

/** Mode B merge: fallback is the base, canonical overlays on top so the cleaner's values always win. */
export function mergeFallbackValues(
  canonical: MergeableArtifact | null,
  fallback: MergeableArtifact | null,
): Record<string, FieldValue> {
  const fallbackValues = fallbackMatchesCanonical(canonical, fallback)
    ? (((fallback?.notes as ArtifactNotes | null)?.values ?? {}) as Record<string, FieldValue>)
    : {};
  const canonicalValues = ((canonical?.notes as ArtifactNotes | null)?.values ?? {}) as Record<string, FieldValue>;
  return { ...fallbackValues, ...canonicalValues };
}
