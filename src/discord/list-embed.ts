import { EmbedBuilder } from 'discord.js';

export const MAX_EMBED_FIELDS = 25;
export const MAX_EMBED_TOTAL_CHARS = 5_800;
export const MAX_FIELD_VALUE = 1_024;

export interface SyncListEntry {
  name: string;
  lines: readonly string[];
}

/**
 * Joins as many complete lines as fit, then marks the value with an ellipsis.
 * A single over-long line is the only case where a line is cut.
 */
function fieldValue(lines: readonly string[]): string {
  if (lines.length === 0) return 'No channels.';

  let value = '';
  let included = 0;
  for (const line of lines) {
    const candidate = value === '' ? line : `${value}\n${line}`;
    if (candidate.length > MAX_FIELD_VALUE) break;
    value = candidate;
    included += 1;
  }

  if (included === lines.length) return value;
  if (value === '') {
    return `${lines[0]!.slice(0, MAX_FIELD_VALUE - 1)}…`;
  }
  if (value.length + 1 > MAX_FIELD_VALUE) {
    value = value.slice(0, MAX_FIELD_VALUE - 1);
  }
  return `${value}…`;
}

/**
 * Builds `/sync list`'s embed within Discord's field-count and total-character
 * limits. `totalGroups` may exceed `entries.length` when the caller only
 * resolved channels for the groups that could fit.
 */
export function buildSyncListEmbed(
  entries: readonly SyncListEntry[],
  totalGroups = entries.length,
): EmbedBuilder {
  const title = 'Sync groups';
  const embed = new EmbedBuilder().setTitle(title).setColor(0x5865f2);
  const fields: Array<{ name: string; value: string }> = [];
  let totalChars = title.length;
  let added = 0;

  const maxGroupFields =
    totalGroups > MAX_EMBED_FIELDS ? MAX_EMBED_FIELDS - 1 : MAX_EMBED_FIELDS;

  for (const entry of entries) {
    if (fields.length >= maxGroupFields) break;

    const value = fieldValue(entry.lines);
    const cost = entry.name.length + value.length;
    if (totalChars + cost > MAX_EMBED_TOTAL_CHARS) break;

    fields.push({ name: entry.name, value });
    totalChars += cost;
    added += 1;
  }

  const omitted = totalGroups - added;
  if (omitted > 0 && fields.length < MAX_EMBED_FIELDS) {
    const name = '…';
    const value = `…and ${omitted} more groups`;
    if (totalChars + name.length + value.length <= MAX_EMBED_TOTAL_CHARS) {
      fields.push({ name, value });
    }
  }

  embed.addFields(fields);
  return embed;
}
