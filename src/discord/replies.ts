import { ComponentType, type Guild, type Message } from 'discord.js';
import {
  getCopyBySourceAndTarget,
  getCopyByTargetMessage,
  type Copy,
} from '@/db/index.js';
import { resolveSnippet, type SnippetLookups } from '@/sync/render.js';
import { resolveGuildChannel } from '@/discord/channels.js';

export interface ResolvedReply {
  authorId: string;
  sourceChannelId: string;
  sourceMessageId: string;
  snippet: string;
}

/** Jump link target for a reply quote in one channel. */
export interface ReplyLink {
  channelId: string;
  messageId: string;
}

/**
 * Per-process bound on cached copy lookups. Both key namespaces share it, so a
 * delivered message costs at most two entries.
 */
export const REPLY_CACHE_MAX_ENTRIES = 1_000;

/** `Copy` values are cached under `target:<messageId>` and source/target keys. */
const copyCache = new Map<string, Copy | null>();

/** Fallback quote labels, wrapped in `[]` by the pipeline's reply prefix. */
export const ATTACHMENT_QUOTE_LABEL = 'attachment';
export const STICKER_QUOTE_LABEL = 'sticker';
export const EMPTY_QUOTE_LABEL = 'message';

function targetKey(messageId: string): string {
  return `target:${messageId}`;
}

function sourceKey(sourceMessageId: string, targetChannelId: string): string {
  return `source:${sourceMessageId}:${targetChannelId}`;
}

/** Drops oldest entries (Map insertion order) until the cache fits again. */
function evictCopies(): void {
  for (const key of copyCache.keys()) {
    if (copyCache.size <= REPLY_CACHE_MAX_ENTRIES) break;
    copyCache.delete(key);
  }
}

/** Bumps recency on a hit; a miss stores `null` so repeated misses skip SQL. */
function cachedCopy(key: string, load: () => Copy | undefined): Copy | undefined {
  const cached = copyCache.get(key);
  if (cached !== undefined) {
    copyCache.delete(key);
    copyCache.set(key, cached);
    return cached ?? undefined;
  }

  const copy = load() ?? null;
  copyCache.set(key, copy);
  evictCopies();
  return copy ?? undefined;
}

/**
 * Primes both lookup keys with a just-delivered copy, overwriting a cached
 * `null` so later replies to it resolve immediately. The source/target key must
 * keep the oldest chunk: a DB lookup returns `ORDER BY id ASC LIMIT 1`, and a
 * multi-chunk source records later chunks under the same key.
 */
export function rememberCopy(copy: Copy): void {
  copyCache.delete(targetKey(copy.target_message_id));
  copyCache.set(targetKey(copy.target_message_id), copy);

  const key = sourceKey(copy.source_message_id, copy.target_channel_id);
  const existing = copyCache.get(key);
  if (existing === undefined || existing === null || existing.id > copy.id) {
    copyCache.delete(key);
    copyCache.set(key, copy);
  }

  evictCopies();
}

/** Drops cached lookups for a copy row that was deleted from the database. */
export function forgetCopy(copy: Copy): void {
  const target = targetKey(copy.target_message_id);
  if (copyCache.get(target)?.id === copy.id) copyCache.delete(target);

  const key = sourceKey(copy.source_message_id, copy.target_channel_id);
  if (copyCache.get(key)?.id === copy.id) copyCache.delete(key);
}

/** Forgets every cached copy lookup (tests and bulk copy cleanup). */
export function clearReplyCache(): void {
  copyCache.clear();
}

/**
 * Jump link for quoting `reply` in `targetChannelId`: the copy delivered there
 * when one is known, else the source message itself.
 */
export function replyLinkFor(reply: ResolvedReply, targetChannelId: string): ReplyLink {
  if (targetChannelId === reply.sourceChannelId) {
    return { channelId: reply.sourceChannelId, messageId: reply.sourceMessageId };
  }

  const copy = cachedCopy(sourceKey(reply.sourceMessageId, targetChannelId), () =>
    getCopyBySourceAndTarget(reply.sourceMessageId, targetChannelId),
  );
  if (copy === undefined) {
    return { channelId: reply.sourceChannelId, messageId: reply.sourceMessageId };
  }
  return { channelId: targetChannelId, messageId: copy.target_message_id };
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
      return (await resolveGuildChannel(guild, id))?.name;
    },
    role(id) {
      return guild.roles.cache.get(id)?.name;
    },
  };
}

/** Copies with attachments/stickers store their text in Components V2 text displays. */
function messageText(message: Message): string {
  if (message.content !== '') return message.content;

  const parts: string[] = [];
  for (const component of message.components ?? []) {
    if (
      component.type === ComponentType.TextDisplay &&
      typeof component.content === 'string' &&
      component.content !== ''
    ) {
      parts.push(component.content);
    }
  }
  return parts.join('\n');
}

/**
 * Resolves a message's content to a non-empty quote label. Attachment- and
 * sticker-only messages flatten to `''`, which would otherwise render an empty
 * Markdown link label.
 */
export async function snippetForMessage(message: Message, guild: Guild): Promise<string> {
  const snippet = await resolveSnippet(messageText(message), snippetLookups(guild));
  if (snippet !== '') return snippet;

  if (message.attachments.size > 0) return ATTACHMENT_QUOTE_LABEL;
  if (message.stickers.size > 0) return STICKER_QUOTE_LABEL;
  return EMPTY_QUOTE_LABEL;
}

async function fetchSourceMessage(guild: Guild, copy: Copy): Promise<Message | null> {
  const channel = await resolveGuildChannel(guild, copy.source_channel_id);
  if (channel === null || !('messages' in channel)) return null;

  return channel.messages.fetch(copy.source_message_id).catch(() => null);
}

/**
 * Builds the reply quote for a message. When the reference points at a
 * delivered copy, the quote comes from the original source message so it is not
 * the copy's translated/rendered Markdown translated a second time. The author
 * and source message always come from the root source; `replyLinkFor` picks the
 * per-target jump link.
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

  const copy = cachedCopy(targetKey(referenceId), () => getCopyByTargetMessage(referenceId));
  if (copy === undefined) {
    return {
      authorId: referenced.author.id,
      sourceChannelId: referenced.channelId,
      sourceMessageId: referenced.id,
      snippet: await snippetForMessage(referenced, guild),
    };
  }

  const source = await fetchSourceMessage(guild, copy);
  return {
    authorId: copy.source_author_id,
    sourceChannelId: copy.source_channel_id,
    sourceMessageId: copy.source_message_id,
    snippet: await snippetForMessage(source ?? referenced, guild),
  };
}
