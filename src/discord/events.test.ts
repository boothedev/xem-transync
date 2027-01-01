import {
  Events,
  MessageType,
  StickerFormatType,
  type Client,
  type Guild,
  type Message,
  type NonThreadGuildBasedChannel,
} from 'discord.js';
import { setTimeout as delay } from 'node:timers/promises';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

const wh = vi.hoisted(() => {
  let sequence = 0;
  const defaultSend = async (
    _channelId: string,
    chunks: readonly string[],
    _username: string,
    _avatarUrl: string,
    onSent?: (messageId: string) => void,
  ): Promise<string[]> => {
    const ids: string[] = [];
    for (let index = 0; index < chunks.length; index += 1) {
      const id = `sent-${++sequence}`;
      ids.push(id);
      onSent?.(id);
    }
    return ids;
  };

  return {
    ensureWebhook: vi.fn(async (_guild: unknown, _channelId: string): Promise<unknown> => ({})),
    send: vi.fn(defaultSend),
    editCopy: vi.fn(async (_channelId: string, _targetMessageId: string): Promise<void> => undefined),
    deleteCopy: vi.fn(async (_channelId: string, _targetMessageId: string): Promise<void> => undefined),
    deleteChannelWebhook: vi.fn(async (_guild: unknown, _channelId: string): Promise<void> => undefined),
    defaultSend,
    resetSequence: () => {
      sequence = 0;
    },
  };
});

vi.mock('@/discord/webhooks.js', () => wh);

import {
  db,
  getChannel,
  getCopiesBySourceMessage,
  getGroupsByGuild,
  insertCopy,
  insertGroup,
  upsertChannel,
} from '@/db/index.js';
import type { TranslationProvider } from '@/translate/provider.js';
import {
  handleChannelDelete,
  handleMessageCreate,
  handleMessageDelete,
  handleMessageUpdate,
  registerEventHandlers,
} from '@/discord/events.js';
import { clearReplyCache } from '@/discord/replies.js';

const SOURCE = 'chan-en';
const TARGET = 'chan-fr';
const TARGET_2 = 'chan-ru';

