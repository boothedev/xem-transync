import { translateSegments } from './translate/azure.js';
import { reassemble, tokenize, type Segment } from './tokenize.js';

const MAX_CHUNK_LENGTH = 2_000;
const DEFAULT_SNIPPET_LENGTH = 280;
const STICKER_CDN = 'https://cdn.discordapp.com/stickers';

export interface ReplyQuoteInput {
  guildId: string | number;
  authorId: string | number;
  channelId: string | number;
  messageId: string | number;
  snippet: string;
}

export interface SyncedPartsInput {
  content: string;
  attachments: ReadonlyArray<{ url: string }>;
  stickers: ReadonlyArray<{ id: string }>;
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
): Promise<{ body: string; replyPrefix: string }> {
  const segments = input.content === '' ? [] : tokenize(input.content);
  const translatable = segments
    .filter((segment: Segment) => segment.type !== 'token')
    .map((segment) => segment.value);

  const snippet = input.reply?.snippet;
  const translated = await translateSegments(
    snippet === undefined ? translatable : [snippet, ...translatable],
    input.from,
    input.to,
  );

  const bodyTranslations = snippet === undefined ? translated : translated.slice(1);
  const body = segments.length === 0 ? '' : reassemble(segments, bodyTranslations);

  const translatedSnippet = snippet === undefined ? undefined : (translated[0] ?? '');
  const replyPrefix =
    input.reply !== undefined && translatedSnippet !== undefined
      ? buildReplyPrefix({ ...input.reply, snippet: translatedSnippet })
      : (input.replyPrefix ?? '');

  return { body, replyPrefix };
}

/**
 * Builds the translated body plus attachment/sticker links and chunk layout for
 * one target channel. Pure apart from the Azure call; `from === to` skips it.
 */
export async function buildSyncedParts(input: SyncedPartsInput): Promise<SyncedParts> {
  const { body, replyPrefix } = await translateParts(input);

  const linkLines = [
    ...input.attachments.map((attachment) => `[.](${attachment.url})`),
    ...input.stickers.map((sticker) => `[.](${STICKER_CDN}/${sticker.id}.png)`),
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
    `<@${input.authorId}> [> ${input.snippet}]` +
    `(https://discord.com/channels/${input.guildId}/${input.channelId}/${input.messageId})\n`
  );
}

/**
 * Truncates quoted content to `max` code units, appending an ellipsis.
 * Protected tokens (code, mentions, URLs, emoji, timestamps) are never cut;
 * truncation stops before one that would not fit.
 */
export function truncateSnippet(content: string, max = DEFAULT_SNIPPET_LENGTH): string {
  if (content.length <= max) return content;

  const segments = tokenize(content);
  let result = '';

  for (const segment of segments) {
    const renderedLength =
      segment.type === 'spoiler' ? segment.value.length + 4 : segment.value.length;

    if (result.length + renderedLength <= max) {
      result += segment.type === 'spoiler' ? `||${segment.value}||` : segment.value;
      continue;
    }

    if (segment.type === 'text') {
      result += segment.value.slice(0, Math.max(0, max - result.length));
    }
    return `${result.trimEnd()}…`;
  }

  return result;
}
