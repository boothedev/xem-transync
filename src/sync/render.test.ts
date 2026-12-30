import { describe, expect, it } from 'vitest';
import {
  attachmentUrls,
  customEmojiLink,
  escapeLinkLabel,
  isMediaAttachment,
  resolveSnippet,
  stickerLinks,
  stickerUrls,
  type SnippetLookups,
} from '@/sync/render.js';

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

describe('attachment URLs and sticker links', () => {
  it('emits one bare URL per attachment, in input order', () => {
    expect(
      attachmentUrls([
        { url: 'https://cdn.discordapp.com/attachments/1/a.png' },
        { url: 'https://example.com/r.pdf' },
      ]),
    ).toEqual([
      'https://cdn.discordapp.com/attachments/1/a.png',
      'https://example.com/r.pdf',
    ]);
  });

  it('strips signed query strings from attachment URLs, keeping the path intact', () => {
    expect(
      attachmentUrls([
        {
          url: 'https://cdn.discordapp.com/attachments/1/a.png?ex=6b183e1a&is=6b16ec9a&hm=18d',
        },
      ]),
    ).toEqual(['https://cdn.discordapp.com/attachments/1/a.png']);
  });

  it('leaves attachment URLs without a query string unchanged', () => {
    expect(
      attachmentUrls([
        { url: 'https://cdn.discordapp.com/attachments/1/a%20b.png' },
        { url: 'https://example.com/r.pdf' },
        { url: '' },
      ]),
    ).toEqual([
      'https://cdn.discordapp.com/attachments/1/a%20b.png',
      'https://example.com/r.pdf',
      '',
    ]);
  });

  it('emits a voice message URL bare, with no voice label or query string', () => {
    expect(
      attachmentUrls([
        {
          url: 'https://cdn.discordapp.com/attachments/1202504489664385100/1579550032456056996/voice-message.ogg?ex=6b183e1a&is=6b16ec9a&hm=18d',
        },
      ]),
    ).toEqual([
      'https://cdn.discordapp.com/attachments/1202504489664385100/1579550032456056996/voice-message.ogg',
    ]);
  });

  it('removes a trailing lone question mark', () => {
    expect(
      attachmentUrls([{ url: 'https://cdn.discordapp.com/attachments/1/a.png?' }]),
    ).toEqual(['https://cdn.discordapp.com/attachments/1/a.png']);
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

  it('emits bare sticker URLs and drops Standard stickers', () => {
    expect(
      stickerUrls([
        { id: '1', name: 'default', format: PNG_FORMAT, type: STANDARD_STICKER },
        { id: '2', name: 'crying cat', format: PNG_FORMAT, type: GUILD_STICKER },
        { id: '3', name: 'wave', format: GIF_FORMAT, type: GUILD_STICKER },
      ]),
    ).toEqual([
      'https://cdn.discordapp.com/stickers/2.png',
      'https://cdn.discordapp.com/stickers/3.gif',
    ]);
  });

  it('classifies image and video attachments as media and everything else as non-media', () => {
    expect(isMediaAttachment({ url: 'https://cdn/1/a.png', contentType: 'image/png' })).toBe(true);
    expect(isMediaAttachment({ url: 'https://cdn/1/a.mp4', contentType: 'video/mp4' })).toBe(true);
    expect(isMediaAttachment({ url: 'https://cdn/1/a.pdf', contentType: 'application/pdf' })).toBe(
      false,
    );
    expect(isMediaAttachment({ url: 'https://cdn/1/voice.ogg', contentType: 'audio/ogg' })).toBe(
      false,
    );
    expect(isMediaAttachment({ url: 'https://cdn/1/a.jpg?ex=1', contentType: null })).toBe(true);
    expect(isMediaAttachment({ url: 'https://cdn/1/a.txt', contentType: null })).toBe(false);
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

  it('strips spoiler bars while resolving entities inside them', async () => {
    const snippet = await resolveSnippet(
      'hi ||secret <@1>|| there',
      lookups({ user: (id) => (id === '1' ? 'Alice' : undefined) }),
    );

    expect(snippet).toBe('hi secret @Alice there');
  });

  it('removes plain spoiler pairs and keeps their text', async () => {
    expect(await resolveSnippet('a ||b|| c', lookups())).toBe('a b c');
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

  it('does not cut between the surrogate halves of an emoji', async () => {
    const snippet = await resolveSnippet(`${'a'.repeat(279)}😀`, lookups());

    expect(snippet).toBe(`${'a'.repeat(279)}…`);
    expect(snippet).toHaveLength(280);
  });
});
