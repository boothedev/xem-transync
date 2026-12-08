import { describe, expect, it } from 'vitest';
import type { TranslationProvider } from '../translate/provider.js';
import {
  buildReplyPrefix,
  buildSyncedParts,
  type SyncedPartsInput,
} from './pipeline.js';

const ATTACHMENT = 'https://cdn.discordapp.com/attachments/1/2/image.png';
const ATTACHMENT_NAME = 'image.png';
const ATTACHMENT_LINE = `[[attachment:${ATTACHMENT_NAME}]](${ATTACHMENT})`;
const STICKER = 'https://cdn.discordapp.com/stickers/55.png';
const STICKER_LINE = `[[sticker:crying cat]](${STICKER})`;
const REPLY_PREFIX = '> <@111> [snippet](https://discord.com/channels/999/222/333)\n';

/** Discord StickerFormatType values, kept numeric to keep this test dependency-free. */
const PNG_FORMAT = 1;
const GIF_FORMAT = 4;

/** No language catalogue is needed by pipeline tests. */
const NO_LANGUAGES: ReadonlyMap<string, string> = new Map();

/** Identity provider for tests that do not exercise translation. */
const echoProvider: TranslationProvider = {
  name: 'echo',
  languages: NO_LANGUAGES,
  async translate(segments) {
    return [...segments];
  },
};

function withEcho(input: SyncedPartsInput) {
  return buildSyncedParts(input, echoProvider);
}

