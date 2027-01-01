import { MessageFlags, type Guild } from 'discord.js';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

const mock = vi.hoisted(() => {
  const send = vi.fn();
  const editMessage = vi.fn();
  const deleteMessage = vi.fn();
  const fetchMessage = vi.fn();
  const restPatch = vi.fn();
  const instances: Array<{ id: string; token: string }> = [];

  class FakeWebhookClient {
    readonly id: string;
    readonly token: string;
    readonly send = send;
    readonly editMessage = editMessage;
    readonly deleteMessage = deleteMessage;
    readonly fetchMessage = fetchMessage;
    readonly rest = { patch: restPatch };

    constructor(options: { id: string; token: string }) {
      this.id = options.id;
      this.token = options.token;
      instances.push(this);
    }
  }

  return {
    send,
    editMessage,
    deleteMessage,
    fetchMessage,
    restPatch,
    instances,
    FakeWebhookClient,
  };
});

vi.mock('discord.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('discord.js')>();
  return { ...actual, WebhookClient: mock.FakeWebhookClient };
});

import { db, getWebhook, upsertWebhook } from '@/db/index.js';
import {
  clearWebhookCache,
  deleteChannelWebhook,
  deleteCopy,
  editCopy,
  ensureWebhook,
  isUnknownMessageError,
  isUnknownWebhookError,
  sanitizeUsername,
  send,
  WEBHOOK_NAME,
} from '@/discord/webhooks.js';

