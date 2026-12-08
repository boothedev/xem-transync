import { StickerFormatType, StickerType } from 'discord.js';

/** Longest quoted snippet shown in a reply preamble, in code units. */
export const SNIPPET_MAX_LENGTH = 280;

const EMOJI_CDN = 'https://cdn.discordapp.com/emojis';
const STICKER_CDN = 'https://cdn.discordapp.com/stickers';

/** Escapes characters that would otherwise break a Markdown link label. */
export function escapeLinkLabel(text: string): string {
  return text.replace(/[\\[\]]/g, (character) => `\\${character}`);
}

const CUSTOM_EMOJI_TOKEN = /^<(a?):([\w~]+):(\d+)>$/;

/**
 * Renders one protected token. Custom emoji become clickable image links
 * (GIF for animated, WebP for static); every other token (code, mentions, URLs,
 * timestamps) stays verbatim.
 */
export function customEmojiLink(token: string): string {
  const match = CUSTOM_EMOJI_TOKEN.exec(token);
  if (match === null) return token;
  const [, animated, name, id] = match;
  const extension = animated === 'a' ? 'gif' : 'webp';
  return `[[emoji:${name}]](${EMOJI_CDN}/${id}.${extension}?size=48)`;
}

export interface AttachmentLinkInput {
  name: string;
  url: string;
  /** Set for Discord voice messages; they are linked, never transcribed. */
  voice?: boolean;
  /** Voice message length in seconds when Discord provided it. */
  duration?: number | null;
}

/** Formats a duration as `m:ss`; minutes are never capped (e.g. `75:03`). */
export function formatDuration(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const minutes = Math.floor(total / 60);
  const remainder = total % 60;
  return `${minutes}:${remainder.toString().padStart(2, '0')}`;
}

/** One masked link per attachment, in input order. */
export function attachmentLinks(attachments: readonly AttachmentLinkInput[]): string[] {
  return attachments.map((attachment) => {
    let kind: string;
    if (attachment.voice) {
      kind =
        attachment.duration === null || attachment.duration === undefined
          ? `voice:${attachment.name}`
          : `voice:${formatDuration(attachment.duration)}`;
    } else {
      kind = `attachment:${attachment.name}`;
    }
    return `[[${escapeLinkLabel(kind)}]](${attachment.url})`;
  });
}

export interface StickerLinkInput {
  id: string;
  name: string;
  format: number;
  /** Discord's `StickerType`; `Standard` stickers are not linked. */
  type?: number | null;
}

/** PNG for static/APNG/Lottie, GIF for animated GIF stickers. */
export function stickerExtension(format: number): string {
  return format === StickerFormatType.GIF ? 'gif' : 'png';
}

/**
 * One masked link per linkable sticker, in input order. Discord's default
 * (Standard) stickers are dropped because their CDN URL is not public content.
 */
export function stickerLinks(stickers: readonly StickerLinkInput[]): string[] {
  return stickers
    .filter((sticker) => sticker.type !== StickerType.Standard)
    .map(
      (sticker) =>
        `[[sticker:${escapeLinkLabel(sticker.name)}]](${STICKER_CDN}/${sticker.id}.${stickerExtension(sticker.format)})`,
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
 * mentions become readable names, custom emoji become `:name:`, newlines become
 * single spaces, and over-long text is truncated with an ellipsis. Lookup
 * failures fall back to the raw id and never reject.
 */
export async function resolveSnippet(
  content: string,
  lookups: SnippetLookups,
): Promise<string> {
  const parts: Array<string | Promise<string>> = [];
  const pattern = new RegExp(SNIPPET_ENTITY.source, 'g');
  let lastIndex = 0;

  for (const match of content.matchAll(pattern)) {
    const index = match.index ?? 0;
    parts.push(content.slice(lastIndex, index));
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

  parts.push(content.slice(lastIndex));

  const text = normalizeSnippet((await Promise.all(parts)).join(''));
  return text.length > SNIPPET_MAX_LENGTH
    ? `${text.slice(0, SNIPPET_MAX_LENGTH)}…`
    : text;
}