/** ES2022's lib does not expose Promise.withResolvers. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolver) => {
    resolve = resolver;
  });
  return { promise, resolve };
}

function makeGuild(channelCache: Map<string, FakeChannel> = new Map()): Guild {
  return {
    id: 'guild-1',
    client: {
      users: { cache: new Map(), fetch: vi.fn(async () => null) },
      guilds: { cache: new Map() },
    },
    members: { cache: new Map(), fetch: vi.fn(async () => null) },
    roles: { cache: new Map() },
    channels: {
      cache: channelCache,
      fetch: vi.fn(async (id: string) => channelCache.get(id) ?? null),
    },
  } as unknown as Guild;
}

interface FakeChannel {
  id: string;
  name: string;
  isThread: () => boolean;
  isSendable: () => boolean;
  send: Mock;
  messages: { fetch: Mock };
}

function makeChannel(id: string): FakeChannel {
  return {
    id,
    name: id,
    isThread: () => false,
    isSendable: () => true,
    send: vi.fn(async () => undefined),
    messages: { fetch: vi.fn(async () => { throw new Error('not found'); }) },
  };
}

function makeMessage(options: {
  id?: string;
  content?: string;
  guild: Guild;
  channel?: FakeChannel;
  authorId?: string;
  attachments?: Array<{ id: string; url: string; contentType?: string | null }>;
  stickers?: Array<{ id: string; name: string; format: number }>;
  referenceId?: string | null;
  old?: Message;
}): Message {
  const channel = options.channel ?? makeChannel(SOURCE);
  const partial = false;
  return {
    id: options.id ?? 'message-1',
    content: options.content ?? 'hello',
    guild: options.guild,
    guildId: options.guild.id,
    channel,
    channelId: channel.id,
    author: {
      id: options.authorId ?? 'author-1',
      bot: false,
      displayName: 'Author',
      displayAvatarURL: () => 'https://cdn/avatar.png',
    },
    member: { displayName: 'Author' },
    webhookId: null,
    system: false,
    type: MessageType.Default,
    partial,
    attachments: new Map(
      (options.attachments ?? []).map((attachment) => [attachment.id, attachment]),
    ),
    stickers: new Map((options.stickers ?? []).map((sticker) => [sticker.id, sticker])),
    reference: options.referenceId ? { messageId: options.referenceId } : null,
    fetch: vi.fn(async () => options.old ?? undefined),
  } as unknown as Message;
}

function setupGroup(targets: string[] = [TARGET]): void {
  const group = insertGroup('guild-1', 'team');
  upsertChannel('guild-1', SOURCE, group.id, 'en');
  for (const target of targets) upsertChannel('guild-1', target, group.id, 'fr');
}

function fakeProvider(
  implementation: (segments: readonly string[]) => Promise<string[]> = async (segments) => [
    ...segments,
  ],
): { provider: TranslationProvider; translate: Mock } {
  const translate = vi.fn(implementation);
  return {
    provider: { name: 'fake', languages: new Map(), translate } as TranslationProvider,
    translate,
  };
}

type Handler = (...args: unknown[]) => void;

function fakeClient(): { client: Client; handlers: Map<string, Handler> } {
  const handlers = new Map<string, Handler>();
  const client = {
    on: vi.fn((event: string, handler: Handler) => {
      handlers.set(event, handler);
    }),
  } as unknown as Client;
  return { client, handlers };
}

async function drain(rounds = 12): Promise<void> {
  for (let index = 0; index < rounds; index += 1) await delay(0);
}

beforeEach(() => {
  db.exec('DELETE FROM copies; DELETE FROM webhooks; DELETE FROM channels; DELETE FROM groups;');
  clearReplyCache();
  wh.ensureWebhook.mockReset();
  wh.ensureWebhook.mockResolvedValue({});
  wh.send.mockReset();
  wh.send.mockImplementation(wh.defaultSend);
  wh.editCopy.mockReset();
  wh.editCopy.mockResolvedValue(undefined);
  wh.deleteCopy.mockReset();
  wh.deleteCopy.mockResolvedValue(undefined);
  wh.deleteChannelWebhook.mockReset();
  wh.deleteChannelWebhook.mockResolvedValue(undefined);
  wh.resetSequence();
});

describe('handleMessageCreate', () => {
  it('does nothing for a channel that is not bound', async () => {
    const guild = makeGuild();
    const { provider, translate } = fakeProvider();
    const message = makeMessage({ guild, content: 'hello' });

    await handleMessageCreate(message, provider);

    expect(translate).not.toHaveBeenCalled();
    expect(wh.send).not.toHaveBeenCalled();
  });

  it('translates to each target and records the delivered chunk', async () => {
    setupGroup([TARGET]);
    const guild = makeGuild();
    const { provider, translate } = fakeProvider(async (segments) =>
      segments.map((segment) => `fr:${segment}`),
    );
    const message = makeMessage({ guild, content: 'hello' });

    await handleMessageCreate(message, provider);

    expect(translate).toHaveBeenCalledWith(['hello'], 'en', 'fr');
    expect(wh.send).toHaveBeenCalledWith(
      TARGET,
      ['fr:hello'],
      'Author',
      'https://cdn/avatar.png',
      expect.any(Function),
    );
    expect(getCopiesBySourceMessage('message-1')).toEqual([
      expect.objectContaining({
        source_message_id: 'message-1',
        source_channel_id: SOURCE,
        source_author_id: 'author-1',
        target_channel_id: TARGET,
        target_message_id: 'sent-1',
      }),
    ]);
  });

  it('sends component chunks when a message has attachments, with content types preserved', async () => {
    setupGroup([TARGET]);
    const guild = makeGuild();
    const { provider } = fakeProvider();
    const message = makeMessage({
      guild,
      content: 'photo',
      attachments: [
        {
          id: 'att-1',
          url: 'https://cdn.discordapp.com/attachments/1/2/photo.png',
          contentType: 'image/png',
        },
        {
          id: 'att-2',
          url: 'https://cdn.discordapp.com/attachments/1/2/readme.pdf',
          contentType: 'application/pdf',
        },
      ],
    });

    await handleMessageCreate(message, provider);

    expect(wh.send).toHaveBeenCalledWith(
      TARGET,
      [
        {
          components: [
            {
              type: 10,
              content: 'photo\nhttps://cdn.discordapp.com/attachments/1/2/readme.pdf',
            },
            {
              type: 12,
              items: [
                { media: { url: 'https://cdn.discordapp.com/attachments/1/2/photo.png' } },
              ],
            },
          ],
        },
      ],
      'Author',
      'https://cdn/avatar.png',
      expect.any(Function),
    );
  });

  it('keeps other targets and reports one source-channel warning when a target fails', async () => {
    setupGroup([TARGET, TARGET_2]);
    const guild = makeGuild();
    const sourceChannel = makeChannel(SOURCE);
    const { provider } = fakeProvider();
    wh.ensureWebhook.mockImplementation(async (_guild, channelId: string) => {
      if (channelId === TARGET) throw new Error('cannot create webhook');
      return {};
    });
    const message = makeMessage({ guild, channel: sourceChannel });

    await handleMessageCreate(message, provider);

    expect(wh.send).toHaveBeenCalledTimes(1);
    expect(wh.send.mock.calls[0]![0]).toBe(TARGET_2);
    expect(sourceChannel.send).toHaveBeenCalledTimes(1);
    expect(sourceChannel.send.mock.calls[0]![0]).toContain('cannot create webhook');
    expect(getCopiesBySourceMessage('message-1')).toHaveLength(1);
    expect(getCopiesBySourceMessage('message-1')[0]!.target_channel_id).toBe(TARGET_2);
  });

  it('records the first delivered chunk before a later chunk fails', async () => {
    setupGroup([TARGET]);
    const guild = makeGuild();
    const sourceChannel = makeChannel(SOURCE);
    const { provider } = fakeProvider();
    wh.send.mockImplementation(
      async (
        _channelId: string,
        _chunks: readonly string[],
        _username: string,
        _avatarUrl: string,
        onSent?: (messageId: string) => void,
      ) => {
        onSent?.('partial-1');
        throw new Error('second chunk failed');
      },
    );
    const message = makeMessage({ guild, channel: sourceChannel, content: 'x'.repeat(2_500) });

    await handleMessageCreate(message, provider);

    expect(sourceChannel.send.mock.calls[0]![0]).toContain('second chunk failed');
    expect(getCopiesBySourceMessage('message-1')).toEqual([
      expect.objectContaining({ target_message_id: 'partial-1', target_channel_id: TARGET }),
    ]);
  });

  it('links a reply quote to the root copy in the target channel', async () => {
    setupGroup([TARGET]);
    const sourceChannel = makeChannel(SOURCE);
    const targetChannel = makeChannel(TARGET);
    const guild = makeGuild(
      new Map<string, FakeChannel>([
        [SOURCE, sourceChannel],
        [TARGET, targetChannel],
      ]),
    );

    const referenced = makeMessage({
      id: 'ref-en',
      content: 'bonjour',
      guild,
      channel: sourceChannel,
      authorId: 'copy-author',
    });
    sourceChannel.messages.fetch.mockImplementation(async (id: string) => {
      if (id === 'ref-en') return referenced;
      throw new Error('not found');
    });
    const sourceMessage = makeMessage({
      id: 'root-fr',
      content: 'hello',
      guild,
      channel: targetChannel,
      authorId: 'root-author',
    });
    targetChannel.messages.fetch.mockImplementation(async (id: string) => {
      if (id === 'root-fr') return sourceMessage;
      throw new Error('not found');
    });

    insertCopy({
      source_message_id: 'root-fr',
      source_channel_id: TARGET,
      source_author_id: 'root-author',
      target_channel_id: SOURCE,
      target_message_id: 'ref-en',
    });

    const { provider } = fakeProvider();
    const message = makeMessage({
      id: 'reply-1',
      guild,
      channel: sourceChannel,
      referenceId: 'ref-en',
    });

    await handleMessageCreate(message, provider);

    const chunk = wh.send.mock.calls[0]![1][0]!;
    expect(chunk).toContain('https://discord.com/channels/guild-1/chan-fr/root-fr');
    expect(chunk).toContain('<@root-author>');
  });

  it('keeps standard APNG stickers and skips Lottie stickers', async () => {
    setupGroup([TARGET]);
    const guild = makeGuild();
    const { provider } = fakeProvider();
    const message = makeMessage({
      id: 'message-stickers',
      guild,
      content: 'hello',
      stickers: [
        {
          id: 'standard-sticker',
          name: 'Wave',
          format: StickerFormatType.APNG,
        },
        {
          id: 'lottie-sticker',
          name: 'Dance',
          format: StickerFormatType.Lottie,
        },
      ],
    });

    await handleMessageCreate(message, provider);

    expect(wh.send.mock.calls[0]![1]).toEqual([
      {
        components: [
          { type: 10, content: 'hello' },
          {
            type: 12,
            items: [
              {
                media: {
                  url: 'https://cdn.discordapp.com/stickers/standard-sticker.png',
                },
              },
            ],
          },
        ],
      },
    ]);
    expect(getCopiesBySourceMessage('message-stickers')).toHaveLength(1);
  });

  it('links a plain reply quote to the referenced message itself', async () => {
    setupGroup([TARGET]);
    const sourceChannel = makeChannel(SOURCE);
    const guild = makeGuild(new Map<string, FakeChannel>([[SOURCE, sourceChannel]]));

    const referenced = makeMessage({
      id: 'plain-ref',
      content: 'salut',
      guild,
      channel: sourceChannel,
      authorId: 'plain-author',
    });
    sourceChannel.messages.fetch.mockResolvedValue(referenced);

    const { provider } = fakeProvider();
    const message = makeMessage({
      id: 'reply-2',
      guild,
      channel: sourceChannel,
      referenceId: 'plain-ref',
    });

    await handleMessageCreate(message, provider);

    const chunk = wh.send.mock.calls[0]![1][0]!;
    expect(chunk).toContain('https://discord.com/channels/guild-1/chan-en/plain-ref');
    expect(chunk).toContain('<@plain-author>');
  });
});

describe('event serialization', () => {
  it('runs an edit after an in-flight create, leaving the copy on the edited content', async () => {
    setupGroup([TARGET]);
    const guild = makeGuild();
    const gate = deferred<void>();
    const { provider, translate } = fakeProvider(async (segments) => {
      if (translate.mock.calls.length === 1) await gate.promise;
      return segments.map((segment) => `fr:${segment}`);
    });
    const { client, handlers } = fakeClient();
    registerEventHandlers(client, provider);

    const original = makeMessage({ id: 'message-1', content: 'old', guild });
    const updated = makeMessage({ id: 'message-1', content: 'new', guild });
    handlers.get(Events.MessageCreate)!(original);
    await drain(2);
    handlers.get(Events.MessageUpdate)!(original, updated);

    expect(translate).toHaveBeenCalledTimes(1);
    gate.resolve();
    await drain();

    expect(wh.send).toHaveBeenCalledTimes(1);
    expect(wh.send.mock.calls[0]![1]).toEqual(['fr:old']);
    expect(wh.editCopy).toHaveBeenCalledWith(
      TARGET,
      'sent-1',
      'fr:new',
      expect.anything(),
    );
    expect(getCopiesBySourceMessage('message-1')).toHaveLength(1);
  });

  it('runs a delete after an in-flight create, leaving no orphan row', async () => {
    setupGroup([TARGET]);
    const guild = makeGuild();
    const gate = deferred<void>();
    const { provider } = fakeProvider(async (segments) => {
      await gate.promise;
      return [...segments];
    });
    const { client, handlers } = fakeClient();
    registerEventHandlers(client, provider);

    const message = makeMessage({ id: 'message-1', content: 'old', guild });
    handlers.get(Events.MessageCreate)!(message);
    await drain(2);
    handlers.get(Events.MessageDelete)!(message);
    gate.resolve();
    await drain();

    expect(wh.send).toHaveBeenCalledTimes(1);
    expect(wh.deleteCopy).toHaveBeenCalledWith(TARGET, 'sent-1', expect.anything());
    expect(getCopiesBySourceMessage('message-1')).toEqual([]);
  });
});

describe('handleMessageUpdate', () => {
  function withCopies(targetMessageIds: string[]): void {
    setupGroup([TARGET]);
    for (const targetMessageId of targetMessageIds) {
      db.prepare(
        `INSERT INTO copies (source_message_id, source_channel_id, source_author_id,
           target_channel_id, target_message_id) VALUES (?, ?, ?, ?, ?)`,
      ).run('message-1', SOURCE, 'author-1', TARGET, targetMessageId);
    }
  }

  it('does nothing for an embed-only update with unchanged synced fields', async () => {
    withCopies(['copy-1']);
    const guild = makeGuild();
    const { provider, translate } = fakeProvider();
    const oldMessage = makeMessage({ id: 'message-1', content: 'same', guild });
    const newMessage = makeMessage({ id: 'message-1', content: 'same', guild });

    await handleMessageUpdate(oldMessage, newMessage, provider);

    expect(translate).not.toHaveBeenCalled();
    expect(wh.editCopy).not.toHaveBeenCalled();
  });

  it('edits matching chunks and deletes surplus rows', async () => {
    withCopies(['copy-1', 'copy-2']);
    const guild = makeGuild();
    const { provider } = fakeProvider();
    const oldMessage = makeMessage({ id: 'message-1', content: 'long old', guild });
    const newMessage = makeMessage({ id: 'message-1', content: 'short', guild });

    await handleMessageUpdate(oldMessage, newMessage, provider);

    expect(wh.editCopy).toHaveBeenCalledTimes(1);
    expect(wh.editCopy).toHaveBeenCalledWith(TARGET, 'copy-1', 'short', expect.anything());
    expect(wh.deleteCopy).toHaveBeenCalledWith(TARGET, 'copy-2', expect.anything());
    expect(getCopiesBySourceMessage('message-1')).toHaveLength(1);
  });

  it('sends surplus chunks when an edit grows', async () => {
    withCopies(['copy-1']);
    const guild = makeGuild();
    const { provider } = fakeProvider();
    const content = 'x'.repeat(2_500);
    const oldMessage = makeMessage({ id: 'message-1', content: 'old', guild });
    const newMessage = makeMessage({ id: 'message-1', content, guild });

    await handleMessageUpdate(oldMessage, newMessage, provider);

    expect(wh.editCopy).toHaveBeenCalledWith(
      TARGET,
      'copy-1',
      'x'.repeat(2_000),
      expect.anything(),
    );
    expect(wh.send).toHaveBeenCalledTimes(1);
    expect(wh.send.mock.calls[0]![1]).toEqual(['x'.repeat(500)]);
    expect(getCopiesBySourceMessage('message-1')).toHaveLength(2);
  });

  it('recreates a chunk whose copy message is gone', async () => {
    withCopies(['copy-1']);
    const guild = makeGuild();
    const { provider } = fakeProvider();
    wh.editCopy.mockRejectedValueOnce({ code: 10_008, status: 404 });
    const oldMessage = makeMessage({ id: 'message-1', content: 'old', guild });
    const newMessage = makeMessage({ id: 'message-1', content: 'new', guild });

    await handleMessageUpdate(oldMessage, newMessage, provider);

    expect(wh.editCopy).toHaveBeenCalledTimes(1);
    expect(wh.send).toHaveBeenCalledTimes(1);
    expect(getCopiesBySourceMessage('message-1')).toEqual([
      expect.objectContaining({ target_message_id: 'sent-1' }),
    ]);
  });

  it('rebuilds from the first missing chunk so later chunks stay aligned', async () => {
    withCopies(['copy-1', 'copy-2', 'copy-3']);
    const guild = makeGuild();
    const { provider } = fakeProvider();
    wh.editCopy.mockImplementation(async (_channelId, targetMessageId: string) => {
      if (targetMessageId === 'copy-2') throw { code: 10_008, status: 404 };
    });
    const content = 'x'.repeat(4_500);

    await handleMessageUpdate(
      makeMessage({ id: 'message-1', content: 'old', guild }),
      makeMessage({ id: 'message-1', content, guild }),
      provider,
    );

    expect(wh.deleteCopy).toHaveBeenCalledWith(TARGET, 'copy-3', expect.anything());
    expect(wh.send).toHaveBeenCalledTimes(1);
    expect(wh.send.mock.calls[0]![1]).toEqual(['x'.repeat(2_000), 'x'.repeat(500)]);
    expect(getCopiesBySourceMessage('message-1').map((row) => row.target_message_id)).toEqual([
      'copy-1',
      'sent-1',
      'sent-2',
    ]);
  });

  it('keeps a surplus row when its remote deletion fails transiently', async () => {
    withCopies(['copy-1', 'copy-2']);
    const guild = makeGuild();
    const { provider } = fakeProvider();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    wh.deleteCopy.mockRejectedValueOnce(new Error('temporary'));

    await handleMessageUpdate(
      makeMessage({ id: 'message-1', content: 'long old', guild }),
      makeMessage({ id: 'message-1', content: 'short', guild }),
      provider,
    );

    expect(errorSpy).toHaveBeenCalled();
    expect(getCopiesBySourceMessage('message-1')).toHaveLength(2);
  });
});

describe('handleMessageDelete', () => {
  function addCopy(targetMessageId = 'copy-1'): void {
    db.prepare(
      `INSERT INTO copies (source_message_id, source_channel_id, source_author_id,
         target_channel_id, target_message_id) VALUES (?, ?, ?, ?, ?)`,
    ).run('message-1', SOURCE, 'author-1', TARGET, targetMessageId);
  }

  it('deletes all source copies and their rows', async () => {
    addCopy('copy-1');
    addCopy('copy-2');
    const message = makeMessage({ id: 'message-1', guild: makeGuild() });

    await handleMessageDelete(message);

    expect(wh.deleteCopy).toHaveBeenCalledTimes(2);
    expect(getCopiesBySourceMessage('message-1')).toEqual([]);
  });

  it('keeps a row when the remote delete fails transiently', async () => {
    addCopy();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    wh.deleteCopy.mockRejectedValueOnce(new Error('temporary'));
    const message = makeMessage({ id: 'message-1', guild: makeGuild() });

    await handleMessageDelete(message);

    expect(errorSpy).toHaveBeenCalled();
    expect(getCopiesBySourceMessage('message-1')).toHaveLength(1);
  });

  it('removes a row when the copy is already gone', async () => {
    addCopy();
    wh.deleteCopy.mockRejectedValueOnce({ code: 10_008, status: 404 });
    const message = makeMessage({ id: 'message-1', guild: makeGuild() });

    await handleMessageDelete(message);

    expect(getCopiesBySourceMessage('message-1')).toEqual([]);
  });

  it('cleans every message in a bulk delete through the queue', async () => {
    setupGroup([TARGET]);
    for (const id of ['message-1', 'message-2']) {
      db.prepare(
        `INSERT INTO copies (source_message_id, source_channel_id, source_author_id,
           target_channel_id, target_message_id) VALUES (?, ?, ?, ?, ?)`,
      ).run(id, SOURCE, 'author-1', TARGET, `copy-${id}`);
    }
    const guild = makeGuild();
    const { provider } = fakeProvider();
    const { client, handlers } = fakeClient();
    registerEventHandlers(client, provider);

    handlers.get(Events.MessageBulkDelete)!(
      new Map([
        ['message-1', makeMessage({ id: 'message-1', guild })],
        ['message-2', makeMessage({ id: 'message-2', guild })],
      ]),
    );
    await drain();

    expect(wh.deleteCopy).toHaveBeenCalledTimes(2);
    expect(getCopiesBySourceMessage('message-1')).toEqual([]);
    expect(getCopiesBySourceMessage('message-2')).toEqual([]);
  });
});

describe('handleChannelDelete', () => {
  it('removes the binding, webhook, copies and empty group', async () => {
    setupGroup([]);
    db.prepare(
      `INSERT INTO copies (source_message_id, source_channel_id, source_author_id,
         target_channel_id, target_message_id) VALUES (?, ?, ?, ?, ?)`,
    ).run('message-1', SOURCE, 'author-1', TARGET, 'copy-1');
    db.prepare(
      'INSERT INTO webhooks (channel_id, webhook_id, webhook_token) VALUES (?, ?, ?)',
    ).run(SOURCE, 'wh', 'token');
    const guild = makeGuild();
    const channel = makeChannel(SOURCE) as FakeChannel & { isDMBased: () => boolean; guild: Guild };
    channel.isDMBased = () => false;
    channel.guild = guild;

    await handleChannelDelete(channel as unknown as NonThreadGuildBasedChannel);

    expect(getChannel(SOURCE)).toBeUndefined();
    expect(wh.deleteChannelWebhook).toHaveBeenCalledWith(guild, SOURCE);
    expect(getCopiesBySourceMessage('message-1')).toEqual([]);
    expect(getGroupsByGuild('guild-1')).toEqual([]);
  });
});