/** ES2022's lib does not expose Promise.withResolvers. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolver) => {
    resolve = resolver;
  });
  return { promise, resolve };
}

interface FakeWebhook {
  id: string;
  token: string | null;
  applicationId: string | null;
  name: string;
  delete: Mock;
}

function webhook(overrides: Partial<FakeWebhook> = {}): FakeWebhook {
  return {
    id: 'wh-1',
    token: 'token-1',
    applicationId: 'bot-id',
    name: WEBHOOK_NAME,
    delete: vi.fn(async () => undefined),
    ...overrides,
  };
}

interface FakeChannel {
  fetchWebhooks: Mock;
  createWebhook: Mock;
}

function channel(
  webhooks: FakeWebhook[] = [],
  created: FakeWebhook = webhook({ id: 'created' }),
): FakeChannel {
  return {
    fetchWebhooks: vi.fn(async () => new Map(webhooks.map((item) => [item.id, item]))),
    createWebhook: vi.fn(async () => created),
  };
}

function guildFor(fakeChannel: FakeChannel | null, fetchChannel?: Mock): Guild {
  return {
    client: { user: { id: 'bot-id' } },
    channels: {
      fetch: fetchChannel ?? vi.fn(async () => fakeChannel),
    },
  } as unknown as Guild;
}

beforeEach(() => {
  db.exec('DELETE FROM webhooks;');
  clearWebhookCache();
  mock.send.mockReset();
  mock.editMessage.mockReset();
  mock.deleteMessage.mockReset();
  mock.fetchMessage.mockReset();
  mock.fetchMessage.mockResolvedValue({ flags: 0 });
  mock.restPatch.mockReset();
  mock.restPatch.mockResolvedValue(undefined);
  mock.instances.length = 0;
});

describe('webhook helpers', () => {
  it('replaces forbidden clyde/discord substrings case-insensitively', () => {
    expect(sanitizeUsername('Clyde')).toBe('•');
    expect(sanitizeUsername('DISCORD fan')).toBe('• fan');
    expect(sanitizeUsername('clYde disCord')).toBe('• •');
    expect(sanitizeUsername('xem bot')).toBe('xem bot');
  });

  it('splits webhook and message error classification', () => {
    expect(isUnknownWebhookError({ code: 10_015, status: 404 })).toBe(true);
    expect(isUnknownWebhookError({ status: 404 })).toBe(false);
    expect(isUnknownMessageError({ code: 10_008, status: 404 })).toBe(true);
  });
});

describe('ensureWebhook', () => {
  it('uses the cached client on repeat calls', async () => {
    const fakeChannel = channel();
    const guild = guildFor(fakeChannel);

    const first = await ensureWebhook(guild, 'chan');
    const second = await ensureWebhook(guild, 'chan');

    expect(second).toBe(first);
    expect(fakeChannel.fetchWebhooks).toHaveBeenCalledTimes(1);
    expect(fakeChannel.createWebhook).toHaveBeenCalledTimes(1);
    expect(getWebhook('chan')?.webhook_id).toBe('created');
  });

  it('loads a stored webhook without touching Discord', async () => {
    upsertWebhook('chan', 'stored', 'stored-token');
    const fakeChannel = channel();
    const guild = guildFor(fakeChannel);

    const client = await ensureWebhook(guild, 'chan');

    expect(client.id).toBe('stored');
    expect(fakeChannel.fetchWebhooks).not.toHaveBeenCalled();
  });

  it('reuses only a token-bearing bot webhook with the expected name', async () => {
    const otherApp = webhook({ id: 'other-app', applicationId: 'other' });
    const noToken = webhook({ id: 'no-token', token: null });
    const wrongName = webhook({ id: 'wrong-name', name: 'Something Else' });
    const reusable = webhook({ id: 'reusable' });
    const fakeChannel = channel([otherApp, noToken, wrongName, reusable]);
    const guild = guildFor(fakeChannel);

    const client = await ensureWebhook(guild, 'chan');

    expect(client.id).toBe('reusable');
    expect(fakeChannel.createWebhook).not.toHaveBeenCalled();
    expect(getWebhook('chan')?.webhook_id).toBe('reusable');
  });

  it('rejects a created webhook without a token', async () => {
    const fakeChannel = channel([], webhook({ id: 'no-token', token: null }));
    await expect(ensureWebhook(guildFor(fakeChannel), 'chan')).rejects.toThrow(/token/);
  });

  it('rejects channels that cannot host webhooks', async () => {
    const fakeChannel = {} as FakeChannel;
    await expect(ensureWebhook(guildFor(fakeChannel), 'chan')).rejects.toThrow(
      /does not support webhooks/,
    );
  });

  it('creates exactly one webhook for concurrent calls', async () => {
    const deferredChannel = deferred<FakeChannel | null>();
    const fakeChannel = channel();
    const guild = guildFor(null, vi.fn(() => deferredChannel.promise));

    const first = ensureWebhook(guild, 'chan');
    const second = ensureWebhook(guild, 'chan');
    deferredChannel.resolve(fakeChannel);

    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
    expect(fakeChannel.fetchWebhooks).toHaveBeenCalledTimes(1);
    expect(fakeChannel.createWebhook).toHaveBeenCalledTimes(1);
  });
});

describe('send', () => {
  async function primedChannel(): Promise<Guild> {
    const fakeChannel = channel();
    const guild = guildFor(fakeChannel);
    await ensureWebhook(guild, 'chan');
    return guild;
  }

  it('passes the sanitized identity and records each delivered chunk', async () => {
    await primedChannel();
    const recorder = vi.fn();
    mock.send
      .mockResolvedValueOnce({ id: 'm-1' })
      .mockResolvedValueOnce({ id: 'm-2' });

    const ids = await send('chan', ['one', 'two'], 'Clyde Discord', 'avatar', recorder);

    expect(ids).toEqual(['m-1', 'm-2']);
    expect(recorder.mock.calls).toEqual([['m-1'], ['m-2']]);
    expect(mock.send).toHaveBeenNthCalledWith(1, {
      content: 'one',
      username: '• •',
      avatarURL: 'avatar',
      allowedMentions: { parse: ['users'] },
    });
  });

  it('sends component chunks with the components v2 flag and no content', async () => {
    await primedChannel();
    const components = [
      { type: 10 as const, content: 'hello' },
      {
        type: 12 as const,
        items: [{ media: { url: 'https://cdn.discordapp.com/emojis/1.webp?size=48' } }],
      },
    ];
    mock.send.mockResolvedValueOnce({ id: 'm-1' });

    const ids = await send('chan', [{ components }], 'Author', 'avatar');

    expect(ids).toEqual(['m-1']);
    expect(mock.send).toHaveBeenCalledWith({
      components,
      flags: MessageFlags.IsComponentsV2,
      username: 'Author',
      avatarURL: 'avatar',
      allowedMentions: { parse: ['users'] },
    });
  });

  it('keeps already-delivered ids recorded when a later chunk fails', async () => {
    await primedChannel();
    const recorder = vi.fn();
    mock.send
      .mockResolvedValueOnce({ id: 'm-1' })
      .mockRejectedValueOnce(new Error('boom'));

    await expect(send('chan', ['one', 'two'], 'x', 'a', recorder)).rejects.toThrow('boom');

    expect(recorder).toHaveBeenCalledTimes(1);
    expect(recorder).toHaveBeenCalledWith('m-1');
  });
});

describe('copy edit/delete retries', () => {
  it('refreshes on an unknown webhook and retries once', async () => {
    const fakeChannel = channel();
    const guild = guildFor(fakeChannel);
    await ensureWebhook(guild, 'chan');
    mock.editMessage
      .mockRejectedValueOnce({ code: 10_015, status: 404 })
      .mockResolvedValueOnce(undefined);

    await editCopy('chan', 'message', 'content', guild);

    expect(mock.editMessage).toHaveBeenCalledTimes(2);
    expect(mock.editMessage).toHaveBeenLastCalledWith('message', {
      content: 'content',
      allowedMentions: { parse: ['users'] },
    });
    expect(fakeChannel.fetchWebhooks).toHaveBeenCalledTimes(2);
  });

  it('does not refresh on unknown message and surfaces the error', async () => {
    const fakeChannel = channel();
    const guild = guildFor(fakeChannel);
    await ensureWebhook(guild, 'chan');
    const fetches = fakeChannel.fetchWebhooks.mock.calls.length;
    mock.editMessage.mockRejectedValueOnce({ code: 10_008, status: 404 });

    await expect(editCopy('chan', 'gone', 'content', guild)).rejects.toMatchObject({
      code: 10_008,
    });
    expect(fakeChannel.fetchWebhooks).toHaveBeenCalledTimes(fetches);
  });

  it('edits component chunks with the components v2 flag', async () => {
    const fakeChannel = channel();
    const guild = guildFor(fakeChannel);
    await ensureWebhook(guild, 'chan');
    mock.fetchMessage.mockResolvedValueOnce({ flags: MessageFlags.IsComponentsV2 });
    mock.editMessage.mockResolvedValueOnce(undefined);
    const components = [
      { type: 10 as const, content: 'bonjour' },
      { type: 12 as const, items: [{ media: { url: 'https://cdn.discordapp.com/stickers/1.png' } }] },
    ];

    await editCopy('chan', 'message', { components }, guild);

    expect(mock.editMessage).toHaveBeenCalledWith('message', {
      components,
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: ['users'] },
    });
  });

  it('keeps editing a components v2 copy as a text display when the chunk becomes plain', async () => {
    const fakeChannel = channel();
    const guild = guildFor(fakeChannel);
    await ensureWebhook(guild, 'chan');
    mock.fetchMessage.mockResolvedValueOnce({ flags: MessageFlags.IsComponentsV2 });
    mock.editMessage.mockResolvedValueOnce(undefined);

    await editCopy('chan', 'message', 'plain text', guild);

    expect(mock.editMessage).toHaveBeenCalledWith('message', {
      components: [{ type: 10, content: 'plain text' }],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: ['users'] },
    });
  });

  it('converts an ordinary copy to components v2 while clearing content and embeds', async () => {
    const fakeChannel = channel();
    const guild = guildFor(fakeChannel);
    await ensureWebhook(guild, 'chan');
    const components = [{ type: 10 as const, content: 'bonjour' }];

    await editCopy('chan', 'message', { components }, guild);

    expect(mock.editMessage).not.toHaveBeenCalled();
    expect(mock.restPatch).toHaveBeenCalledWith(
      expect.stringContaining('/webhooks/created/token-1/messages/message'),
      {
        body: {
          content: null,
          embeds: [],
          components,
          flags: MessageFlags.IsComponentsV2,
          allowed_mentions: { parse: ['users'] },
        },
        auth: false,
      },
    );
  });

  it('does not refresh on a generic failure', async () => {
    const fakeChannel = channel();
    const guild = guildFor(fakeChannel);
    await ensureWebhook(guild, 'chan');
    mock.deleteMessage.mockRejectedValueOnce(new Error('boom'));

    await expect(deleteCopy('chan', 'message', guild)).rejects.toThrow('boom');
    expect(fakeChannel.fetchWebhooks).toHaveBeenCalledTimes(1);
  });
});

describe('deleteChannelWebhook', () => {
  it('deletes every bot webhook with the expected name and clears state', async () => {
    upsertWebhook('chan', 'stored', 'token');
    const first = webhook({ id: 'first' });
    const second = webhook({ id: 'second' });
    const otherApp = webhook({ id: 'other-app', applicationId: 'other' });
    const wrongName = webhook({ id: 'wrong-name', name: 'Other' });
    const fakeChannel = channel([first, second, otherApp as FakeWebhook, wrongName]);
    const guild = guildFor(fakeChannel);

    await deleteChannelWebhook(guild, 'chan');

    expect(first.delete).toHaveBeenCalledTimes(1);
    expect(second.delete).toHaveBeenCalledTimes(1);
    expect(otherApp.delete).not.toHaveBeenCalled();
    expect(wrongName.delete).not.toHaveBeenCalled();
    expect(getWebhook('chan')).toBeUndefined();
  });

  it('continues after one webhook deletion fails with a gone error', async () => {
    const first = webhook({
      id: 'first',
      delete: vi.fn(async () => {
        throw { code: 10_008, status: 404 };
      }),
    });
    const second = webhook({ id: 'second' });
    const fakeChannel = channel([first, second]);

    await deleteChannelWebhook(guildFor(fakeChannel), 'chan');

    expect(second.delete).toHaveBeenCalledTimes(1);
  });

  it('swallows a missing channel', async () => {
    const guild = guildFor(null, vi.fn(async () => {
      throw { code: 10_003, status: 404 };
    }));
    await expect(deleteChannelWebhook(guild, 'chan')).resolves.toBeUndefined();
  });
});
