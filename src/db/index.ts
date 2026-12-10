import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { config } from '../config.js';
import { normalizeLanguageCode } from '../languages.js';

export interface Group {
  id: number;
  guild_id: string;
  name: string;
}

export interface Channel {
  guild_id: string;
  channel_id: string;
  group_id: number;
  lang: string;
}

export interface Webhook {
  channel_id: string;
  webhook_id: string;
  webhook_token: string;
}

export interface Copy {
  id: number;
  source_message_id: string;
  source_channel_id: string;
  source_author_id: string;
  target_channel_id: string;
  target_message_id: string;
}

export type NewCopy = Omit<Copy, 'id'>;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  name TEXT NOT NULL,
  UNIQUE(guild_id, name)
);

CREATE TABLE IF NOT EXISTS channels (
  guild_id TEXT NOT NULL,
  channel_id TEXT PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  lang TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS webhooks (
  channel_id TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL,
  webhook_token TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS copies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_message_id TEXT NOT NULL,
  source_channel_id TEXT NOT NULL,
  source_author_id TEXT NOT NULL,
  target_channel_id TEXT NOT NULL,
  target_message_id TEXT NOT NULL,
  UNIQUE(source_message_id, target_channel_id, target_message_id)
);

CREATE INDEX IF NOT EXISTS idx_copies_source_message ON copies(source_message_id);
CREATE INDEX IF NOT EXISTS idx_copies_target_message ON copies(target_message_id);
CREATE INDEX IF NOT EXISTS idx_copies_source_channel ON copies(source_channel_id);
CREATE INDEX IF NOT EXISTS idx_copies_target_channel ON copies(target_channel_id);
CREATE INDEX IF NOT EXISTS idx_channels_group ON channels(group_id);
`;

/**
 * Rewrites every legacy `channels.lang` value to its canonical spelling.
 *
 * Idempotent: canonical rows are left alone, so running it again changes
 * nothing. Returns the number of rows it rewrote.
 */
export function normalizeChannelLanguages(handle: Database.Database): number {
  const rows = handle
    .prepare<[], { channel_id: string; lang: string }>(
      'SELECT channel_id, lang FROM channels',
    )
    .all();
  const update = handle.prepare<[string, string]>(
    'UPDATE channels SET lang = ? WHERE channel_id = ?',
  );

  let updated = 0;
  const migrate = handle.transaction((entries: Array<{ channel_id: string; lang: string }>) => {
    for (const row of entries) {
      const normalized = normalizeLanguageCode(row.lang);
      if (normalized !== row.lang) {
        update.run(normalized, row.channel_id);
        updated += 1;
      }
    }
  });
  migrate(rows);
  return updated;
}

/** Opens (creating if needed) the SQLite database and installs the schema. */
export function createDatabase(path: string): Database.Database {
  mkdirSync(dirname(path), { recursive: true });
  const handle = new Database(path);
  handle.pragma('foreign_keys = ON');
  handle.exec(SCHEMA);
  normalizeChannelLanguages(handle);
  return handle;
}

export const db = createDatabase(config.dbPath);

// ---------------------------------------------------------------------------
// Prepared statements. Every query in the project lives here; callers use the
// exported functions below instead of writing SQL of their own.
// ---------------------------------------------------------------------------

const insertGroupStmt = db.prepare<[string, string], Group>(
  'INSERT INTO groups (guild_id, name) VALUES (?, ?) RETURNING *',
);
const getGroupStmt = db.prepare<[number], Group>('SELECT * FROM groups WHERE id = ?');
const getGroupByNameStmt = db.prepare<[string, string], Group>(
  'SELECT * FROM groups WHERE guild_id = ? AND name = ?',
);
const getGroupsByGuildStmt = db.prepare<[string], Group>(
  'SELECT * FROM groups WHERE guild_id = ? ORDER BY name ASC',
);
const renameGroupStmt = db.prepare<[string, number], Group>(
  'UPDATE groups SET name = ? WHERE id = ? RETURNING *',
);
const deleteGroupStmt = db.prepare<[number]>('DELETE FROM groups WHERE id = ?');

const insertChannelStmt = db.prepare<[string, string, number, string], Channel>(
  'INSERT INTO channels (guild_id, channel_id, group_id, lang) VALUES (?, ?, ?, ?) RETURNING *',
);
const upsertChannelStmt = db.prepare<[string, string, number, string], Channel>(
  `INSERT INTO channels (guild_id, channel_id, group_id, lang) VALUES (?, ?, ?, ?)
   ON CONFLICT(channel_id) DO UPDATE SET guild_id = excluded.guild_id,
     group_id = excluded.group_id, lang = excluded.lang
   RETURNING *`,
);
const getChannelStmt = db.prepare<[string], Channel>('SELECT * FROM channels WHERE channel_id = ?');
const getGroupChannelsStmt = db.prepare<[number], Channel>(
  'SELECT * FROM channels WHERE group_id = ? ORDER BY channel_id ASC',
);
const deleteChannelStmt = db.prepare<[string]>('DELETE FROM channels WHERE channel_id = ?');
const countGroupChannelsStmt = db.prepare<[number], { count: number }>(
  'SELECT COUNT(*) AS count FROM channels WHERE group_id = ?',
);

const insertWebhookStmt = db.prepare<[string, string, string], Webhook>(
  'INSERT INTO webhooks (channel_id, webhook_id, webhook_token) VALUES (?, ?, ?) RETURNING *',
);
const upsertWebhookStmt = db.prepare<[string, string, string], Webhook>(
  `INSERT INTO webhooks (channel_id, webhook_id, webhook_token) VALUES (?, ?, ?)
   ON CONFLICT(channel_id) DO UPDATE SET webhook_id = excluded.webhook_id,
     webhook_token = excluded.webhook_token
   RETURNING *`,
);
const getWebhookStmt = db.prepare<[string], Webhook>('SELECT * FROM webhooks WHERE channel_id = ?');
const deleteWebhookStmt = db.prepare<[string]>('DELETE FROM webhooks WHERE channel_id = ?');

const insertCopyStmt = db.prepare<[string, string, string, string, string], Copy>(
  `INSERT INTO copies (source_message_id, source_channel_id, source_author_id,
     target_channel_id, target_message_id) VALUES (?, ?, ?, ?, ?) RETURNING *`,
);
const getCopiesBySourceStmt = db.prepare<[string], Copy>(
  'SELECT * FROM copies WHERE source_message_id = ? ORDER BY id ASC',
);
const getCopyByTargetStmt = db.prepare<[string], Copy>(
  'SELECT * FROM copies WHERE target_message_id = ? ORDER BY id ASC LIMIT 1',
);
const getCopyBySourceAndTargetStmt = db.prepare<[string, string], Copy>(
  `SELECT * FROM copies WHERE source_message_id = ? AND target_channel_id = ?
   ORDER BY id ASC LIMIT 1`,
);
const deleteCopyStmt = db.prepare<[number]>('DELETE FROM copies WHERE id = ?');
const deleteCopiesByTargetStmt = db.prepare<[string]>(
  'DELETE FROM copies WHERE target_message_id = ?',
);
const deleteCopiesByChannelStmt = db.prepare<[string, string]>(
  'DELETE FROM copies WHERE source_channel_id = ? OR target_channel_id = ?',
);

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

/** Creates a group and returns the stored row. */
export function insertGroup(guildId: string, name: string): Group {
  return insertGroupStmt.get(guildId, name) as Group;
}

/** Returns a group by primary key, or undefined. */
export function getGroup(id: number): Group | undefined {
  return getGroupStmt.get(id);
}

/** Returns a group by its unique (guild, name) pair, or undefined. */
export function getGroupByName(guildId: string, name: string): Group | undefined {
  return getGroupByNameStmt.get(guildId, name);
}

/** Returns all groups in a guild, ordered by name. */
export function getGroupsByGuild(guildId: string): Group[] {
  return getGroupsByGuildStmt.all(guildId);
}

/**
 * Renames a group and returns the updated row. Throws if the name is already
 * used in the same guild (UNIQUE(guild_id, name)).
 */
export function renameGroup(id: number, name: string): Group {
  return renameGroupStmt.get(name, id) as Group;
}

/** Deletes a group. Foreign keys cascade to its channels rows. */
export function deleteGroup(id: number): number {
  return deleteGroupStmt.run(id).changes;
}

// ---------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------

/** Binds a channel; throws if the channel is already bound. */
export function insertChannel(
  guildId: string,
  channelId: string,
  groupId: number,
  lang: string,
): Channel {
  return insertChannelStmt.get(guildId, channelId, groupId, lang) as Channel;
}

/** Binds a channel, moving it if it is already bound. */
export function upsertChannel(
  guildId: string,
  channelId: string,
  groupId: number,
  lang: string,
): Channel {
  return upsertChannelStmt.get(guildId, channelId, groupId, lang) as Channel;
}

/** One channel binding for `upsertChannels`. */
export interface ChannelBinding {
  channelId: string;
  groupId: number;
  lang: string;
}

const upsertChannelsTxn = db.transaction(
  (guildId: string, bindings: readonly ChannelBinding[]): number => {
    for (const binding of bindings) {
      upsertChannelStmt.get(guildId, binding.channelId, binding.groupId, binding.lang);
    }
    return bindings.length;
  },
);

/**
 * Binds several channels with the same upsert semantics as `upsertChannel`,
 * in one transaction. Returns the number of bindings written.
 */
export function upsertChannels(
  guildId: string,
  bindings: readonly ChannelBinding[],
): number {
  return upsertChannelsTxn(guildId, bindings);
}

/** Returns the binding for a channel, or undefined. */
export function getChannel(channelId: string): Channel | undefined {
  return getChannelStmt.get(channelId);
}

/** Returns a group's channels, ordered by channel id. */
export function getGroupChannels(groupId: number): Channel[] {
  return getGroupChannelsStmt.all(groupId);
}

/** Removes a channel binding. */
export function deleteChannel(channelId: string): number {
  return deleteChannelStmt.run(channelId).changes;
}

/** Number of channels currently bound to a group. */
export function countGroupChannels(groupId: number): number {
  return countGroupChannelsStmt.get(groupId)?.count ?? 0;
}

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

/** Stores a webhook; throws if one is already stored for the channel. */
export function insertWebhook(
  channelId: string,
  webhookId: string,
  webhookToken: string,
): Webhook {
  return insertWebhookStmt.get(channelId, webhookId, webhookToken) as Webhook;
}

/** Stores or replaces the webhook for a channel. */
export function upsertWebhook(
  channelId: string,
  webhookId: string,
  webhookToken: string,
): Webhook {
  return upsertWebhookStmt.get(channelId, webhookId, webhookToken) as Webhook;
}

/** Returns the stored webhook for a channel, or undefined. */
export function getWebhook(channelId: string): Webhook | undefined {
  return getWebhookStmt.get(channelId);
}

/** Forgets a channel's webhook (after a 404/10015 from Discord). */
export function deleteWebhook(channelId: string): number {
  return deleteWebhookStmt.run(channelId).changes;
}

// ---------------------------------------------------------------------------
// Copies
// ---------------------------------------------------------------------------

/** Records one delivered chunk. Throws on a duplicate (source, target, message). */
export function insertCopy(copy: NewCopy): Copy {
  return insertCopyStmt.get(
    copy.source_message_id,
    copy.source_channel_id,
    copy.source_author_id,
    copy.target_channel_id,
    copy.target_message_id,
  ) as Copy;
}

/** All copies of a source message in delivery (chunk) order. */
export function getCopiesBySourceMessage(sourceMessageId: string): Copy[] {
  return getCopiesBySourceStmt.all(sourceMessageId);
}

/** The copy whose target is the given message, or undefined. */
export function getCopyByTargetMessage(targetMessageId: string): Copy | undefined {
  return getCopyByTargetStmt.get(targetMessageId);
}

/** Oldest copy of a source message delivered to a channel, or undefined. */
export function getCopyBySourceAndTarget(
  sourceMessageId: string,
  targetChannelId: string,
): Copy | undefined {
  return getCopyBySourceAndTargetStmt.get(sourceMessageId, targetChannelId);
}

/** Deletes one copy row by primary key. */
export function deleteCopy(id: number): number {
  return deleteCopyStmt.run(id).changes;
}

/** Deletes copy rows pointing at a target message. */
export function deleteCopiesByTargetMessage(targetMessageId: string): number {
  return deleteCopiesByTargetStmt.run(targetMessageId).changes;
}

/** Deletes copy rows where the channel is either source or target. */
export function deleteCopiesByChannel(channelId: string): number {
  return deleteCopiesByChannelStmt.run(channelId, channelId).changes;
}

/** Deletes copy rows touching any of the given channels (group removal). */
export function deleteCopiesInvolvingChannels(channelIds: readonly string[]): number {
  if (channelIds.length === 0) return 0;
  const placeholders = channelIds.map(() => '?').join(', ');
  const statement = db.prepare<unknown[]>(
    `DELETE FROM copies WHERE source_channel_id IN (${placeholders})
     OR target_channel_id IN (${placeholders})`,
  );
  return statement.run(...channelIds, ...channelIds).changes;
}
