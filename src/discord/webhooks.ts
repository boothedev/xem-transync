import {
  ComponentType,
  MessageFlags,
  Routes,
  WebhookClient,
  type Guild,
  type NewsChannel,
  type TextChannel,
  type Webhook,
} from 'discord.js';
import { deleteWebhook, getWebhook, upsertWebhook } from '@/db/index.js';
import type { SyncedChunk } from '@/sync/pipeline.js';
import {
  isBenignWebhookCleanupError,
  isUnknownWebhookError,
} from '@/discord/webhook-errors.js';

export {
  isBenignWebhookCleanupError,
  isGoneError,
  isUnknownChannelError,
  isUnknownMessageError,
  isUnknownWebhookError,
} from '@/discord/webhook-errors.js';

export const WEBHOOK_NAME = 'Xem Translator';

type WebhookCapableChannel = TextChannel | NewsChannel;

interface WebhookEntry {
  client: WebhookClient;
  guild?: Guild;
}

const webhookCache = new Map<string, WebhookEntry>();
const webhookInFlight = new Map<string, Promise<WebhookClient>>();

/** Clears the in-process client/cache state (used by tests and on explicit reset). */
export function clearWebhookCache(): void {
  webhookCache.clear();
  webhookInFlight.clear();
}

/** Discord rejects webhook usernames containing these substrings. */
export function sanitizeUsername(username: string): string {
  return username.replace(/clyde/gi, '•').replace(/discord/gi, '•');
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

function reusableWebhook(webhooks: readonly Webhook[], botId: string): Webhook | undefined {
  return webhooks.find(
    (webhook: Webhook) =>
      webhook.applicationId === botId &&
      webhook.name === WEBHOOK_NAME &&
      Boolean(webhook.token),
  );
}

async function openWebhook(guild: Guild, channelId: string): Promise<WebhookClient> {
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
  const webhook =
    reusableWebhook([...existing.values()], guild.client.user.id) ??
    (await webhookChannel.createWebhook({ name: WEBHOOK_NAME }));

  if (!webhook.token) {
    throw new Error(`Discord did not return a token for the webhook in channel ${channelId}`);
  }

  upsertWebhook(channelId, webhook.id, webhook.token);
  return remember(channelId, { id: webhook.id, token: webhook.token }, guild);
}

/**
 * Returns a webhook client for a channel, reusing the bot's existing
 * `WEBHOOK_NAME` webhook when possible and creating one otherwise. Concurrent
 * calls for the same channel share one creation, so only one webhook (and one
 * stored token) exists even for simultaneous first messages.
 */
export function ensureWebhook(guild: Guild, channelId: string): Promise<WebhookClient> {
  const cached = webhookCache.get(channelId);
  if (cached) {
    cached.guild ??= guild;
    return Promise.resolve(cached.client);
  }

  const pending = webhookInFlight.get(channelId);
  if (pending) return pending;

  const creation = openWebhook(guild, channelId);
  webhookInFlight.set(channelId, creation);

  void creation
    .finally(() => {
      if (webhookInFlight.get(channelId) === creation) webhookInFlight.delete(channelId);
    })
    .catch(() => undefined);

  return creation;
}

async function withWebhookRetry<T>(
  channelId: string,
  action: (client: WebhookClient) => Promise<T>,
  guild?: Guild,
): Promise<T> {
  const entry = storedEntry(channelId);
  if (entry.guild === undefined && guild !== undefined) entry.guild = guild;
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

export type SentChunkRecorder = (messageId: string) => void;

/**
 * Sends chunks sequentially through a channel's webhook, returning their ids in
 * order. `onSent` runs immediately after each successful send so callers can
 * persist a copy row before a later chunk fails. `ensureWebhook` must have run
 * for the channel at least once this process.
 */
export async function send(
  channelId: string,
  chunks: readonly SyncedChunk[],
  username: string,
  avatarUrl: string,
  onSent?: SentChunkRecorder,
): Promise<string[]> {
  const sanitized = sanitizeUsername(username);
  const messageIds: string[] = [];

  for (const chunk of chunks) {
    const message = await withWebhookRetry(channelId, (client) =>
      client.send({
        ...(typeof chunk === 'string'
          ? { content: chunk }
          : {
              components: chunk.components,
              flags: MessageFlags.IsComponentsV2,
            }),
        username: sanitized,
        avatarURL: avatarUrl,
        allowedMentions: { parse: ['users'] },
      }),
    );
    messageIds.push(message.id);
    onSent?.(message.id);
  }

  return messageIds;
}

/** Edits one delivered chunk, refreshing an unknown/deleted webhook once. */
export async function editCopy(
  channelId: string,
  targetMessageId: string,
  chunk: SyncedChunk,
  guild?: Guild,
): Promise<void> {
  await withWebhookRetry(
    channelId,
    async (client) => {
      const existing = await client.fetchMessage(targetMessageId);
      const existingIsComponentsV2 =
        ((existing.flags ?? 0) & MessageFlags.IsComponentsV2) !== 0;

      if (typeof chunk === 'string') {
        if (existingIsComponentsV2) {
          await client.editMessage(targetMessageId, {
            components: [{ type: ComponentType.TextDisplay, content: chunk }],
            flags: MessageFlags.IsComponentsV2,
            allowedMentions: { parse: ['users'] },
          });
          return;
        }
        await client.editMessage(targetMessageId, {
          content: chunk,
          allowedMentions: { parse: ['users'] },
        });
        return;
      }

      if (existingIsComponentsV2) {
        await client.editMessage(targetMessageId, {
          components: chunk.components,
          flags: MessageFlags.IsComponentsV2,
          allowedMentions: { parse: ['users'] },
        });
        return;
      }

      // Once set, the IS_COMPONENTS_V2 flag cannot be removed. Converting an
      // ordinary message requires clearing its content/embeds in the same edit.
      await client.rest.patch(
        Routes.webhookMessage(client.id, client.token, targetMessageId),
        {
          body: {
            content: null,
            embeds: [],
            components: chunk.components,
            flags: MessageFlags.IsComponentsV2,
            allowed_mentions: { parse: ['users'] },
          },
          auth: false,
        },
      );
    },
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
 * Best-effort removal of every bot-owned `WEBHOOK_NAME` webhook in a channel
 * (unbind/delete/delete channel). Missing channels and already-gone webhooks
 * are ignored.
 */
export async function deleteChannelWebhook(guild: Guild, channelId: string): Promise<void> {
  forgetWebhook(channelId);

  try {
    const channel = await guild.channels.fetch(channelId);
    if (channel === null || !('fetchWebhooks' in channel) || typeof channel.fetchWebhooks !== 'function') {
      return;
    }

    const webhooks = await (channel as unknown as WebhookCapableChannel).fetchWebhooks();
    for (const webhook of webhooks.values()) {
      if (webhook.applicationId !== guild.client.user.id || webhook.name !== WEBHOOK_NAME) continue;
      try {
        await webhook.delete('Xem Translator: channel unbound');
      } catch (error) {
        if (!isBenignWebhookCleanupError(error)) {
          console.error(`Failed to delete webhook ${webhook.id} for channel ${channelId}:`, error);
        }
      }
    }
  } catch (error) {
    if (!isBenignWebhookCleanupError(error)) {
      console.error(`Failed to delete webhook for channel ${channelId}:`, error);
    }
  }
}
