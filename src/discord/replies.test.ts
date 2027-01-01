import { ComponentType, type Guild, type Message } from 'discord.js';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { db, deleteCopy, insertCopy } from '@/db/index.js';
import { buildReplyPrefix } from '@/sync/pipeline.js';
import {
  ATTACHMENT_QUOTE_LABEL,
  EMPTY_QUOTE_LABEL,
  REPLY_CACHE_MAX_ENTRIES,
  STICKER_QUOTE_LABEL,
  clearReplyCache,
  forgetCopy,
  rememberCopy,
  replyLinkFor,
  resolveReply,
  snippetForMessage,
} from '@/discord/replies.js';

interface FakeChannel {
  name: string;
  messages: { fetch: Mock };
}

function guildFor(channels: Record<string, FakeChannel>): Guild {
  return {
    channels: {
      cache: new Map(Object.entries(channels)),
      fetch: vi.fn(async (id: string) => channels[id] ?? null),
    },
    members: {
      cache: new Map([['1', { displayName: 'Alice' }]]),
      fetch: vi.fn(async () => null),
    },
    roles: { cache: new Map([['9', { name: 'Mods' }]]) },
    client: { users: { cache: new Map(), fetch: vi.fn(async () => null) } },
  } as unknown as Guild;
}

function fakeMessage(options: {
  id?: string;
  content?: string;
  channelId?: string;
  authorId?: string;
  attachments?: Array<{ id: string; url: string }>;
  stickers?: Array<{ id: string }>;
  referenceId?: string | null;
  guild: Guild;
  referenced?: Message;
  components?: Array<{ type: ComponentType; content?: string }>;
}): Message {
  const channel = {
    id: options.channelId ?? 'channel',
    messages: {
      fetch: vi.fn(async () => {
        if (options.referenced === undefined) throw new Error('missing');
        return options.referenced;
      }),
    },
  };
  return {
    id: options.id ?? 'message',
    content: options.content ?? 'hello',
    channelId: channel.id,
    channel,
    guild: options.guild,
    author: { id: options.authorId ?? 'author' },
    attachments: new Map(
      (options.attachments ?? []).map((attachment) => [attachment.id, attachment]),
    ),
    stickers: new Map((options.stickers ?? []).map((sticker) => [sticker.id, sticker])),
    components: options.components ?? [],
    reference: options.referenceId ? { messageId: options.referenceId } : null,
    partial: false,
  } as unknown as Message;
}

beforeEach(() => {
  db.exec('DELETE FROM copies;');
  clearReplyCache();
});

describe('resolveReply', () => {
  it('uses the referenced message author and content for a normal reply', async () => {
    const referenced = fakeMessage({
      id: 'ref',
      content: 'hi <@1> in <#2> <@&9>',
      channelId: 'source',
      authorId: 'ref-author',
      guild: guildFor({ source: { name: 'source', messages: { fetch: vi.fn() } } }),
    });
    const guild = guildFor({
      source: {
        name: 'source',
        messages: { fetch: vi.fn(async () => referenced) },
      },
    });
    const message = fakeMessage({ referenceId: 'ref', guild, referenced });

    const reply = await resolveReply(message);

    expect(reply).toEqual({
      authorId: 'ref-author',
      sourceChannelId: 'source',
      sourceMessageId: 'ref',
      snippet: 'hi @Alice in #2 @Mods',
    });
  });

  it('quotes the original source message when replying to a delivered copy', async () => {
    insertCopy({
      source_message_id: 'source-message',
      source_channel_id: 'source-channel',
      source_author_id: 'source-author',
      target_channel_id: 'target-channel',
      target_message_id: 'ref',
    });
    const sourceMessage = fakeMessage({
      id: 'source-message',
      content: 'hello <@1>',
      channelId: 'source-channel',
      authorId: 'source-author',
      guild: guildFor({}),
    });
    const sourceChannel = {
      name: 'source-channel',
      messages: { fetch: vi.fn(async () => sourceMessage) },
    };
    const guild = guildFor({ 'source-channel': sourceChannel });
    const referenced = fakeMessage({
      id: 'ref',
      content: 'bonjour [[emoji:x]](https://cdn/x)',
      channelId: 'target-channel',
      authorId: 'source-author',
      guild,
    });
    const message = fakeMessage({ referenceId: 'ref', guild, referenced });

    const reply = await resolveReply(message);

    expect(reply).toEqual({
      authorId: 'source-author',
      sourceChannelId: 'source-channel',
      sourceMessageId: 'source-message',
      snippet: 'hello @Alice',
    });
    expect(sourceChannel.messages.fetch).toHaveBeenCalledWith('source-message');
  });

  it('falls back to the copy content when the source fetch fails', async () => {
    insertCopy({
      source_message_id: 'source-message',
      source_channel_id: 'source-channel',
      source_author_id: 'source-author',
      target_channel_id: 'target-channel',
      target_message_id: 'ref',
    });
    const guild = guildFor({
      'source-channel': {
        name: 'source-channel',
        messages: { fetch: vi.fn(async () => { throw new Error('gone'); }) },
      },
    });
    const referenced = fakeMessage({
      id: 'ref',
      content: 'bonjour <:wave:42> [:party:](https://cdn.discordapp.com/emojis/7.webp?size=48)',
      channelId: 'target-channel',
      authorId: 'source-author',
      guild,
    });
    const message = fakeMessage({ referenceId: 'ref', guild, referenced });

    const reply = await resolveReply(message);

    expect(reply).toEqual({
      authorId: 'source-author',
      sourceChannelId: 'source-channel',
      sourceMessageId: 'source-message',
      snippet: 'bonjour :wave: :party:',
    });
  });

  it('reads text display components when a Components V2 copy has no content', async () => {
    const guild = guildFor({});
    const copy = fakeMessage({
      content: '',
      guild,
      components: [{ type: ComponentType.TextDisplay, content: 'bonjour <@1>' }],
    });

    expect(await snippetForMessage(copy, guild)).toBe('bonjour @Alice');
  });

  it('uses non-empty labels for attachment- and sticker-only messages', async () => {
    const guild = guildFor({});
    const attachment = fakeMessage({
      content: '',
      attachments: [{ id: 'a', url: 'https://cdn/x.png' }],
      guild,
    });
    const sticker = fakeMessage({
      content: '',
      stickers: [{ id: 's' }],
      guild,
    });
    const empty = fakeMessage({ content: '', guild });

    expect(await snippetForMessage(attachment, guild)).toBe(ATTACHMENT_QUOTE_LABEL);
    expect(await snippetForMessage(sticker, guild)).toBe(STICKER_QUOTE_LABEL);
    expect(await snippetForMessage(empty, guild)).toBe(EMPTY_QUOTE_LABEL);

    const prefix = buildReplyPrefix({
      guildId: 'g',
      authorId: 'author',
      channelId: 'channel',
      messageId: 'message',
      snippet: ATTACHMENT_QUOTE_LABEL,
    });
    expect(prefix).toBe('> <@author> [attachment](https://discord.com/channels/g/channel/message)\n');
  });
});

