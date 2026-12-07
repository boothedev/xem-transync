import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildReplyPrefix,
  buildSyncedParts,
  truncateSnippet,
} from './pipeline.js';

const ATTACHMENT = 'https://cdn.discordapp.com/attachments/1/2/image.png';
const STICKER = 'https://cdn.discordapp.com/stickers/55.png';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('buildSyncedParts chunking', () => {
  it('chunks a 4900-char body to <=2000, preferring paragraph breaks, with prefix and links on the first chunk', async () => {
    const paragraphs = ['x'.repeat(700), ...Array.from({ length: 6 }, () => 'y'.repeat(698))];
    const body = paragraphs.join('\n\n');
    expect(body).toHaveLength(4_900);

    const replyPrefix =
      '<@111> [> quoted](https://discord.com/channels/999/222/333)\n';
    const result = await buildSyncedParts({
      content: body,
      attachments: [{ url: ATTACHMENT }],
      stickers: [],
      replyPrefix,
      from: 'en',
      to: 'en',
    });

    expect(result.chunks.length).toBeGreaterThan(1);
    for (const chunk of result.chunks) {
      expect(chunk.length).toBeLessThanOrEqual(2_000);
    }
    expect(result.chunks[0]!.startsWith(replyPrefix)).toBe(true);
    expect(result.chunks[0]).toContain(`[.](${ATTACHMENT})`);
    for (const paragraph of paragraphs) {
      expect(result.chunks.some((chunk) => chunk.includes(paragraph))).toBe(true);
    }
  });

  it('hard-cuts a single unbreakable paragraph that exceeds the chunk cap', async () => {
    const body = 'z'.repeat(4_500);
    const result = await buildSyncedParts({
      content: body,
      attachments: [],
      stickers: [],
      replyPrefix: '',
      from: 'en',
      to: 'en',
    });

    expect(result.chunks.length).toBeGreaterThan(1);
    for (const chunk of result.chunks) {
      expect(chunk.length).toBeLessThanOrEqual(2_000);
    }
    expect(result.chunks.join('')).toBe(body);
  });

  it('never emits empty or whitespace-only chunks when separators fall on boundaries', async () => {
    const cases = [
      { content: `${'a'.repeat(2_000)}\n`, expected: ['a'.repeat(2_000)] },
      { content: `${'a'.repeat(1_999)}\n\n`, expected: ['a'.repeat(1_999)] },
      {
        content: `\n\n${'a'.repeat(3_000)}`,
        expected: ['a'.repeat(2_000), 'a'.repeat(1_000)],
      },
    ];

    for (const { content, expected } of cases) {
      const result = await buildSyncedParts({
        content,
        attachments: [],
        stickers: [],
        replyPrefix: '',
        from: 'en',
        to: 'en',
      });

      expect(result.chunks).toEqual(expected);
      expect(result.chunks.every((chunk) => chunk.trim() !== '')).toBe(true);
      expect(result.chunks.every((chunk) => chunk.length <= 2_000)).toBe(true);
      expect(result.chunks.join('').replace(/\s/g, '')).toBe(content.replace(/\s/g, ''));
    }
  });

  it('does not append an empty chunk when a decorated body ends with a separator', async () => {
    const replyPrefix = '<@111> [> quoted](https://discord.com/channels/999/222/333)\n';
    const linkLine = `[.](${ATTACHMENT})`;
    const firstLimit = 2_000 - replyPrefix.length - (`\n${linkLine}`).length;
    const content = `${'b'.repeat(firstLimit)}\n`;

    const result = await buildSyncedParts({
      content,
      attachments: [{ url: ATTACHMENT }],
      stickers: [],
      replyPrefix,
      from: 'en',
      to: 'en',
    });

    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0]).toBe(`${replyPrefix}${'b'.repeat(firstLimit)}\n${linkLine}`);
    expect(result.chunks[0]!.length).toBe(2_000);
    expect(result.chunks.every((chunk) => chunk.trim() !== '')).toBe(true);
  });

  it('moves a paragraph that only fails the reduced first-chunk budget instead of cutting it', async () => {
    const body = 'w'.repeat(1_950);
    const replyPrefix = '<@111> [> quoted](https://discord.com/channels/999/222/333)\n';
    const result = await buildSyncedParts({
      content: body,
      attachments: [{ url: ATTACHMENT }],
      stickers: [],
      replyPrefix,
      from: 'en',
      to: 'en',
    });

    expect(result.chunks.length).toBe(2);
    expect(result.chunks[0]).toBe(`${replyPrefix}[.](${ATTACHMENT})`);
    expect(result.chunks[1]).toBe(body);
    for (const chunk of result.chunks) {
      expect(chunk.length).toBeLessThanOrEqual(2_000);
    }
  });

  it('keeps an attachment-only message to a single chunk of link lines', async () => {
    const result = await buildSyncedParts({
      content: '',
      attachments: [{ url: ATTACHMENT }, { url: 'https://example.com/file.txt' }],
      stickers: [{ id: '55' }],
      replyPrefix: '',
      from: 'en',
      to: 'fr',
    });

    expect(result.chunks).toEqual([
      `[.](${ATTACHMENT})\n[.](https://example.com/file.txt)\n[.](${STICKER})`,
    ]);
  });

  it('leaves text untouched for a same-language target', async () => {
    const content = 'Hello **world** `code` <@123>';
    const result = await buildSyncedParts({
      content,
      attachments: [],
      stickers: [],
      replyPrefix: '',
      from: 'en',
      to: 'en',
    });

    expect(result.chunks).toEqual([content]);
  });

  it('translates only text and spoiler segments and splices tokens back', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          { translations: [{ text: 'Bonjour ' }] },
          { translations: [{ text: ' le monde ' }] },
          { translations: [{ text: 'secret' }] },
        ]),
        { status: 200 },
      ),
    );

    const result = await buildSyncedParts({
      content: 'Hello `code` world ||spoiled||',
      attachments: [],
      stickers: [],
      replyPrefix: '',
      from: 'en',
      to: 'fr',
    });

    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual([
      { Text: 'Hello ' },
      { Text: ' world ' },
      { Text: 'spoiled' },
    ]);
    expect(result.chunks).toEqual(['Bonjour `code` le monde ||secret||']);
  });

  it('translates the reply snippet per target in the same batch, before the body', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          { translations: [{ text: 'Bonjour' }] },
          { translations: [{ text: 'le monde' }] },
        ]),
        { status: 200 },
      ),
    );

    const result = await buildSyncedParts({
      content: 'World',
      attachments: [],
      stickers: [],
      reply: {
        guildId: '999',
        authorId: '111',
        channelId: '222',
        messageId: '333',
        snippet: 'Hello',
      },
      from: 'en',
      to: 'fr',
    });

    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual([
      { Text: 'Hello' },
      { Text: 'World' },
    ]);
    expect(result.chunks).toEqual([
      '<@111> [> Bonjour](https://discord.com/channels/999/222/333)\nle monde',
    ]);
  });
});

