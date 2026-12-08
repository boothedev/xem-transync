import { attachmentLinks, customEmojiLink, escapeLinkLabel, stickerLinks } from './render.js';
import type { TranslationProvider } from '../translate/provider.js';
import { reassembleWithRenderer, tokenize, type Segment } from './tokenize.js';

const MAX_CHUNK_LENGTH = 2_000;

export interface ReplyQuoteInput {
  guildId: string | number;
  authorId: string | number;
  channelId: string | number;
  messageId: string | number;
  snippet: string;
}

export interface SyncedAttachment {
  name: string;
  url: string;
}

export interface SyncedSticker {
  id: string;
  name: string;
  /** Discord's `StickerFormatType`. */
  format: number;
}

export interface SyncedPartsInput {
  content: string;
  attachments: ReadonlyArray<SyncedAttachment>;
  stickers: ReadonlyArray<SyncedSticker>;
  /** Pre-built preamble; ignored when `reply` is present. */
  replyPrefix?: string;
  /** Reply quote to translate for this target and render as the preamble. */
  reply?: ReplyQuoteInput;
  from: string;
  to: string;
}

export interface SyncedParts {
  chunks: string[];
}

export interface ReplyPrefixInput {
  guildId: string | number;
  authorId: string | number;
  channelId: string | number;
  messageId: string | number;
  snippet: string;
}

function hardSplit(text: string, limit: number): string[] {
  const pieces: string[] = [];
  for (let offset = 0; offset < text.length; offset += limit) {
    pieces.push(text.slice(offset, offset + limit));
  }
  return pieces;
}

/**
 * Splits a body into chunks of at most `firstLimit` (first chunk) and
 * `restLimit` (later chunks). Cuts prefer paragraph breaks, then line breaks,
 * and only hard-cut when a single line has no break inside the limit.
 */
function chunkBody(body: string, firstLimit: number, restLimit: number): string[] {
  if (body === '') return [];

  const chunks: string[] = [];
  let remaining = body;
  let limit = firstLimit;

  while (remaining.length > limit) {
    let cut = remaining.lastIndexOf('\n\n', limit);
    let separatorLength = cut > 0 ? 2 : 0;

    if (cut <= 0) {
      cut = remaining.lastIndexOf('\n', limit);
      separatorLength = cut > 0 ? 1 : 0;
    }
    if (cut <= 0) {
      // No break fits in the first (reduced) chunk. If the leading paragraph
      // itself fits a full chunk, give the first chunk only the preamble and
      // move the paragraph rather than cutting through it.
      const paragraphEnd = remaining.indexOf('\n\n');
      const leadingLength = paragraphEnd === -1 ? remaining.length : paragraphEnd;
      if (limit < restLimit && leadingLength <= restLimit) {
        chunks.push('');
        limit = restLimit;
        continue;
      }
      cut = limit;
      separatorLength = 0;
    }

    const piece = remaining.slice(0, cut);
    remaining = remaining.slice(cut + separatorLength);

    // Whitespace-only pieces are separators, not content; never emit them.
    // Keep the first-chunk limit until a real chunk is actually emitted.
    if (piece.trim() !== '') {
      chunks.push(piece);
      limit = restLimit;
    }
  }

  if (remaining.trim() !== '') chunks.push(remaining);
  return chunks;
}

/** Discord rejects empty content, so blank chunks must never be returned. */
function nonEmptyChunks(chunks: readonly string[]): string[] {
  return chunks.filter((chunk) => chunk.trim() !== '');
}

async function translateParts(
  input: SyncedPartsInput,
  provider: TranslationProvider,
): Promise<{ body: string; replyPrefix: string }> {
  const segments = input.content === '' ? [] : tokenize(input.content);
  const translatable = segments
    .filter((segment: Segment) => segment.type !== 'token')
    .map((segment) => segment.value);

  const snippet = input.reply?.snippet;
  const translated = await provider.translate(
    snippet === undefined ? translatable : [snippet, ...translatable],
    input.from,
    input.to,
  );

  const bodyTranslations = snippet === undefined ? translated : translated.slice(1);
  const body =
    segments.length === 0
      ? ''
      : reassembleWithRenderer(segments, bodyTranslations, customEmojiLink);

  const translatedSnippet = snippet === undefined ? undefined : (translated[0] ?? '');
  const replyPrefix =
    input.reply !== undefined && translatedSnippet !== undefined
      ? buildReplyPrefix({ ...input.reply, snippet: translatedSnippet })
      : (input.replyPrefix ?? '');

  return { body, replyPrefix };
}

/**
 * Builds the translated body plus attachment/sticker links and chunk layout for
 * one target channel. Pure apart from the injected provider call.
 */
export async function buildSyncedParts(
  input: SyncedPartsInput,
  provider: TranslationProvider,
): Promise<SyncedParts> {
  const { body, replyPrefix } = await translateParts(input, provider);

  const linkLines = [
    ...attachmentLinks(input.attachments),
    ...stickerLinks(input.stickers),
  ];
  const linkList = linkLines.join('\n');
  const suffix = linkList === '' ? '' : (body === '' ? '' : '\n') + linkList;

  if (replyPrefix.length + body.length + suffix.length <= MAX_CHUNK_LENGTH) {
    return { chunks: nonEmptyChunks([replyPrefix + body + suffix]) };
  }

  // Pathological decorations cannot share a chunk with the body. Keep output
  // order but fall back to simple hard cuts so every chunk still fits.
  if (replyPrefix.length + suffix.length >= MAX_CHUNK_LENGTH) {
    const chunks = [...hardSplit(replyPrefix, MAX_CHUNK_LENGTH)];
    if (body !== '') chunks.push(...chunkBody(body, MAX_CHUNK_LENGTH, MAX_CHUNK_LENGTH));
    if (suffix !== '') chunks.push(...hardSplit(suffix, MAX_CHUNK_LENGTH));
    return { chunks: nonEmptyChunks(chunks) };
  }

  const firstLimit = MAX_CHUNK_LENGTH - replyPrefix.length - suffix.length;
  const bodyChunks = chunkBody(body, firstLimit, MAX_CHUNK_LENGTH);
  const firstBody = bodyChunks[0] ?? '';
  const firstSuffix = linkList === '' ? '' : (firstBody === '' ? linkList : `\n${linkList}`);
  return {
    chunks: nonEmptyChunks([replyPrefix + firstBody + firstSuffix, ...bodyChunks.slice(1)]),
  };
}

/** Formats the fake reply preamble used on webhook copies. */
export function buildReplyPrefix(input: ReplyPrefixInput): string {
  return (
    `> <@${input.authorId}> [${escapeLinkLabel(input.snippet)}]` +
    `(https://discord.com/channels/${input.guildId}/${input.channelId}/${input.messageId})\n`
  );
}
