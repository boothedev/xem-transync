import { describe, expect, it } from 'vitest';
import type { TranslationProvider } from '@/translate/provider.js';
import {
  buildReplyPrefix,
  buildSyncedParts,
  type ComponentChunk,
  type SyncedChunk,
  type SyncedPartsInput,
} from '@/sync/pipeline.js';

const ATTACHMENT = 'https://cdn.discordapp.com/attachments/1/2/image.png';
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

function textOf(chunk: SyncedChunk): string {
  if (typeof chunk === 'string') return chunk;
  const text = chunk.components.find((component) => component.type === 10);
  return text !== undefined && 'content' in text ? text.content : '';
}

function componentChunk(chunk: SyncedChunk): ComponentChunk {
  if (typeof chunk === 'string') throw new Error(`Expected a component chunk, got ${chunk}`);
  return chunk;
}

function galleryUrls(chunk: ComponentChunk, galleryIndex = 0): string[] {
  const galleries = chunk.components.filter((component) => component.type === 12);
  return galleries[galleryIndex]!.items.map((item) => item.media.url);
}

describe('buildSyncedParts chunking', () => {
  it('chunks a 4900-char body to <=2000, preferring paragraph breaks, with prefix and links on the first chunk', async () => {
    const paragraphs = ['x'.repeat(700), ...Array.from({ length: 6 }, () => 'y'.repeat(698))];
    const body = paragraphs.join('\n\n');
    expect(body).toHaveLength(4_900);

    const result = await withEcho({
      content: body,
      attachments: [{ url: ATTACHMENT }],
      stickers: [],
      replyPrefix: REPLY_PREFIX,
      from: 'en',
      to: 'en',
    });

    expect(result.chunks.length).toBeGreaterThan(1);
    for (const chunk of result.chunks) {
      const component = componentChunk(chunk);
      expect(textOf(component).length).toBeLessThanOrEqual(2_000);
      expect(component.components.every((item) => item.type === 10 || item.type === 12)).toBe(true);
    }
    expect(textOf(result.chunks[0]!).startsWith(REPLY_PREFIX)).toBe(true);
    expect(galleryUrls(componentChunk(result.chunks[0]!))).toEqual([ATTACHMENT]);
    for (const paragraph of paragraphs) {
      expect(result.chunks.some((chunk) => textOf(chunk).includes(paragraph))).toBe(true);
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
      expect(textOf(chunk).length).toBeLessThanOrEqual(2_000);
    }
    expect(result.chunks.map(textOf).join('')).toBe(body);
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
      expect(result.chunks.every((chunk) => textOf(chunk).trim() !== '')).toBe(true);
      expect(result.chunks.every((chunk) => textOf(chunk).length <= 2_000)).toBe(true);
      expect(result.chunks.map(textOf).join('').replace(/\s/g, '')).toBe(content.replace(/\s/g, ''));
    }
  });

  it('does not append an empty component chunk when a decorated body ends with a separator', async () => {
    const body = `${'b'.repeat(1_800)}\n`;

    const result = await withEcho({
      content: body,
      attachments: [{ url: ATTACHMENT }],
      stickers: [],
      replyPrefix: REPLY_PREFIX,
      from: 'en',
      to: 'en',
    });

    expect(result.chunks).toHaveLength(1);
    const chunk = componentChunk(result.chunks[0]!);
    expect(textOf(chunk)).toBe(`${REPLY_PREFIX}${body}`);
    expect(galleryUrls(chunk)).toEqual([ATTACHMENT]);
    expect(textOf(chunk).trim()).not.toBe('');
  });

  it('moves a paragraph that only fails the reduced first-chunk budget instead of cutting it', async () => {
    const body = 'w'.repeat(1_950);
    const result = await withEcho({
      content: body,
      attachments: [{ url: ATTACHMENT }],
      stickers: [],
      replyPrefix: REPLY_PREFIX,
      from: 'en',
      to: 'en',
    });

    expect(result.chunks.length).toBe(2);
    expect(textOf(result.chunks[0]!)).toBe(REPLY_PREFIX);
    expect(galleryUrls(componentChunk(result.chunks[0]!))).toEqual([ATTACHMENT]);
    expect(textOf(result.chunks[1]!)).toBe(body);
    for (const chunk of result.chunks) {
      expect(textOf(chunk).length).toBeLessThanOrEqual(2_000);
    }
  });

  it('puts non-media URLs in a text display and sticker and media URLs in galleries', async () => {
    const result = await withEcho({
      content: '',
      attachments: [
        {
          url: 'https://cdn.discordapp.com/attachments/1/2/image.png?ex=6b183e1a&is=6b16ec9a&hm=18d',
        },
        { url: 'https://example.com/file.txt' },
      ],
      stickers: [{ id: '55', name: 'crying cat', format: PNG_FORMAT }],
      replyPrefix: '',
      from: 'en',
      to: 'fr',
    });

    expect(result.chunks).toEqual([
      {
        components: [
          { type: 10, content: 'https://example.com/file.txt' },
          { type: 12, items: [{ media: { url: STICKER } }] },
          { type: 12, items: [{ media: { url: ATTACHMENT } }] },
        ],
      },
    ]);
  });

  it('keeps inline emoji in the text display before sticker and media galleries', async () => {
    const result = await withEcho({
      content: 'look <:ded:7>',
      attachments: [
        { url: 'https://cdn.discordapp.com/attachments/1/2/photo.png', contentType: 'image/png' },
        { url: 'https://cdn.discordapp.com/attachments/1/2/clip.mp4', contentType: 'video/mp4' },
        { url: 'https://cdn.discordapp.com/attachments/1/2/readme.pdf', contentType: 'application/pdf' },
      ],
      stickers: [{ id: '55', name: 'crying cat', format: PNG_FORMAT }],
      replyPrefix: '',
      from: 'en',
      to: 'en',
    });

    expect(result.chunks).toEqual([
      {
        components: [
          {
            type: 10,
            content:
              'look [:ded:](https://cdn.discordapp.com/emojis/7.webp?size=48)\n' +
              'https://cdn.discordapp.com/attachments/1/2/readme.pdf',
          },
          {
            type: 12,
            items: [{ media: { url: STICKER } }],
          },
          {
            type: 12,
            items: [
              { media: { url: 'https://cdn.discordapp.com/attachments/1/2/photo.png' } },
              { media: { url: 'https://cdn.discordapp.com/attachments/1/2/clip.mp4' } },
            ],
          },
        ],
      },
    ]);
  });

  it('splits a gallery with more than ten items and keeps category order', async () => {
    const attachments = Array.from({ length: 11 }, (_, index) => ({
      url: `https://cdn.discordapp.com/attachments/1/${index}.png`,
      contentType: 'image/png',
    }));
    const result = await withEcho({
      content: '',
      attachments,
      stickers: [],
      replyPrefix: '',
      from: 'en',
      to: 'en',
    });

    const component = componentChunk(result.chunks[0]!);
    expect(component.components).toHaveLength(2);
    expect(galleryUrls(component, 0)).toHaveLength(10);
    expect(galleryUrls(component, 1)).toEqual([
      'https://cdn.discordapp.com/attachments/1/10.png',
    ]);
  });

  it('uses the media host for GIF stickers, keeps APNG, and skips Lottie', async () => {
    const result = await withEcho({
      content: '',
      attachments: [],
      stickers: [
        { id: '1', name: 'wave', format: GIF_FORMAT },
        { id: '2', name: 'standard', format: 2 },
        { id: '3', name: 'cat', format: 3 },
      ],
      replyPrefix: '',
      from: 'en',
      to: 'en',
    });

    expect(result.chunks).toEqual([
      {
        components: [
          {
            type: 12,
            items: [
              { media: { url: 'https://media.discordapp.net/stickers/1.gif' } },
              { media: { url: 'https://cdn.discordapp.com/stickers/2.png' } },
            ],
          },
        ],
      },
    ]);
  });

  it('puts voice message URLs in the text display as non-media attachments', async () => {
    const result = await withEcho({
      content: '',
      attachments: [
        { url: 'https://cdn.discordapp.com/attachments/1/voice.ogg', contentType: 'audio/ogg' },
        { url: 'https://cdn.discordapp.com/attachments/1/memo.ogg', contentType: 'audio/ogg' },
      ],
      stickers: [],
      replyPrefix: '',
      from: 'en',
      to: 'fr',
    });

    expect(result.chunks).toEqual([
      {
        components: [
          {
            type: 10,
            content:
              'https://cdn.discordapp.com/attachments/1/voice.ogg\n' +
              'https://cdn.discordapp.com/attachments/1/memo.ogg',
          },
        ],
      },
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

  it('renders custom emoji tokens in the body as [:name:] hyperlinks', async () => {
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
      'hi [:ded:](https://cdn.discordapp.com/emojis/1344108473654313020.webp?size=48) ' +
        '[:wave:](https://cdn.discordapp.com/emojis/42.gif?size=48)',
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
      '`<:ded:1>` [:ded:](https://cdn.discordapp.com/emojis/2.webp?size=48) ' +
        '```js\n<:ded:3>\n```',
    ]);
  });

  it('sends exactly one body-template request per target and restores translated placeholders', async () => {
    const calls: Array<{ segments: readonly string[]; from: string; to: string }> = [];
    const provider: TranslationProvider = {
      name: 'fake',
      languages: NO_LANGUAGES,
      async translate(segments, from, to) {
        calls.push({ segments: [...segments], from, to });
        return segments.map((segment) => segment.replace('Hello', 'Bonjour'));
      },
    };

    const result = await buildSyncedParts(
      {
        content: 'Hello `code` <@123> <:wave:42>',
        attachments: [],
        stickers: [],
        replyPrefix: '',
        from: 'en',
        to: 'fr',
      },
      provider,
    );

    expect(calls).toEqual([
      { segments: ['Hello {token:0} {token:1} {token:2}'], from: 'en', to: 'fr' },
    ]);
    expect(calls[0]!.segments[0]).not.toMatch(/<@123>|<:wave:42>|`code`/);
    expect(result.chunks).toEqual([
      'Bonjour `code` <@123> [:wave:](https://cdn.discordapp.com/emojis/42.webp?size=48)',
    ]);
  });

  it('sends the reply snippet and body template in one two-entry call, snippet first', async () => {
    const calls: string[][] = [];
    const provider: TranslationProvider = {
      name: 'fake',
      languages: NO_LANGUAGES,
      async translate(segments) {
        calls.push([...segments]);
        return segments.map((segment) =>
          segment.replace('Hello', 'Bonjour').replace('World', 'Monde'),
        );
      },
    };

    const result = await buildSyncedParts(
      {
        content: 'World <@7>',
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

    expect(calls).toEqual([['Hello', 'World {token:0}']]);
    expect(result.chunks).toEqual([
      '> <@111> [Bonjour](https://discord.com/channels/999/222/333)\nMonde <@7>',
    ]);
  });

  it('flattens spoilers before translation and never restores bars', async () => {
    const calls: string[][] = [];
    const provider: TranslationProvider = {
      name: 'fake',
      languages: NO_LANGUAGES,
      async translate(segments) {
        calls.push([...segments]);
        return segments.map((segment) =>
          segment.replace('hello', 'bonjour').replace('world', 'monde').replace('end', 'fin'),
        );
      },
    };

    const result = await buildSyncedParts(
      {
        content: 'hello ||world <@5>|| end',
        attachments: [],
        stickers: [],
        replyPrefix: '',
        from: 'en',
        to: 'fr',
      },
      provider,
    );

    expect(calls).toEqual([['hello world {token:0} end']]);
    expect(result.chunks).toEqual(['bonjour monde <@5> fin']);
  });

  it('sends content without protected spans as one plain request', async () => {
    const calls: string[][] = [];
    const provider: TranslationProvider = {
      name: 'fake',
      languages: NO_LANGUAGES,
      async translate(segments) {
        calls.push([...segments]);
        return segments.map(() => 'Bonjour le monde');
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
      provider,
    );

    expect(calls).toEqual([['Hello world']]);
    expect(result.chunks).toEqual(['Bonjour le monde']);
  });

  it('translates the reply snippet and body in one call, snippet first', async () => {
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

describe('whitespace preservation around translated text', () => {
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
      'hello [:ded:](https://cdn.discordapp.com/emojis/1.webp?size=48) world',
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
      'first\n[:ded:](https://cdn.discordapp.com/emojis/1.webp?size=48)\nsecond',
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

  it('sends whitespace around placeholders as part of the single template', async () => {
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

    expect(batches).toEqual([['hello \n {token:0}']]);
    expect(result.chunks).toEqual(['hello \n <@123>']);
  });

  it('preserves outer whitespace when the provider trims the template', async () => {
    const result = await buildSyncedParts(
      {
        content: '  hello <:ded:1>\n ',
        attachments: [],
        stickers: [],
        replyPrefix: '',
        from: 'en',
        to: 'fr',
      },
      trimmingProvider,
    );

    expect(result.chunks).toEqual([
      '  hello [:ded:](https://cdn.discordapp.com/emojis/1.webp?size=48)\n ',
    ]);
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

describe('placeholder-only bodies', () => {
  it('does not call the provider for a mention-only message', async () => {
    let calls = 0;
    const provider: TranslationProvider = {
      name: 'counting',
      languages: NO_LANGUAGES,
      async translate(segments) {
        calls += 1;
        return [...segments];
      },
    };

    const result = await buildSyncedParts(
      {
        content: '<@123>',
        attachments: [],
        stickers: [],
        replyPrefix: '',
        from: 'en',
        to: 'fr',
      },
      provider,
    );

    expect(calls).toBe(0);
    expect(result.chunks).toEqual(['<@123>']);
  });

  it('does not call the provider for an emoji-only message and still renders the link', async () => {
    let calls = 0;
    const provider: TranslationProvider = {
      name: 'counting',
      languages: NO_LANGUAGES,
      async translate(segments) {
        calls += 1;
        return [...segments];
      },
    };

    const result = await buildSyncedParts(
      {
        content: '<:ded:1>',
        attachments: [],
        stickers: [],
        replyPrefix: '',
        from: 'en',
        to: 'fr',
      },
      provider,
    );

    expect(calls).toBe(0);
    expect(result.chunks).toEqual([
      '[:ded:](https://cdn.discordapp.com/emojis/1.webp?size=48)',
    ]);
  });

  it('does not call the provider for a code-fence-only message', async () => {
    let calls = 0;
    const provider: TranslationProvider = {
      name: 'counting',
      languages: NO_LANGUAGES,
      async translate(segments) {
        calls += 1;
        return [...segments];
      },
    };
    const content = '```js\nconst x = 1;\n```';

    const result = await buildSyncedParts(
      { content, attachments: [], stickers: [], replyPrefix: '', from: 'en', to: 'fr' },
      provider,
    );

    expect(calls).toBe(0);
    expect(result.chunks).toEqual([content]);
  });

  it('does not call the provider for a literal-placeholder-only message', async () => {
    let calls = 0;
    const provider: TranslationProvider = {
      name: 'counting',
      languages: NO_LANGUAGES,
      async translate(segments) {
        calls += 1;
        return [...segments];
      },
    };

    const result = await buildSyncedParts(
      {
        content: '{token:0}',
        attachments: [],
        stickers: [],
        replyPrefix: '',
        from: 'en',
        to: 'fr',
      },
      provider,
    );

    expect(calls).toBe(0);
    expect(result.chunks).toEqual(['{token:0}']);
  });

  it('still translates text mixed with tokens', async () => {
    const calls: string[][] = [];
    const provider: TranslationProvider = {
      name: 'recording',
      languages: NO_LANGUAGES,
      async translate(segments) {
        calls.push([...segments]);
        return segments.map((segment) => segment.replace('hello', 'bonjour'));
      },
    };

    const result = await buildSyncedParts(
      {
        content: 'hello <@123>',
        attachments: [],
        stickers: [],
        replyPrefix: '',
        from: 'en',
        to: 'fr',
      },
      provider,
    );

    expect(calls).toEqual([['hello {token:0}']]);
    expect(result.chunks).toEqual(['bonjour <@123>']);
  });
});

describe('surrogate-safe chunk boundaries', () => {
  function hasLoneSurrogate(value: string): boolean {
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = value.charCodeAt(index + 1);
        if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
        index += 1;
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        return true;
      }
    }
    return false;
  }

  it('does not split an astral character at a hard cut', async () => {
    const content = `${'a'.repeat(1_999)}${'😀'.repeat(5)}`;
    const result = await withEcho({
      content,
      attachments: [],
      stickers: [],
      replyPrefix: '',
      from: 'en',
      to: 'fr',
    });

    expect(result.chunks.map(textOf).join('')).toBe(content);
    for (const chunk of result.chunks) {
      expect(textOf(chunk).length).toBeLessThanOrEqual(2_000);
      expect(hasLoneSurrogate(textOf(chunk))).toBe(false);
    }
  });
});
