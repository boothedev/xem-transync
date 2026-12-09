export interface EditableCopy {
  id: number;
}

export interface ChunkChangePlan<T extends EditableCopy> {
  /** Existing rows that should be edited with the chunk at the same index. */
  edits: Array<{ row: T; index: number }>;
  /** Rows beyond the new chunk count that should be deleted. */
  deletes: T[];
  /** First new-surplus chunk index. */
  sendFrom: number;
}

/**
 * Computes the edit/delete/send split for an edit that produced `chunkCount`
 * chunks. Pure so the reconciliation rules can be tested without Discord.
 */
export function planChunkChanges<T extends EditableCopy>(
  rows: readonly T[],
  chunkCount: number,
): ChunkChangePlan<T> {
  const shared = Math.min(rows.length, chunkCount);
  return {
    edits: rows.slice(0, shared).map((row, index) => ({ row, index })),
    deletes: rows.slice(shared),
    sendFrom: shared,
  };
}
