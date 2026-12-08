import {
  Events,
  MessageFlags,
  MessageType,
  StickerType,
  type Client,
  type DMChannel,
  type Guild,
  type Message,
  type NonThreadGuildBasedChannel,
  type PartialMessage,
  type ReadonlyCollection,
  type Snowflake,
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
  getCopiesByTargetMessage,
  getGroupChannels,
  insertCopy,
  type Channel,
  type Copy,
} from '../db/index.js';
import { buildSyncedParts, type SyncedPartsInput } from '../sync/pipeline.js';
import { resolveSnippet, type SnippetLookups } from '../sync/render.js';
import type { TranslationProvider } from '../translate/provider.js';
import {
  deleteChannelWebhook,
  deleteCopy as deleteWebhookCopy,
  editCopy,
  ensureWebhook,
  isUnknownWebhookError,
  send,
} from './webhooks.js';

interface ResolvedReply {
  authorId: string;
  channelId: string;
  messageId: string;
  snippet: string;
}

function isIgnored(message: Message): boolean {
  return (
    message.guild === null ||
    message.author.bot ||
    message.webhookId !== null ||
    message.channel.isThread() ||
    message.system ||
    (message.type !== MessageType.Default && message.type !== MessageType.Reply) ||
    (message.content === '' && message.attachments.size === 0 && message.stickers.size === 0)
  );
}

/** Cache-first entity lookups for reply snippets; failures yield undefined. */
function snippetLookups(guild: Guild): SnippetLookups {
  return {
    async user(id) {
      const member =
        guild.members.cache.get(id) ??
        (await guild.members.fetch(id).catch(() => null));
      if (member !== null) return member.displayName;

      const user =
        guild.client.users.cache.get(id) ??
        (await guild.client.users.fetch(id).catch(() => null));
      return user === null ? undefined : (user.globalName ?? user.username);
    },
    async channel(id) {
      const cached = guild.channels.cache.get(id);
      if (cached !== undefined) return cached.name;
      const fetched = await guild.channels.fetch(id).catch(() => null);
      return fetched?.name;
    },
    role(id) {
      return guild.roles.cache.get(id)?.name;
    },
  };
}

async function resolveReply(message: Message): Promise<ResolvedReply | null> {
  const referenceId = message.reference?.messageId;
  if (!referenceId) return null;

  const guild = message.guild;
  if (guild === null) return null;

  let referenced: Message;
  try {
    referenced = await message.channel.messages.fetch(referenceId);
  } catch {
    return null;
  }

  const snippet = await resolveSnippet(referenced.content, snippetLookups(guild));
  const [copy] = getCopiesByTargetMessage(referenceId);
  if (copy !== undefined) {
    return {
      authorId: copy.source_author_id,
      channelId: copy.source_channel_id,
      messageId: copy.source_message_id,
      snippet,
    };
  }

  return {
    authorId: referenced.author.id,
    channelId: referenced.channelId,
    messageId: referenced.id,
    snippet,
  };
}

function syncedInput(
  message: Message,
  guildId: string,
  from: string,
  to: string,
  reply: ResolvedReply | null,
): SyncedPartsInput {
  const isVoiceMessage = message.flags.has(MessageFlags.IsVoiceMessage);
  const base = {
    content: message.content,
    attachments: [...message.attachments.values()].map((attachment) => ({
      name: attachment.name,
      url: attachment.url,
      ...(isVoiceMessage ? { voice: true, duration: attachment.duration } : {}),
    })),
    stickers: [...message.stickers.values()]
      .filter((sticker) => sticker.type !== StickerType.Standard)
      .map((sticker) => ({
        id: sticker.id,
        name: sticker.name,
        format: sticker.format,
      })),
    from,
    to,
  };

  return reply === null ? { ...base, replyPrefix: '' } : { ...base, reply: { guildId, ...reply } };
}

function identity(message: Message): { username: string; avatarUrl: string } {
  return {
    username: message.member?.displayName ?? message.author.displayName,
    avatarUrl: message.author.displayAvatarURL({ extension: 'png', size: 128 }),
  };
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
  provider: TranslationProvider,
): Promise<void> {
  await ensureWebhook(message.guild!, target.channel_id);

  const { username, avatarUrl } = identity(message);
  const parts = await buildSyncedParts(
    syncedInput(message, guildId, source.lang, target.lang, reply),
    provider,
  );
  const messageIds = await send(target.channel_id, parts.chunks, username, avatarUrl);

  for (const targetMessageId of messageIds) {
    insertCopy({
      source_message_id: message.id,
      source_channel_id: message.channelId,
      source_author_id: message.author.id,
      target_channel_id: target.channel_id,
      target_message_id: targetMessageId,
    });
  }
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

  await Promise.allSettled(
    targets.map(async (target) => {
      try {
        await syncToTarget(message, guild.id, source, target, reply, provider);
      } catch (error) {
        await reportFailure(message, target.channel_id, error);
      }
    }),
  );
}

