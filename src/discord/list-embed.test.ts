import { describe, expect, it } from 'vitest';
import {
  buildSyncListEmbed,
  MAX_EMBED_FIELDS,
  MAX_EMBED_TOTAL_CHARS,
  MAX_FIELD_VALUE,
} from '@/discord/list-embed.js';

describe('buildSyncListEmbed', () => {
  it('leaves a small list unchanged', () => {
    const lines = ['#general — English (en)', '#french — French (fr)'];
    const embed = buildSyncListEmbed([{ name: 'team', lines }]);

    expect(embed.data.title).toBe('Sync groups');
    expect(embed.data.fields).toMatchObject([{ name: 'team', value: lines.join('\n') }]);
    expect(embed.length).toBeLessThan(MAX_EMBED_TOTAL_CHARS);
  });

  it('marks omitted channel lines with an ellipsis instead of a mid-line cut', () => {
    const lines = Array.from({ length: 20 }, () => 'x'.repeat(120));
    const embed = buildSyncListEmbed([{ name: 'team', lines }]);
    const value = embed.data.fields![0]!.value;

    const outputLines = value.split('\n');
    expect(value.length).toBeLessThanOrEqual(MAX_FIELD_VALUE);
    expect(value.endsWith('…')).toBe(true);
    expect(outputLines.slice(0, -1).every((line) => line === 'x'.repeat(120))).toBe(true);
    expect(outputLines.at(-1)).toBe(`${'x'.repeat(120)}…`);
  });

  it('cuts a single over-long line and still fits the field limit', () => {
    const embed = buildSyncListEmbed([{ name: 'team', lines: ['y'.repeat(2_000)] }]);
    const value = embed.data.fields![0]!.value;

    expect(value).toHaveLength(MAX_FIELD_VALUE);
    expect(value.endsWith('…')).toBe(true);
  });

  it('caps total characters and field count, preserving an omission marker', () => {
    const entries = Array.from({ length: 30 }, (_, index) => ({
      name: `group-${index}`,
      lines: Array.from({ length: 20 }, () => '#'.repeat(120)),
    }));

    const embed = buildSyncListEmbed(entries);
    const fields = embed.data.fields!;

    expect(fields.length).toBeLessThanOrEqual(MAX_EMBED_FIELDS);
    expect(embed.length).toBeLessThanOrEqual(MAX_EMBED_TOTAL_CHARS);
    expect(fields.at(-1)).toMatchObject({ name: '…' });
    expect(fields.at(-1)!.value).toMatch(/more groups$/);
    for (const field of fields) {
      expect(field.value.length).toBeLessThanOrEqual(MAX_FIELD_VALUE);
    }
  });

  it('reserves a field for the group-count marker when there are more than 25 groups', () => {
    const entries = Array.from({ length: 30 }, (_, index) => ({
      name: `group-${index}`,
      lines: [`#channel — English (en)`],
    }));

    const embed = buildSyncListEmbed(entries);
    const fields = embed.data.fields!;

    expect(fields).toHaveLength(MAX_EMBED_FIELDS);
    expect(fields.at(-1)).toMatchObject({ name: '…', value: '…and 6 more groups' });
  });
});
