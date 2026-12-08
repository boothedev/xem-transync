import { describe, expect, it } from 'vitest';
import {
  attachmentLinks,
  customEmojiLink,
  escapeLinkLabel,
  formatDuration,
  resolveSnippet,
  stickerLinks,
  type SnippetLookups,
} from './render.js';

/** Discord StickerType / StickerFormatType values, kept numeric for pure tests. */
const STANDARD_STICKER = 1;
const GUILD_STICKER = 2;
const PNG_FORMAT = 1;
const GIF_FORMAT = 4;

const lookups = (overrides: Partial<SnippetLookups> = {}): SnippetLookups => ({
  user: () => undefined,
  channel: () => undefined,
  role: () => undefined,
  ...overrides,
});

describe('escapeLinkLabel', () => {
  it('escapes backslashes and square brackets only', () => {
    expect(escapeLinkLabel('a[b]c\\d (ok)')).toBe('a\\[b\\]c\\\\d (ok)');
  });
});

describe('customEmojiLink', () => {
  it('links static emoji as webp and animated emoji as gif', () => {
    expect(customEmojiLink('<:ded:1344108473654313020>')).toBe(
      '[[emoji:ded]](https://cdn.discordapp.com/emojis/1344108473654313020.webp?size=48)',
    );
    expect(customEmojiLink('<a:wave:42>')).toBe(
      '[[emoji:wave]](https://cdn.discordapp.com/emojis/42.gif?size=48)',
    );
  });

  it('leaves code, mentions and other tokens verbatim', () => {
    expect(customEmojiLink('`<:ded:1>`')).toBe('`<:ded:1>`');
    expect(customEmojiLink('`<a:wave:1>`')).toBe('`<a:wave:1>`');
    expect(customEmojiLink('<@123>')).toBe('<@123>');
    expect(customEmojiLink('https://example.com')).toBe('https://example.com');
  });
});

describe('formatDuration', () => {
  it('formats m:ss and lets minutes exceed 59', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(59)).toBe('0:59');
    expect(formatDuration(60)).toBe('1:00');
    expect(formatDuration(3661)).toBe('61:01');
    expect(formatDuration(4503)).toBe('75:03');
    expect(formatDuration(65.9)).toBe('1:05');
  });
});

describe('attachment and sticker links', () => {
  it('renders categorized attachment links in order', () => {
    expect(
      attachmentLinks([
        { name: 'image.png', url: 'https://cdn.discordapp.com/attachments/1/a.png' },
        { name: 'report[1].pdf', url: 'https://example.com/r.pdf' },
      ]),
    ).toEqual([
      '[[attachment:image.png]](https://cdn.discordapp.com/attachments/1/a.png)',
      '[[attachment:report\\[1\\].pdf]](https://example.com/r.pdf)',
    ]);
  });

  it('links voice messages by m:ss duration and falls back to the filename', () => {
    expect(
      attachmentLinks([
        { name: 'voice-message.ogg', url: 'https://cdn.discordapp.com/v/1', voice: true, duration: 65 },
        { name: 'memo.ogg', url: 'https://cdn.discordapp.com/v/2', voice: true },
        { name: 'none.ogg', url: 'https://cdn.discordapp.com/v/3', voice: true, duration: null },
      ]),
    ).toEqual([
      '[[voice:1:05]](https://cdn.discordapp.com/v/1)',
      '[[voice:memo.ogg]](https://cdn.discordapp.com/v/2)',
      '[[voice:none.ogg]](https://cdn.discordapp.com/v/3)',
    ]);
  });

  it('drops Standard stickers and maps formats to extensions', () => {
    expect(
      stickerLinks([
        { id: '1', name: 'default', format: PNG_FORMAT, type: STANDARD_STICKER },
        { id: '2', name: 'crying cat', format: PNG_FORMAT, type: GUILD_STICKER },
        { id: '3', name: 'wave', format: GIF_FORMAT, type: GUILD_STICKER },
        { id: '4', name: 'lottie', format: 3, type: GUILD_STICKER },
      ]),
    ).toEqual([
      '[[sticker:crying cat]](https://cdn.discordapp.com/stickers/2.png)',
      '[[sticker:wave]](https://cdn.discordapp.com/stickers/3.gif)',
      '[[sticker:lottie]](https://cdn.discordapp.com/stickers/4.png)',
    ]);
  });
});

describe('resolveSnippet', () => {
  it('resolves user, channel and role mentions and strips custom emoji names', async () => {
    const snippet = await resolveSnippet(
      'hi <@1> <@!2> in <#3> <@&4> <:ded:5> <a:wave:6>',
      lookups({
        user: (id) => (id === '1' ? 'Alice' : undefined),
        channel: (id) => (id === '3' ? 'general' : undefined),
        role: (id) => (id === '4' ? 'Mods' : undefined),
      }),
    );

    expect(snippet).toBe('hi @Alice @2 in #general @Mods :ded: :wave:');
  });

  it('falls back to raw ids when lookups miss or throw, never rejecting', async () => {
    const snippet = await resolveSnippet(
      '<@7> <#8> <@&9>',
      lookups({
        user: () => {
          throw new Error('boom');
        },
        channel: () => Promise.resolve(null),
        role: () => undefined,
      }),
    );

    expect(snippet).toBe('@7 #8 @9');
  });

  it('normalizes CRLF, CR and LF to single spaces without double spacing', async () => {
    const snippet = await resolveSnippet('  a\r\n\r\nb \n c\rd  ', lookups());
    expect(snippet).toBe('a b c d');
  });

  it('truncates to 280 characters and appends an ellipsis only when longer', async () => {
    const short = 'x'.repeat(280);
    expect(await resolveSnippet(short, lookups())).toBe(short);

    const long = await resolveSnippet('y'.repeat(300), lookups());
    expect(long).toBe(`${'y'.repeat(280)}…`);
    expect(long).toHaveLength(281);
  });
});