export async function handleMessageUpdate(
  _oldMessage: Message | PartialMessage,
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

  if (isIgnored(message)) return;
  const guild = message.guild;
  if (guild === null) return;

  const source = getChannel(message.channelId);
  if (source === undefined) return;

  const copies = getCopiesBySourceMessage(message.id);
  if (copies.length === 0) return;

  const reply = await resolveReply(message);
  const copiesByTarget = new Map<string, Copy[]>();
  for (const copy of copies) {
    const list = copiesByTarget.get(copy.target_channel_id) ?? [];
    list.push(copy);
    copiesByTarget.set(copy.target_channel_id, list);
  }

  await Promise.allSettled(
    [...copiesByTarget.entries()].map(async ([targetChannelId, rows]) => {
      try {
        await updateTarget(message, guild.id, source, targetChannelId, rows, reply, provider);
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
  provider: TranslationProvider,
): Promise<void> {
  const target = getChannel(targetChannelId);
  if (target === undefined) return;

  await ensureWebhook(message.guild!, targetChannelId);

  const { username, avatarUrl } = identity(message);
  const parts = await buildSyncedParts(
    syncedInput(message, guildId, source.lang, target.lang, reply),
    provider,
  );

  const shared = Math.min(rows.length, parts.chunks.length);
  for (let index = 0; index < shared; index += 1) {
    const row = rows[index]!;
    await editCopy(
      targetChannelId,
      row.target_message_id,
      parts.chunks[index]!,
      message.guild ?? undefined,
    );
  }

  for (const row of rows.slice(shared)) {
    try {
      await deleteWebhookCopy(
        targetChannelId,
        row.target_message_id,
        message.guild ?? undefined,
      );
    } catch (error) {
      if (!isUnknownWebhookError(error)) {
        console.error(`Failed to delete surplus copy ${row.target_message_id}:`, error);
      }
    }
    deleteCopyRow(row.id);
  }

  const surplus = parts.chunks.slice(shared);
  if (surplus.length > 0) {
    const messageIds = await send(targetChannelId, surplus, username, avatarUrl);
    for (const targetMessageId of messageIds) {
      insertCopy({
        source_message_id: message.id,
        source_channel_id: message.channelId,
        source_author_id: message.author.id,
        target_channel_id: targetChannelId,
        target_message_id: targetMessageId,
      });
    }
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
    } catch (error) {
      if (!isUnknownWebhookError(error)) {
        console.error(`Failed to delete copy ${row.target_message_id}:`, error);
      }
    }
    deleteCopyRow(row.id);
  }
}

export async function handleMessageDelete(message: Message | PartialMessage): Promise<void> {
  const sourceCopies = getCopiesBySourceMessage(message.id);
  if (sourceCopies.length > 0) {
    await deleteSourceCopies(message.id, guildForMessage(message));
    return;
  }

  // Deleting a delivered copy never cascades to its source or sibling copies.
  deleteCopiesByTargetMessage(message.id);
}

export async function handleMessageDeleteBulk(
  messages: ReadonlyCollection<Snowflake, Message<true> | PartialMessage<true>>,
): Promise<void> {
  for (const message of messages.values()) {
    const sourceCopies = getCopiesBySourceMessage(message.id);
    if (sourceCopies.length > 0) {
      await deleteSourceCopies(message.id, guildForMessage(message));
    } else {
      deleteCopiesByTargetMessage(message.id);
    }
  }
}

export async function handleChannelDelete(
  channel: DMChannel | NonThreadGuildBasedChannel,
): Promise<void> {
  if (channel.isDMBased()) return;

  const binding = getChannel(channel.id);
  deleteChannel(channel.id);
  await deleteChannelWebhook(channel.guild, channel.id);
  deleteCopiesByChannel(channel.id);

  if (binding !== undefined && countGroupChannels(binding.group_id) === 0) {
    deleteGroup(binding.group_id);
  }
}

/** Registers message/channel handlers; event failures are logged, never fatal. */
export function registerEventHandlers(client: Client, provider: TranslationProvider): void {
  client.on(Events.MessageCreate, (message) => {
    void handleMessageCreate(message, provider).catch((error: unknown) =>
      console.error('messageCreate handler failed:', error),
    );
  });

  client.on(Events.MessageUpdate, (_oldMessage, newMessage) => {
    void handleMessageUpdate(_oldMessage, newMessage, provider).catch((error: unknown) =>
      console.error('messageUpdate handler failed:', error),
    );
  });

  client.on(Events.MessageDelete, (message) => {
    void handleMessageDelete(message).catch((error: unknown) =>
      console.error('messageDelete handler failed:', error),
    );
  });

  client.on(Events.MessageBulkDelete, (messages) => {
    void handleMessageDeleteBulk(messages).catch((error: unknown) =>
      console.error('messageDeleteBulk handler failed:', error),
    );
  });

  client.on(Events.ChannelDelete, (channel) => {
    void handleChannelDelete(channel).catch((error: unknown) =>
      console.error('channelDelete handler failed:', error),
    );
  });
}
