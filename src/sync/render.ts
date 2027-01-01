import { StickerFormatType } from 'discord.js';

/** Longest quoted snippet shown in a reply preamble, in code units. */
export const SNIPPET_MAX_LENGTH = 40;

const EMOJI_CDN = 'https://cdn.discordapp.com/emojis';
const STICKER_CDN = 'https://cdn.discordapp.com/stickers';
const STICKER_MEDIA_CDN = 'https://media.discordapp.net/stickers';

/** Escapes characters that would otherwise break a Markdown link label. */
export function escapeLinkLabel(text: string): string {
  return text.replace(/[\\[\]]/g, (character) => `\\${character}`);
}

const CUSTOM_EMOJI_TOKEN = /^<(a?):([\w~]+):(\d+)>$/;

/**
 * Renders one protected token. Custom emoji become `[:name:]` hyperlinks (GIF
 * for animated, WebP for static); every other token (code, mentions, URLs,
 * timestamps) stays verbatim.
 */
export function customEmojiText(token: string): string {
  const match = CUSTOM_EMOJI_TOKEN.exec(token);
  if (match === null) return token;
  const [, animated, name, id] = match;
  const extension = animated === 'a' ? 'gif' : 'webp';
  return `[:${name}:](${EMOJI_CDN}/${id}.${extension}?size=48)`;
}

export interface AttachmentUrlInput {
  url: string;
  contentType?: string | null;
}

/**
 * One bare URL per attachment, in input order; Discord auto-formats them.
 * Discord's CDN URLs carry expiring signature query parameters, so everything
 * from the first `?` is dropped while the original scheme/host/path is kept.
 */
export function attachmentUrls(attachments: readonly AttachmentUrlInput[]): string[] {
  return attachments.map((attachment) => withoutQuery(attachment.url));
}

/** Drops the query string without re-encoding the path. */
function withoutQuery(url: string): string {
  const queryStart = url.indexOf('?');
  return queryStart === -1 ? url : url.slice(0, queryStart);
}

const MEDIA_EXTENSION = /\.(?:avif|bmp|gif|heic|heif|jpe?g|png|svg|tiff?|webp|avi|flv|m4v|mkv|mov|mp4|mpe?g|ogv|webm|wmv)$/i;

/**
 * True for image and video attachments; everything else (documents, audio,
 * voice messages, archives) is a non-media attachment. Uses the MIME type when
 * Discord supplies one and falls back to the URL extension otherwise.
 */
export function isMediaAttachment(attachment: AttachmentUrlInput): boolean {
  const contentType = attachment.contentType?.split(';')[0]?.trim().toLowerCase();
  if (contentType) {
    return contentType.startsWith('image/') || contentType.startsWith('video/');
  }
  return MEDIA_EXTENSION.test(withoutQuery(attachment.url));
}

export interface StickerLinkInput {
  id: string;
  name: string;
  format: number;
}

/** PNG for static/APNG stickers, GIF for animated GIF stickers. */
export function stickerExtension(format: number): string {
  return format === StickerFormatType.GIF ? 'gif' : 'png';
}

/**
 * Sticker CDN URL for renderable formats. GIF stickers are served from the
 * media host; Lottie stickers have no image endpoint (only `.json`).
 */
function stickerUrl(sticker: StickerLinkInput): string {
  return sticker.format === StickerFormatType.GIF
    ? `${STICKER_MEDIA_CDN}/${sticker.id}.gif`
    : `${STICKER_CDN}/${sticker.id}.png`;
}

/** One CDN image URL per renderable sticker, in input order. */
export function stickerUrls(stickers: readonly StickerLinkInput[]): string[] {
  return stickers
    .filter((sticker) => sticker.format !== StickerFormatType.Lottie)
    .map(stickerUrl);
}

/**
 * One masked link per renderable sticker, in input order. Lottie stickers are
 * skipped because Discord serves them as JSON rather than a renderable image;
 * Standard PNG/APNG stickers use the same public CDN image endpoint as guild
 * stickers.
 */
export function stickerLinks(stickers: readonly StickerLinkInput[]): string[] {
  return stickers
    .filter((sticker) => sticker.format !== StickerFormatType.Lottie)
    .map(
      (sticker) =>
        `[[sticker:${escapeLinkLabel(sticker.name)}]](${stickerUrl(sticker)})`,
    );
}

export type SnippetLookup = (
  id: string,
) => string | null | undefined | Promise<string | null | undefined>;

/** Cache-first lookups used to turn snippet entities into plain text. */
export interface SnippetLookups {
  user: SnippetLookup;
  channel: SnippetLookup;
  role: SnippetLookup;
}

const SNIPPET_ENTITY = /<@!?(\d+)>|<@&(\d+)>|<#(\d+)>|<a?:([\w~]+):(\d+)>/g;
const RENDERED_EMOJI_LINK =
  /\[\[emoji:([\w~]+)\]\]\([^)]*\)|\[:([\w~]+):\]\([^)]*\)/g;

async function resolvedName(
  lookup: SnippetLookup,
  id: string,
  sigil: '@' | '#',
  fallback: string,
): Promise<string> {
  try {
    const name = await lookup(id);
    return name ? `${sigil}${name}` : fallback;
  } catch {
    return fallback;
  }
}

function normalizeSnippet(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, ' ').trim();
}

/**
 * Converts a referenced message's raw content into the plain quoted snippet:
 * mentions become readable names, custom emoji (raw or legacy rendered link)
 * become `:name:`, newlines become single spaces, and over-long text is
 * truncated with an ellipsis. Lookup failures fall back to the raw id and never
 * reject.
 */
export async function resolveSnippet(
  content: string,
  lookups: SnippetLookups,
): Promise<string> {
  // Spoilers are flattened into plain quoted text; only the bars are dropped.
  // Copies carry emoji as Markdown links (current `[:name:](url)` and legacy
  // `[[emoji:name]](url)`); collapse them to `:name:` before length checks so
  // URLs and ids never reach the quote.
  const source = content
    .replace(/\|\|/g, '')
    .replace(
      RENDERED_EMOJI_LINK,
      (_match, legacy: string | undefined, current: string | undefined) =>
        `:${legacy ?? current}:`,
    );
  const parts: Array<string | Promise<string>> = [];
  const pattern = new RegExp(SNIPPET_ENTITY.source, 'g');
  let lastIndex = 0;

  for (const match of source.matchAll(pattern)) {
    const index = match.index ?? 0;
    parts.push(source.slice(lastIndex, index));
    lastIndex = index + match[0].length;

    if (match[1] !== undefined) {
      parts.push(resolvedName(lookups.user, match[1], '@', `@${match[1]}`));
    } else if (match[2] !== undefined) {
      parts.push(resolvedName(lookups.role, match[2], '@', `@${match[2]}`));
    } else if (match[3] !== undefined) {
      parts.push(resolvedName(lookups.channel, match[3], '#', `#${match[3]}`));
    } else if (match[4] !== undefined) {
      parts.push(`:${match[4]}:`);
    }
  }

  parts.push(source.slice(lastIndex));

  const text = normalizeSnippet((await Promise.all(parts)).join(''));
  if (text.length <= SNIPPET_MAX_LENGTH) return text;

  let end = SNIPPET_MAX_LENGTH - 2;
  const previous = text.charCodeAt(end - 1);
  const next = text.charCodeAt(end);
  if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
    end -= 1;
  }
  return `${text.slice(0, end)}…`;
}
