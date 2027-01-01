import {
  Events,
  type Client,
  type DMChannel,
  type Guild,
  type Message,
  type NonThreadGuildBasedChannel,
  type PartialMessage,
} from 'discord.js';
import {
  countGroupChannels,
  deleteChannel,
  deleteCopy as deleteCopyRow,
  deleteCopiesByChannel,
  deleteCopiesByTargetMessage,
  deleteGroup,
  getChannel,
  getCopiesBySourceMessage,
  getCopyByTargetMessage,
  getGroupChannels,
  insertCopy,
  type Channel,
  type Copy,
} from '@/db/index.js';
import { buildSyncedParts, type SyncedPartsInput, type SyncedSticker } from '@/sync/pipeline.js';
import type { TranslationProvider } from '@/translate/provider.js';
import { planChunkChanges } from '@/discord/chunk-plan.js';
import { hasSyncedChanges, isIgnored } from '@/discord/filters.js';
import { createKeyedQueue } from '@/discord/message-queue.js';
import {
  clearReplyCache,
  forgetCopy,
  rememberCopy,
  replyLinkFor,
  resolveReply,
  type ResolvedReply,
} from '@/discord/replies.js';
import { isGoneError, isUnknownMessageError } from '@/discord/webhook-errors.js';
import {
  deleteChannelWebhook,
  deleteCopy as deleteWebhookCopy,
  editCopy,
  ensureWebhook,
  send,
} from '@/discord/webhooks.js';

function syncedInput(
  message: Message,
  guildId: string,
  targetChannelId: string,
  stickers: readonly SyncedSticker[],
  from: string,
  to: string,
  reply: ResolvedReply | null,
): SyncedPartsInput {
  const base = {
    content: message.content,
    attachments: [...message.attachments.values()].map((attachment) => ({
      url: attachment.url,
      contentType: attachment.contentType,
    })),
    stickers,
    from,
    to,
  };

  if (reply === null) return { ...base, replyPrefix: '' };

  const link = replyLinkFor(reply, targetChannelId);
  return {
    ...base,
    reply: {
      guildId,
      authorId: reply.authorId,
      channelId: link.channelId,
      messageId: link.messageId,
      snippet: reply.snippet,
    },
  };
}

function identity(message: Message): { username: string; avatarUrl: string } {
  return {
    username: message.member?.displayName ?? message.author.displayName,
    avatarUrl: message.author.displayAvatarURL({ extension: 'png', size: 128 }),
  };
}

function recordCopy(message: Message, targetChannelId: string, targetMessageId: string): void {
  const copy = insertCopy({
    source_message_id: message.id,
    source_channel_id: message.channelId,
    source_author_id: message.author.id,
    target_channel_id: targetChannelId,
    target_message_id: targetMessageId,
  });
  rememberCopy(copy);
}

function untrackCopy(row: Copy): void {
  deleteCopyRow(row.id);
  forgetCopy(row);
}

async function reportFailure(
  message: Message,
  targetChannelId: string,
  error: unknown,
): Promise<void> {
  console.error(`Failed to sync message ${message.id} to channel ${targetChannelId}:`, error);
  if (!message.channel.isSendable()) return;

  const reason = error instanceof Error ? error.message : String(error);
  try {
    await message.channel.send(`⚠️ Couldn't sync to <#${targetChannelId}> — ${reason}`);
  } catch (sendError) {
    console.error('Failed to report sync failure:', sendError);
  }
}

async function syncToTarget(
  message: Message,
  guildId: string,
  source: Channel,
  target: Channel,
  reply: ResolvedReply | null,
  stickers: readonly SyncedSticker[],
  provider: TranslationProvider,
): Promise<void> {
  await ensureWebhook(message.guild!, target.channel_id);

  const { username, avatarUrl } = identity(message);
  const parts = await buildSyncedParts(
    syncedInput(message, guildId, target.channel_id, stickers, source.lang, target.lang, reply),
    provider,
  );

  await send(target.channel_id, parts.chunks, username, avatarUrl, (targetMessageId) => {
    recordCopy(message, target.channel_id, targetMessageId);
  });
}

