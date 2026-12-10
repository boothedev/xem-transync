import { describe, expect, it } from 'vitest';
import { planChunkChanges } from '@/discord/chunk-plan.js';

const rows = [{ id: 1 }, { id: 2 }, { id: 3 }];

describe('planChunkChanges', () => {
  it('edits rows with matching chunks and deletes surplus rows', () => {
    expect(planChunkChanges(rows, 2)).toEqual({
      edits: [
        { row: { id: 1 }, index: 0 },
        { row: { id: 2 }, index: 1 },
      ],
      deletes: [{ id: 3 }],
      sendFrom: 2,
    });
  });

  it('sends surplus chunks after editing all existing rows', () => {
    expect(planChunkChanges([{ id: 1 }], 3)).toEqual({
      edits: [{ row: { id: 1 }, index: 0 }],
      deletes: [],
      sendFrom: 1,
    });
  });

  it('handles an empty body chunk list', () => {
    expect(planChunkChanges(rows, 0)).toEqual({
      edits: [],
      deletes: rows,
      sendFrom: 0,
    });
  });
});