describe('replyLinkFor', () => {
  const reply = {
    authorId: 'author',
    sourceChannelId: 'other-channel',
    sourceMessageId: 'source-message',
    snippet: 'hello',
  };

  const copyRow = {
    source_message_id: 'source-message',
    source_channel_id: 'other-channel',
    source_author_id: 'author',
    target_channel_id: 'target-channel',
    target_message_id: 'copy-1',
  };

  const sourceLink = { channelId: 'other-channel', messageId: 'source-message' };

  it('returns the source link when the target is the source channel', () => {
    insertCopy(copyRow);
    expect(replyLinkFor(reply, 'other-channel')).toEqual(sourceLink);
  });

  it('returns the copy delivered to the target channel', () => {
    insertCopy(copyRow);
    expect(replyLinkFor(reply, 'target-channel')).toEqual({
      channelId: 'target-channel',
      messageId: 'copy-1',
    });
  });

  it('falls back to the source link when no copy reached the target', () => {
    expect(replyLinkFor(reply, 'target-channel')).toEqual(sourceLink);
  });

  it('serves cached misses until a copy is remembered', () => {
    expect(replyLinkFor(reply, 'target-channel')).toEqual(sourceLink);
    expect(replyLinkFor(reply, 'target-channel')).toEqual(sourceLink);

    const copy = insertCopy(copyRow);
    expect(replyLinkFor(reply, 'target-channel')).toEqual(sourceLink);

    rememberCopy(copy);
    expect(replyLinkFor(reply, 'target-channel')).toEqual({
      channelId: 'target-channel',
      messageId: 'copy-1',
    });
  });

  it('keeps the oldest copy for the source/target key across chunks', () => {
    rememberCopy({
      id: 1,
      source_message_id: 'source-message',
      source_channel_id: 'other-channel',
      source_author_id: 'author',
      target_channel_id: 'target-channel',
      target_message_id: 'copy-1',
    });
    rememberCopy({
      id: 2,
      source_message_id: 'source-message',
      source_channel_id: 'other-channel',
      source_author_id: 'author',
      target_channel_id: 'target-channel',
      target_message_id: 'copy-2',
    });

    expect(replyLinkFor(reply, 'target-channel')).toEqual({
      channelId: 'target-channel',
      messageId: 'copy-1',
    });
  });

  it('forgets a deleted copy while keeping other cached chunks', () => {
    const first = insertCopy(copyRow);
    const second = insertCopy({ ...copyRow, target_message_id: 'copy-2' });
    rememberCopy(first);
    rememberCopy(second);

    deleteCopy(first.id);
    forgetCopy(first);
    expect(replyLinkFor(reply, 'target-channel')).toEqual({
      channelId: 'target-channel',
      messageId: 'copy-2',
    });

    deleteCopy(second.id);
    forgetCopy(second);
    expect(replyLinkFor(reply, 'target-channel')).toEqual(sourceLink);
  });

  it('evicts the oldest cached copies beyond capacity', () => {
    for (let index = 0; index <= REPLY_CACHE_MAX_ENTRIES; index += 1) {
      rememberCopy({
        id: index,
        source_message_id: `source-${index}`,
        source_channel_id: 'other-channel',
        source_author_id: 'author',
        target_channel_id: 'target-channel',
        target_message_id: `copy-${index}`,
      });
    }

    expect(replyLinkFor({ ...reply, sourceMessageId: 'source-0' }, 'target-channel')).toEqual({
      channelId: 'other-channel',
      messageId: 'source-0',
    });
    expect(replyLinkFor({ ...reply, sourceMessageId: 'source-1000' }, 'target-channel')).toEqual({
      channelId: 'target-channel',
      messageId: 'copy-1000',
    });
  });
});