export async function handleMessageCreate(
  message: Message,
  provider: TranslationProvider,
): Promise<void> {
  if (isIgnored(message)) return;
  const guild = message.guild;
  if (guild === null) return;

  const source = getChannel(message.channelId);
  if (source === undefined) return;

  const targets = getGroupChannels(source.group_id).filter(
    (channel) => channel.channel_id !== message.channelId,
  );
  if (targets.length === 0) return;

  const reply = await resolveReply(message);
  const stickers: SyncedSticker[] = [...message.stickers.values()].map((sticker) => ({
    id: sticker.id,
    name: sticker.name,
    format: sticker.format,
  }));

  await Promise.allSettled(
    targets.map(async (target) => {
      try {
        await syncToTarget(message, guild.id, source, target, reply, stickers, provider);
      } catch (error) {
        await reportFailure(message, target.channel_id, error);
      }
    }),
  );
}

export async function handleMessageUpdate(
  oldMessage: Message | PartialMessage,
  newMessage: Message,
  provider: TranslationProvider,
): Promise<void> {
  let message = newMessage;
  if (message.partial) {
    try {
      message = await message.fetch();
    } catch (error) {
      console.error(`Failed to fetch updated message ${message.id}:`, error);
      return;
    }
  }

  if (!oldMessage.partial && !hasSyncedChanges(oldMessage, message)) return;
  if (isIgnored(message)) return;
  const guild = message.guild;
  if (guild === null) return;

  const source = getChannel(message.channelId);
  if (source === undefined) return;

  const copies = getCopiesBySourceMessage(message.id);
  if (copies.length === 0) return;

  const reply = await resolveReply(message);
  const stickers: SyncedSticker[] = [...message.stickers.values()].map((sticker) => ({
    id: sticker.id,
    name: sticker.name,
    format: sticker.format,
  }));
  const copiesByTarget = new Map<string, Copy[]>();
  for (const copy of copies) {
    const list = copiesByTarget.get(copy.target_channel_id) ?? [];
    list.push(copy);
    copiesByTarget.set(copy.target_channel_id, list);
  }

  await Promise.allSettled(
    [...copiesByTarget.entries()].map(async ([targetChannelId, rows]) => {
      try {
        await updateTarget(message, guild.id, source, targetChannelId, rows, reply, stickers, provider);
      } catch (error) {
        await reportFailure(message, targetChannelId, error);
      }
    }),
  );
}

async function updateTarget(
  message: Message,
  guildId: string,
  source: Channel,
  targetChannelId: string,
  rows: Copy[],
  reply: ResolvedReply | null,
  stickers: readonly SyncedSticker[],
  provider: TranslationProvider,
): Promise<void> {
  const target = getChannel(targetChannelId);
  if (target === undefined || target.group_id !== source.group_id) return;

  await ensureWebhook(message.guild!, targetChannelId);

  const { username, avatarUrl } = identity(message);
  const parts = await buildSyncedParts(
    syncedInput(message, guildId, targetChannelId, stickers, source.lang, target.lang, reply),
    provider,
  );
  const plan = planChunkChanges(rows, parts.chunks.length);
  const missingIndexes = new Set<number>();

  for (const { row, index } of plan.edits) {
    try {
      await editCopy(
        targetChannelId,
        row.target_message_id,
        parts.chunks[index]!,
        message.guild ?? undefined,
      );
    } catch (error) {
      if (!isUnknownMessageError(error)) throw error;
      missingIndexes.add(index);
    }
  }

  if (missingIndexes.size > 0) {
    // A row's delivered message vanished. Rebuild from the first gap instead
    // of appending only that chunk, which would scramble later chunk/row
    // alignment. All-or-nothing: if a later remote delete fails transiently,
    // leave every row in place so a later edit can retry.
    const firstGap = Math.min(...missingIndexes);
    const gapRows = rows.slice(firstGap);

    for (let offset = 0; offset < gapRows.length; offset += 1) {
      const row = gapRows[offset]!;
      if (missingIndexes.has(firstGap + offset)) continue;
      try {
        await deleteWebhookCopy(
          targetChannelId,
          row.target_message_id,
          message.guild ?? undefined,
        );
      } catch (error) {
        if (!isGoneError(error)) throw error;
      }
    }

    for (const row of gapRows) untrackCopy(row);

    const chunksToSend = parts.chunks.slice(firstGap);
    if (chunksToSend.length > 0) {
      await send(targetChannelId, chunksToSend, username, avatarUrl, (targetMessageId) => {
        recordCopy(message, targetChannelId, targetMessageId);
      });
    }
    return;
  }

  for (const row of plan.deletes) {
    try {
      await deleteWebhookCopy(
        targetChannelId,
        row.target_message_id,
        message.guild ?? undefined,
      );
      untrackCopy(row);
    } catch (error) {
      if (isGoneError(error)) {
        untrackCopy(row);
      } else {
        // Keep tracking the row so a later edit can retry the deletion.
        console.error(`Failed to delete surplus copy ${row.target_message_id}:`, error);
      }
    }
  }

  const surplusChunks = parts.chunks.slice(plan.sendFrom);
  if (surplusChunks.length > 0) {
    await send(targetChannelId, surplusChunks, username, avatarUrl, (targetMessageId) => {
      recordCopy(message, targetChannelId, targetMessageId);
    });
  }
}

