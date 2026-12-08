// PRD 042: numbered footnotes for ranked Early Index rows. Pure, so the
// server page (the notes list) and the client table (the note markers)
// number them the same way.

export type EarlyIndexNoteSource = { rank: number; schoolId: string; name: string; auditNote: string | null };

export type EarlyIndexNote = { number: number; schoolId: string; name: string; note: string };

/** Anchor id of a row's footnote on /early-index. */
export function earlyIndexNoteId(schoolId: string): string {
  return `note-${schoolId}`;
}

/** One footnote per ranked row with an audit note, numbered in rank order. */
export function earlyIndexRowNotes(rows: readonly EarlyIndexNoteSource[]): EarlyIndexNote[] {
  return [...rows]
    .filter((row) => row.auditNote && row.auditNote.trim())
    .sort((a, b) => a.rank - b.rank)
    .map((row, index) => ({
      number: index + 1,
      schoolId: row.schoolId,
      name: row.name,
      note: (row.auditNote as string).trim(),
    }));
}