describe('buildReplyPrefix', () => {
  it('formats the mention, quote and jump link exactly', () => {
    const copy = {
      source_author_id: '111',
      source_channel_id: '222',
      source_message_id: '333',
    };

    expect(
      buildReplyPrefix({
        guildId: 999,
        authorId: copy.source_author_id,
        channelId: copy.source_channel_id,
        messageId: copy.source_message_id,
        snippet: 'snippet…',
      }),
    ).toBe('<@111> [> snippet…](https://discord.com/channels/999/222/333)\n');
  });
});

describe('truncateSnippet', () => {
  it('returns short content unchanged', () => {
    expect(truncateSnippet('short quote')).toBe('short quote');
  });

  it('truncates to the expected first max characters and appends an ellipsis', () => {
    const content = '0123456789'.repeat(30);
    const result = truncateSnippet(content, 25);

    expect(result).toBe(`${content.slice(0, 25)}…`);
  });

  it('stops before a protected token that does not fit, keeping only the exact prefix', () => {
    const content = `${'a'.repeat(275)} \`keep me whole\``;
    const result = truncateSnippet(content, 280);

    expect(result).toBe(`${'a'.repeat(275)}…`);
    expect(result).not.toContain('`');
  });

  it('stops before a token that starts at the character limit boundary', () => {
    const content = `${'a'.repeat(279)}\`x\``;
    const result = truncateSnippet(content, 280);

    expect(result).toBe(`${'a'.repeat(279)}…`);
    expect(result).not.toContain('`');
  });

  it('keeps whole spoilers when they fit and truncates the following text exactly', () => {
    const result = truncateSnippet(`||hi|| ${'a'.repeat(300)}`, 250);

    expect(result).toBe(`||hi|| ${'a'.repeat(243)}…`);
  });
});