function guildForMessage(message: Message | PartialMessage): Guild | undefined {
  return (
    message.guild ??
    (message.guildId === null ? undefined : message.client.guilds.cache.get(message.guildId))
  );
}

async function deleteSourceCopies(messageId: string, guild?: Guild): Promise<void> {
  for (const row of getCopiesBySourceMessage(messageId)) {
    try {
      await deleteWebhookCopy(row.target_channel_id, row.target_message_id, guild);
      untrackCopy(row);
    } catch (error) {
      if (isGoneError(error)) {
        untrackCopy(row);
      } else {
        // Keep the row: a failed remote deletion must not silently untrack a
        // message that may still be visible in the target channel.
        console.error(`Failed to delete copy ${row.target_message_id}:`, error);
      }
    }
  }
}

export async function handleMessageDelete(message: Message | PartialMessage): Promise<void> {
  const sourceCopies = getCopiesBySourceMessage(message.id);
  if (sourceCopies.length > 0) {
    await deleteSourceCopies(message.id, guildForMessage(message));
    return;
  }

  // Deleting a delivered copy never cascades to its source or sibling copies.
  const copy = getCopyByTargetMessage(message.id);
  deleteCopiesByTargetMessage(message.id);
  if (copy !== undefined) forgetCopy(copy);
}

export async function handleChannelDelete(
  channel: DMChannel | NonThreadGuildBasedChannel,
): Promise<void> {
  if (channel.isDMBased()) return;

  const binding = getChannel(channel.id);
  deleteChannel(channel.id);
  await deleteChannelWebhook(channel.guild, channel.id);
  deleteCopiesByChannel(channel.id);
  clearReplyCache();

  if (binding !== undefined && countGroupChannels(binding.group_id) === 0) {
    deleteGroup(binding.group_id);
  }
}

/** Registers message/channel handlers; event failures are logged, never fatal. */
export function registerEventHandlers(client: Client, provider: TranslationProvider): void {
  const queue = createKeyedQueue();
  const logFailure =
    (event: string) =>
    (error: unknown): void =>
      console.error(`${event} handler failed:`, error);

  client.on(Events.MessageCreate, (message) => {
    void queue(message.id, () => handleMessageCreate(message, provider)).catch(
      logFailure('messageCreate'),
    );
  });

  client.on(Events.MessageUpdate, (oldMessage, newMessage) => {
    void queue(newMessage.id, () =>
      handleMessageUpdate(oldMessage, newMessage, provider),
    ).catch(logFailure('messageUpdate'));
  });

  client.on(Events.MessageDelete, (message) => {
    void queue(message.id, () => handleMessageDelete(message)).catch(
      logFailure('messageDelete'),
    );
  });

  client.on(Events.MessageBulkDelete, (messages) => {
    for (const message of messages.values()) {
      void queue(message.id, () => handleMessageDelete(message)).catch(
        logFailure('messageDeleteBulk'),
      );
    }
  });

  client.on(Events.ChannelDelete, (channel) => {
    void handleChannelDelete(channel).catch(logFailure('channelDelete'));
  });
}
