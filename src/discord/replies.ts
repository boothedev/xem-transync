import type { Guild, Message } from 'discord.js';
import { getCopiesByTargetMessage, type Copy } from '../db/index.js';
import { resolveSnippet, type SnippetLookups } from '../sync/render.js';

export interface ResolvedReply {
  authorId: string;
  channelId: string;
  messageId: string;
  snippet: string;
}

/** Fallback quote labels, wrapped in `[]` by the pipeline's reply prefix. */
export const ATTACHMENT_QUOTE_LABEL = 'attachment';
export const STICKER_QUOTE_LABEL = 'sticker';
export const EMPTY_QUOTE_LABEL = 'message';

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

/**
 * Resolves a message's content to a non-empty quote label. Attachment- and
 * sticker-only messages flatten to `''`, which would otherwise render an empty
 * Markdown link label.
 */
export async function snippetForMessage(message: Message, guild: Guild): Promise<string> {
  const snippet = await resolveSnippet(message.content, snippetLookups(guild));
  if (snippet !== '') return snippet;

  if (message.attachments.size > 0) return ATTACHMENT_QUOTE_LABEL;
  if (message.stickers.size > 0) return STICKER_QUOTE_LABEL;
  return EMPTY_QUOTE_LABEL;
}

async function fetchSourceMessage(guild: Guild, copy: Copy): Promise<Message | null> {
  const channel =
    guild.channels.cache.get(copy.source_channel_id) ??
    (await guild.channels.fetch(copy.source_channel_id).catch(() => null));
  if (channel === null || !('messages' in channel)) return null;

  return channel.messages.fetch(copy.source_message_id).catch(() => null);
}

/**
 * Builds the reply quote for a message. When the reference points at a
 * delivered copy, the quote comes from the original source message so it is not
 * the copy's translated/rendered Markdown translated a second time. The
 * author/jump-link mapping always points at the source.
 */
export async function resolveReply(message: Message): Promise<ResolvedReply | null> {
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

  const [copy] = getCopiesByTargetMessage(referenceId);
  if (copy === undefined) {
    return {
      authorId: referenced.author.id,
      channelId: referenced.channelId,
      messageId: referenced.id,
      snippet: await snippetForMessage(referenced, guild),
    };
  }

  const source = await fetchSourceMessage(guild, copy);
  return {
    authorId: copy.source_author_id,
    channelId: copy.source_channel_id,
    messageId: copy.source_message_id,
    snippet: await snippetForMessage(source ?? referenced, guild),
  };
}
