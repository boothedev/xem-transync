import { ComponentType, type APIMediaGalleryComponent, type APIMessageTopLevelComponent, type APITextDisplayComponent } from 'discord.js';
import {
  attachmentUrls,
  customEmojiText,
  escapeLinkLabel,
  isMediaAttachment,
  stickerUrls,
} from '@/sync/render.js';
import type { TranslationProvider } from '@/translate/provider.js';
import { extractTokens, fillTokens, hasTranslatableText } from '@/sync/tokenize.js';

const MAX_CHUNK_LENGTH = 2_000;
const MAX_GALLERY_ITEMS = 10;

export interface ReplyQuoteInput {
  guildId: string | number;
  authorId: string | number;
  channelId: string | number;
  messageId: string | number;
  snippet: string;
}

export interface SyncedAttachment {
  url: string;
  contentType?: string | null;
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

export interface ComponentChunk {
  components: APIMessageTopLevelComponent[];
}

export type SyncedChunk = string | ComponentChunk;

export interface SyncedParts {
  chunks: SyncedChunk[];
}

export interface ReplyPrefixInput {
  guildId: string | number;
  authorId: string | number;
  channelId: string | number;
  messageId: string | number;
  snippet: string;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Moves a hard cut back one unit when it would split a surrogate pair. */
function safeCutEnd(text: string, start: number, end: number): number {
  if (
    end - 1 > start &&
    end < text.length &&
    isHighSurrogate(text.charCodeAt(end - 1)) &&
    isLowSurrogate(text.charCodeAt(end))
  ) {
    return end - 1;
  }
  return end;
}

function hardSplit(text: string, limit: number): string[] {
  const pieces: string[] = [];
  let offset = 0;

  while (offset < text.length) {
    let end = Math.min(offset + limit, text.length);
    const safeEnd = safeCutEnd(text, offset, end);
    if (safeEnd > offset) end = safeEnd;
    pieces.push(text.slice(offset, end));
    offset = end;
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
      cut = safeCutEnd(remaining, 0, limit);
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

interface BoundaryParts {
  /** Exact original segment, returned unchanged when the core is blank. */
  value: string;
  leading: string;
  core: string;
  trailing: string;
}

/**
 * Sentences are sent to translation APIs without their boundary whitespace,
 * which those APIs commonly trim anyway. Keeping it aside and gluing it back
 * stops token/emoji links from butting against neighboring words.
 */
function splitBoundaryWhitespace(value: string): BoundaryParts {
  const firstNonSpace = /\S/.exec(value);
  if (firstNonSpace === null) {
    return { value, leading: value, core: '', trailing: '' };
  }

  const start = firstNonSpace.index;
  let end = value.length;
  while (end > start && /\s/.test(value[end - 1]!)) end -= 1;

  return {
    value,
    leading: value.slice(0, start),
    core: value.slice(start, end),
    trailing: value.slice(end),
  };
}

function textDisplay(content: string): APITextDisplayComponent {
  return { type: ComponentType.TextDisplay, content };
}

function mediaGalleries(urls: readonly string[]): APIMediaGalleryComponent[] {
  const filtered = urls.filter((url) => url !== '');
  const galleries: APIMediaGalleryComponent[] = [];
  for (let index = 0; index < filtered.length; index += MAX_GALLERY_ITEMS) {
    galleries.push({
      type: ComponentType.MediaGallery,
      items: filtered.slice(index, index + MAX_GALLERY_ITEMS).map((url) => ({
        media: { url },
      })),
    });
  }
  return galleries;
}

function buildTextChunks(body: string, replyPrefix: string, linkList: string): string[] {
  const suffix = linkList === '' ? '' : (body === '' ? '' : '\n') + linkList;

  if (replyPrefix.length + body.length + suffix.length <= MAX_CHUNK_LENGTH) {
    return nonEmptyChunks([replyPrefix + body + suffix]);
  }

  // Pathological decorations cannot share a chunk with the body. Keep output
  // order but fall back to simple hard cuts so every chunk still fits.
  if (replyPrefix.length + suffix.length >= MAX_CHUNK_LENGTH) {
    const chunks = [...hardSplit(replyPrefix, MAX_CHUNK_LENGTH)];
    if (body !== '') chunks.push(...chunkBody(body, MAX_CHUNK_LENGTH, MAX_CHUNK_LENGTH));
    if (suffix !== '') chunks.push(...hardSplit(suffix, MAX_CHUNK_LENGTH));
    return nonEmptyChunks(chunks);
  }

  const firstLimit = MAX_CHUNK_LENGTH - replyPrefix.length - suffix.length;
  const bodyChunks = chunkBody(body, firstLimit, MAX_CHUNK_LENGTH);
  const firstBody = bodyChunks[0] ?? '';
  const firstSuffix = linkList === '' ? '' : (firstBody === '' ? linkList : `\n${linkList}`);
  return nonEmptyChunks([replyPrefix + firstBody + firstSuffix, ...bodyChunks.slice(1)]);
}

async function translateParts(
  input: SyncedPartsInput,
  provider: TranslationProvider,
): Promise<{ body: string; replyPrefix: string }> {
  const { template, tokens } =
    input.content === '' ? { template: '', tokens: [] } : extractTokens(input.content);
  const bodyParts = splitBoundaryWhitespace(template);
  const bodyNeedsTranslation =
    bodyParts.core !== '' && hasTranslatableText(bodyParts.core);

  const snippet = input.reply?.snippet;
  const snippetParts = snippet === undefined ? undefined : splitBoundaryWhitespace(snippet);

  // One request carries at most the snippet core and the single body template,
  // snippet first, so each target costs exactly one provider call. A body made
  // only of placeholders has nothing to translate and must not be sent.
  const requests: string[] = [];
  if (snippetParts !== undefined && snippetParts.core !== '') requests.push(snippetParts.core);
  if (bodyNeedsTranslation) requests.push(bodyParts.core);
  const translated =
    requests.length === 0 ? [] : await provider.translate(requests, input.from, input.to);

  let cursor = 0;
  const nextTranslation = (label: string): string => {
    const value = translated[cursor];
    cursor += 1;
    if (value === undefined) {
      throw new Error(`Missing translation for ${label}`);
    }
    return value;
  };

  const translatedSnippet =
    snippetParts === undefined
      ? undefined
      : snippetParts.core === ''
        ? snippetParts.value
        : snippetParts.leading + nextTranslation('reply snippet') + snippetParts.trailing;
  const translatedTemplate = bodyNeedsTranslation
    ? bodyParts.leading + nextTranslation('body') + bodyParts.trailing
    : bodyParts.value;
  const body = fillTokens(translatedTemplate, tokens, customEmojiText);

  const replyPrefix =
    input.reply !== undefined && translatedSnippet !== undefined
      ? buildReplyPrefix({ ...input.reply, snippet: translatedSnippet })
      : (input.replyPrefix ?? '');

  return { body, replyPrefix };
}

/**
 * Builds the translated body and media for one target channel. Plain text
 * (including inline custom emoji as `:name:`) with no attachments or stickers
 * stays a normal content message; anything else becomes Components V2 text
 * and media galleries. Pure apart from the injected provider call.
 */
export async function buildSyncedParts(
  input: SyncedPartsInput,
  provider: TranslationProvider,
): Promise<SyncedParts> {
  const { body, replyPrefix } = await translateParts(input, provider);

  const mediaAttachments = input.attachments.filter(isMediaAttachment);
  const nonMediaAttachments = input.attachments.filter(
    (attachment) => !isMediaAttachment(attachment),
  );
  const nonMediaUrls = attachmentUrls(nonMediaAttachments).filter((url) => url !== '');
  const mediaUrls = attachmentUrls(mediaAttachments).filter((url) => url !== '');
  const stickerUrlList = stickerUrls(input.stickers);
  const hasMediaContent =
    nonMediaUrls.length > 0 || mediaUrls.length > 0 || stickerUrlList.length > 0;

  if (!hasMediaContent) {
    return { chunks: buildTextChunks(body, replyPrefix, '') };
  }

  const nonMediaLinkList = nonMediaUrls.join('\n');
  const textChunks = buildTextChunks(body, replyPrefix, nonMediaLinkList);
  const galleries = [
    ...mediaGalleries(stickerUrlList),
    ...mediaGalleries(mediaUrls),
  ];

  if (textChunks.length === 0) {
    return { chunks: galleries.length === 0 ? [] : [{ components: galleries }] };
  }

  return {
    chunks: textChunks.map((chunk, index) =>
      index === 0
        ? { components: [textDisplay(chunk), ...galleries] }
        : { components: [textDisplay(chunk)] },
    ),
  };
}

/** Formats the fake reply preamble used on webhook copies. */
export function buildReplyPrefix(input: ReplyPrefixInput): string {
  return (
    `> <@${input.authorId}> [${escapeLinkLabel(input.snippet)}]` +
    `(https://discord.com/channels/${input.guildId}/${input.channelId}/${input.messageId})\n`
  );
}