describe('buildSyncedParts chunking', () => {
  it('chunks a 4900-char body to <=2000, preferring paragraph breaks, with prefix and links on the first chunk', async () => {
    const paragraphs = ['x'.repeat(700), ...Array.from({ length: 6 }, () => 'y'.repeat(698))];
    const body = paragraphs.join('\n\n');
    expect(body).toHaveLength(4_900);

    const result = await withEcho({
      content: body,
      attachments: [{ name: ATTACHMENT_NAME, url: ATTACHMENT }],
      stickers: [],
      replyPrefix: REPLY_PREFIX,
      from: 'en',
      to: 'en',
    });

    expect(result.chunks.length).toBeGreaterThan(1);
    for (const chunk of result.chunks) {
      expect(chunk.length).toBeLessThanOrEqual(2_000);
    }
    expect(result.chunks[0]!.startsWith(REPLY_PREFIX)).toBe(true);
    expect(result.chunks[0]).toContain(ATTACHMENT_LINE);
    for (const paragraph of paragraphs) {
      expect(result.chunks.some((chunk) => chunk.includes(paragraph))).toBe(true);
    }
  });

  it('hard-cuts a single unbreakable paragraph that exceeds the chunk cap', async () => {
    const body = 'z'.repeat(4_500);
    const result = await withEcho({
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
      const result = await withEcho({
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
    const firstLimit = 2_000 - REPLY_PREFIX.length - (`\n${ATTACHMENT_LINE}`).length;
    const content = `${'b'.repeat(firstLimit)}\n`;

    const result = await withEcho({
      content,
      attachments: [{ name: ATTACHMENT_NAME, url: ATTACHMENT }],
      stickers: [],
      replyPrefix: REPLY_PREFIX,
      from: 'en',
      to: 'en',
    });

    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0]).toBe(
      `${REPLY_PREFIX}${'b'.repeat(firstLimit)}\n${ATTACHMENT_LINE}`,
    );
    expect(result.chunks[0]!.length).toBe(2_000);
    expect(result.chunks.every((chunk) => chunk.trim() !== '')).toBe(true);
  });

  it('moves a paragraph that only fails the reduced first-chunk budget instead of cutting it', async () => {
    const body = 'w'.repeat(1_950);
    const result = await withEcho({
      content: body,
      attachments: [{ name: ATTACHMENT_NAME, url: ATTACHMENT }],
      stickers: [],
      replyPrefix: REPLY_PREFIX,
      from: 'en',
      to: 'en',
    });

    expect(result.chunks.length).toBe(2);
    expect(result.chunks[0]).toBe(`${REPLY_PREFIX}${ATTACHMENT_LINE}`);
    expect(result.chunks[1]).toBe(body);
    for (const chunk of result.chunks) {
      expect(chunk.length).toBeLessThanOrEqual(2_000);
    }
  });

  it('keeps an attachment/sticker-only message to a single chunk of named link lines', async () => {
    const result = await withEcho({
      content: '',
      attachments: [
        { name: ATTACHMENT_NAME, url: ATTACHMENT },
        { name: 'file.txt', url: 'https://example.com/file.txt' },
      ],
      stickers: [{ id: '55', name: 'crying cat', format: PNG_FORMAT }],
      replyPrefix: '',
      from: 'en',
      to: 'fr',
    });

    expect(result.chunks).toEqual([
      `[[attachment:${ATTACHMENT_NAME}]](${ATTACHMENT})\n[[attachment:file.txt]](https://example.com/file.txt)\n${STICKER_LINE}`,
    ]);
  });

  it('uses gif for animated stickers and png otherwise', async () => {
    const result = await withEcho({
      content: '',
      attachments: [],
      stickers: [
        { id: '1', name: 'wave', format: GIF_FORMAT },
        { id: '2', name: 'cat', format: 3 },
      ],
      replyPrefix: '',
      from: 'en',
      to: 'en',
    });

    expect(result.chunks).toEqual([
      '[[sticker:wave]](https://cdn.discordapp.com/stickers/1.gif)\n' +
        '[[sticker:cat]](https://cdn.discordapp.com/stickers/2.png)',
    ]);
  });

  it('links voice message attachments by duration, falling back to the filename', async () => {
    const result = await withEcho({
      content: '',
      attachments: [
        {
          name: 'voice-message.ogg',
          url: 'https://cdn.discordapp.com/attachments/1/voice.ogg',
          voice: true,
          duration: 4_503,
        },
        {
          name: 'memo.ogg',
          url: 'https://cdn.discordapp.com/attachments/1/memo.ogg',
          voice: true,
        },
      ],
      stickers: [],
      replyPrefix: '',
      from: 'en',
      to: 'fr',
    });

    expect(result.chunks).toEqual([
      '[[voice:75:03]](https://cdn.discordapp.com/attachments/1/voice.ogg)\n' +
        '[[voice:memo.ogg]](https://cdn.discordapp.com/attachments/1/memo.ogg)',
    ]);
  });

  it('leaves text untouched for a same-language target', async () => {
    const content = 'Hello **world** `code` <@123>';
    const result = await withEcho({
      content,
      attachments: [],
      stickers: [],
      replyPrefix: '',
      from: 'en',
      to: 'en',
    });

    expect(result.chunks).toEqual([content]);
  });

  it('renders custom emoji tokens in the body as clickable images', async () => {
    const content = 'hi <:ded:1344108473654313020> <a:wave:42>';
    const result = await withEcho({
      content,
      attachments: [],
      stickers: [],
      replyPrefix: '',
      from: 'en',
      to: 'en',
    });

    expect(result.chunks).toEqual([
      'hi [[emoji:ded]](https://cdn.discordapp.com/emojis/1344108473654313020.webp?size=48) ' +
        '[[emoji:wave]](https://cdn.discordapp.com/emojis/42.gif?size=48)',
    ]);
  });

  it('never converts emoji inside inline or fenced code', async () => {
    const content = '`<:ded:1>` <:ded:2> ```js\n<:ded:3>\n```';
    const result = await withEcho({
      content,
      attachments: [],
      stickers: [],
      replyPrefix: '',
      from: 'en',
      to: 'en',
    });

    expect(result.chunks).toEqual([
      '`<:ded:1>` [[emoji:ded]](https://cdn.discordapp.com/emojis/2.webp?size=48) ' +
        '```js\n<:ded:3>\n```',
    ]);
  });

  it('translates only text and spoiler segments and splices tokens back', async () => {
    const calls: Array<{ segments: readonly string[]; from: string; to: string }> = [];
    const provider: TranslationProvider = {
      name: 'fake',
      languages: NO_LANGUAGES,
      async translate(segments, from, to) {
        calls.push({ segments, from, to });
        return ['Bonjour', 'le monde', 'secret'];
      },
    };

    const result = await buildSyncedParts(
      {
        content: 'Hello `code` world ||spoiled||',
        attachments: [],
        stickers: [],
        replyPrefix: '',
        from: 'en',
        to: 'fr',
      },
      provider,
    );

    expect(calls).toEqual([{ segments: ['Hello', 'world', 'spoiled'], from: 'en', to: 'fr' }]);
    expect(result.chunks).toEqual(['Bonjour `code` le monde ||secret||']);
  });

  it('translates the reply snippet per target in the same batch, before the body', async () => {
    const batches: string[][] = [];
    const provider: TranslationProvider = {
      name: 'fake',
      languages: NO_LANGUAGES,
      async translate(segments) {
        batches.push([...segments]);
        return ['Bonjour', 'le monde'];
      },
    };

    const result = await buildSyncedParts(
      {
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
      },
      provider,
    );

    expect(batches).toEqual([['Hello', 'World']]);
    expect(result.chunks).toEqual([
      '> <@111> [Bonjour](https://discord.com/channels/999/222/333)\nle monde',
    ]);
  });

  it('uses an injected provider for translation', async () => {
    const upperProvider: TranslationProvider = {
      name: 'upper',
      languages: NO_LANGUAGES,
      async translate(segments) {
        return segments.map((segment) => segment.toUpperCase());
      },
    };

    const result = await buildSyncedParts(
      {
        content: 'Hello world',
        attachments: [],
        stickers: [],
        replyPrefix: '',
        from: 'en',
        to: 'fr',
      },
      upperProvider,
    );

    expect(result.chunks).toEqual(['HELLO WORLD']);
  });

  it('escapes link-label characters in the translated reply snippet', async () => {
    const result = await withEcho({
      content: '',
      attachments: [],
      stickers: [],
      reply: {
        guildId: '999',
        authorId: '111',
        channelId: '222',
        messageId: '333',
        snippet: 'see [this] \\ now',
      },
      from: 'en',
      to: 'en',
    });

    expect(result.chunks).toEqual([
      '> <@111> [see \\[this\\] \\\\ now](https://discord.com/channels/999/222/333)\n',
    ]);
  });
});

describe('whitespace preservation around translated segments', () => {
  /** Azure/Google/DeepL commonly trim boundary whitespace. */
  const trimmingProvider: TranslationProvider = {
    name: 'trimming',
    languages: NO_LANGUAGES,
    async translate(segments) {
      return segments.map((segment) => segment.trim());
    },
  };

  it('keeps both spaces around an emoji token between words', async () => {
    const result = await buildSyncedParts(
      {
        content: 'hello <:ded:1> world',
        attachments: [],
        stickers: [],
        replyPrefix: '',
        from: 'en',
        to: 'fr',
      },
      trimmingProvider,
    );

    expect(result.chunks).toEqual([
      'hello [[emoji:ded]](https://cdn.discordapp.com/emojis/1.webp?size=48) world',
    ]);
  });

  it('keeps newlines adjacent to tokens intact', async () => {
    const result = await buildSyncedParts(
      {
        content: 'first\n<:ded:1>\nsecond',
        attachments: [],
        stickers: [],
        replyPrefix: '',
        from: 'en',
        to: 'fr',
      },
      trimmingProvider,
    );

    expect(result.chunks).toEqual([
      'first\n[[emoji:ded]](https://cdn.discordapp.com/emojis/1.webp?size=48)\nsecond',
    ]);
  });

  it('leaves a same-language message byte-for-byte unchanged', async () => {
    const content = '  hi <@123> there  ';
    const result = await withEcho({
      content,
      attachments: [],
      stickers: [],
      replyPrefix: '',
      from: 'en',
      to: 'en',
    });

    expect(result.chunks).toEqual([content]);
  });

  it('keeps whitespace-only segments verbatim and sends only non-blank cores', async () => {
    const batches: string[][] = [];
    const provider: TranslationProvider = {
      name: 'recording',
      languages: NO_LANGUAGES,
      async translate(segments) {
        batches.push([...segments]);
        return [...segments];
      },
    };

    const result = await buildSyncedParts(
      {
        content: 'hello \n <@123>',
        attachments: [],
        stickers: [],
        replyPrefix: '',
        from: 'en',
        to: 'fr',
      },
      provider,
    );

    expect(batches).toEqual([['hello']]);
    expect(result.chunks).toEqual(['hello \n <@123>']);
  });
});

describe('buildReplyPrefix', () => {
  it('formats the blockquote, mention, escaped label and jump link exactly', () => {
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
    ).toBe('> <@111> [snippet…](https://discord.com/channels/999/222/333)\n');
  });

  it('escapes backslashes and square brackets in the label', () => {
    expect(
      buildReplyPrefix({
        guildId: 999,
        authorId: '111',
        channelId: '222',
        messageId: '333',
        snippet: 'a[b]\\c',
      }),
    ).toBe('> <@111> [a\\[b\\]\\\\c](https://discord.com/channels/999/222/333)\n');
  });
});
