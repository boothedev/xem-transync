import {
  WebhookClient,
  type Guild,
  type NewsChannel,
  type TextChannel,
  type Webhook,
} from 'discord.js';
import { deleteWebhook, getWebhook, upsertWebhook } from '../db/index.js';

export const WEBHOOK_NAME = 'Xem Translator';

type WebhookCapableChannel = TextChannel | NewsChannel;

interface WebhookEntry {
  client: WebhookClient;
  guild?: Guild;
}

const webhookCache = new Map<string, WebhookEntry>();

/** Discord rejects webhook usernames containing these substrings. */
export function sanitizeUsername(username: string): string {
  return username.replace(/clyde/gi, '•').replace(/discord/gi, '•');
}

/** True for "Unknown Webhook" (10015) or any HTTP 404. */
export function isUnknownWebhookError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, status } = error as { code?: unknown; status?: unknown };
  return code === 10_015 || status === 404;
}

function remember(channelId: string, webhook: { id: string; token: string }, guild?: Guild): WebhookClient {
  const client = new WebhookClient({ id: webhook.id, token: webhook.token });
  webhookCache.set(channelId, { client, guild });
  return client;
}

function forgetWebhook(channelId: string): void {
  webhookCache.delete(channelId);
  deleteWebhook(channelId);
}

function storedEntry(channelId: string): WebhookEntry {
  const cached = webhookCache.get(channelId);
  if (cached) return cached;

  const row = getWebhook(channelId);
  if (row === undefined) {
    throw new Error(`No webhook is stored for channel ${channelId}`);
  }

  const entry: WebhookEntry = {
    client: new WebhookClient({ id: row.webhook_id, token: row.webhook_token }),
  };
  webhookCache.set(channelId, entry);
  return entry;
}

/**
 * Returns a webhook client for a channel, reusing the bot's existing webhook
 * when possible and creating one otherwise. The id/token are persisted.
 */
export async function ensureWebhook(guild: Guild, channelId: string): Promise<WebhookClient> {
  const cached = webhookCache.get(channelId);
  if (cached) return cached.client;

  const row = getWebhook(channelId);
  if (row !== undefined) {
    return remember(channelId, { id: row.webhook_id, token: row.webhook_token }, guild);
  }

  const channel = await guild.channels.fetch(channelId);
  if (
    channel === null ||
    !('fetchWebhooks' in channel) ||
    typeof channel.fetchWebhooks !== 'function' ||
    !('createWebhook' in channel) ||
    typeof channel.createWebhook !== 'function'
  ) {
    throw new Error(`Channel ${channelId} does not support webhooks`);
  }

  const webhookChannel = channel as unknown as WebhookCapableChannel;
  const existing = await webhookChannel.fetchWebhooks();
  const reusable = existing.find(
    (webhook: Webhook) =>
      webhook.applicationId === guild.client.user.id && Boolean(webhook.token),
  );
  const webhook = reusable ?? (await webhookChannel.createWebhook({ name: WEBHOOK_NAME }));

  if (!webhook.token) {
    throw new Error(`Discord did not return a token for the webhook in channel ${channelId}`);
  }

  upsertWebhook(channelId, webhook.id, webhook.token);
  return remember(channelId, { id: webhook.id, token: webhook.token }, guild);
}

async function withWebhookRetry<T>(
  channelId: string,
  action: (client: WebhookClient) => Promise<T>,
  guild?: Guild,
): Promise<T> {
  const entry = storedEntry(channelId);
  try {
    return await action(entry.client);
  } catch (error) {
    if (!isUnknownWebhookError(error)) throw error;

    forgetWebhook(channelId);
    const refreshGuild = entry.guild ?? guild;
    if (refreshGuild === undefined) throw error;

    const client = await ensureWebhook(refreshGuild, channelId);
    return action(client);
  }
}

/**
 * Sends chunks sequentially through a channel's webhook, returning their ids in
 * order. `ensureWebhook` must have run for the channel at least once this
 * process (it is called by the event handlers before sending).
 */
export async function send(
  channelId: string,
  chunks: readonly string[],
  username: string,
  avatarUrl: string,
): Promise<string[]> {
  const sanitized = sanitizeUsername(username);
  const messageIds: string[] = [];

  for (const chunk of chunks) {
    const message = await withWebhookRetry(channelId, (client) =>
      client.send({
        content: chunk,
        username: sanitized,
        avatarURL: avatarUrl,
        allowedMentions: { parse: ['users'] },
      }),
    );
    messageIds.push(message.id);
  }

  return messageIds;
}

/** Edits one delivered chunk, refreshing an unknown/deleted webhook once. */
export async function editCopy(
  channelId: string,
  targetMessageId: string,
  content: string,
  guild?: Guild,
): Promise<void> {
  await withWebhookRetry(
    channelId,
    (client) => client.editMessage(targetMessageId, { content }),
    guild,
  );
}

/** Deletes one delivered chunk, refreshing an unknown/deleted webhook once. */
export async function deleteCopy(
  channelId: string,
  targetMessageId: string,
  guild?: Guild,
): Promise<void> {
  await withWebhookRetry(
    channelId,
    (client) => client.deleteMessage(targetMessageId),
    guild,
  );
}

/**
 * Best-effort removal of the bot's webhook in a channel (unbind/delete/delete
 * channel). 404s and already-gone channels are ignored.
 */
export async function deleteChannelWebhook(guild: Guild, channelId: string): Promise<void> {
  forgetWebhook(channelId);

  try {
    const channel = await guild.channels.fetch(channelId);
    if (channel === null || !('fetchWebhooks' in channel) || typeof channel.fetchWebhooks !== 'function') {
      return;
    }

    const webhooks = await (channel as unknown as WebhookCapableChannel).fetchWebhooks();
    const own = webhooks.find(
      (webhook: Webhook) => webhook.applicationId === guild.client.user.id,
    );
    await own?.delete('Xem Translator: channel unbound');
  } catch (error) {
    if (!isUnknownWebhookError(error)) {
      console.error(`Failed to delete webhook for channel ${channelId}:`, error);
    }
  }
}
