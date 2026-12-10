import { MessageType, type Message } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { hasSyncedChanges, isIgnored } from '@/discord/filters.js';

interface Attachment {
  id: string;
  url: string;
}

interface Sticker {
  id: string;
}

function message(overrides: Record<string, unknown> = {}): Message {
  return {
    guild: {},
    author: { bot: false },
    webhookId: null,
    channel: { isThread: () => false },
    system: false,
    type: MessageType.Default,
    content: 'hello',
    attachments: new Map<string, Attachment>(),
    stickers: new Map<string, Sticker>(),
    reference: null,
    partial: false,
    ...overrides,
  } as unknown as Message;
}

function syncedMessage(
  content: string,
  options: {
    attachments?: Attachment[];
    stickers?: Sticker[];
    reference?: { messageId: string } | null;
  } = {},
): Message {
  return message({
    content,
    attachments: new Map((options.attachments ?? []).map((item) => [item.id, item])),
    stickers: new Map((options.stickers ?? []).map((item) => [item.id, item])),
    reference: options.reference ?? null,
  });
}

describe('isIgnored', () => {
  const cases: Array<[string, Message, boolean]> = [
    ['normal message', message(), false],
    ['DM', message({ guild: null }), true],
    ['bot author', message({ author: { bot: true } }), true],
    ['webhook message', message({ webhookId: 'wh' }), true],
    ['thread message', message({ channel: { isThread: () => true } }), true],
    ['system message', message({ system: true }), true],
    ['system message type', message({ type: MessageType.ChannelPinnedMessage }), true],
    ['reply message', message({ type: MessageType.Reply }), false],
    ['empty message', message({ content: '' }), true],
    [
      'attachment-only message',
      message({ content: '', attachments: new Map([['a', { id: 'a', url: 'u' }]]) }),
      false,
    ],
    [
      'sticker-only message',
      message({ content: '', stickers: new Map([['s', { id: 's' }]]) }),
      false,
    ],
  ];

  for (const [name, candidate, ignored] of cases) {
    it(`${ignored ? 'ignores' : 'syncs'} ${name}`, () => {
      expect(isIgnored(candidate)).toBe(ignored);
    });
  }
});

describe('hasSyncedChanges', () => {
  it('ignores an embed-only update when synced fields are unchanged', () => {
    const oldMessage = syncedMessage('hello', {
      attachments: [{ id: 'a', url: 'https://cdn/x.png?ex=1' }],
      stickers: [{ id: 's' }],
      reference: { messageId: 'r' },
    });
    const newMessage = syncedMessage('hello', {
      attachments: [{ id: 'a', url: 'https://cdn/x.png?ex=2' }],
      stickers: [{ id: 's' }],
      reference: { messageId: 'r' },
    });

    expect(hasSyncedChanges(oldMessage, newMessage)).toBe(false);
  });

  it('detects content, attachment, sticker and reference changes', () => {
    const base = syncedMessage('hello', {
      attachments: [{ id: 'a', url: 'https://cdn/a.png' }],
      stickers: [{ id: 's' }],
      reference: { messageId: 'r' },
    });

    expect(hasSyncedChanges(base, syncedMessage('changed'))).toBe(true);
    expect(
      hasSyncedChanges(
        base,
        syncedMessage('hello', {
          attachments: [{ id: 'b', url: 'https://cdn/a.png' }],
          stickers: [{ id: 's' }],
          reference: { messageId: 'r' },
        }),
      ),
    ).toBe(true);
    expect(
      hasSyncedChanges(
        base,
        syncedMessage('hello', {
          attachments: [{ id: 'a', url: 'https://cdn/a.png' }],
          stickers: [{ id: 'other' }],
          reference: { messageId: 'r' },
        }),
      ),
    ).toBe(true);
    expect(
      hasSyncedChanges(
        base,
        syncedMessage('hello', {
          attachments: [{ id: 'a', url: 'https://cdn/a.png' }],
          stickers: [{ id: 's' }],
          reference: { messageId: 'other' },
        }),
      ),
    ).toBe(true);
  });

  it('cannot compare a partial old message, so it assumes a change', () => {
    const oldMessage = message({ partial: true });
    expect(hasSyncedChanges(oldMessage, message())).toBe(true);
  });
});
