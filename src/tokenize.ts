export type SegmentType = 'text' | 'token' | 'spoiler';

export interface Segment {
  type: SegmentType;
  /** Raw token markup, plain text, or a spoiler's inner text (bars excluded). */
  value: string;
}

/**
 * Protected spans, matched in this exact order at each position:
 * fenced code -> inline code -> custom emoji -> mentions/roles/channels ->
 * timestamps -> URLs (angle-bracket form first) -> spoilers -> text.
 */
const PROTECTED_PATTERNS: ReadonlyArray<{
  type: 'token' | 'spoiler';
  pattern: RegExp;
}> = [
  { type: 'token', pattern: /^```[^\n]*\n[\s\S]*?```/ },
  { type: 'token', pattern: /^`[^`\n]+`/ },
  { type: 'token', pattern: /^<a?:[\w~]+:\d+>/ },
  { type: 'token', pattern: /^<@!?\d+>|^<@&\d+>|^<#\d+>/ },
  { type: 'token', pattern: /^<t:\d+(?::[a-zA-Z])?>/ },
  { type: 'token', pattern: /^<https?:\/\/[^>\s]*>/ },
  { type: 'token', pattern: /^https?:\/\/\S+/ },
  { type: 'spoiler', pattern: /^\|\|[\s\S]*?\|\|/ },
];

/** Splits message content into translatable text, protected tokens and spoilers. */
export function tokenize(content: string): Segment[] {
  const segments: Segment[] = [];
  let pendingText = '';
  let index = 0;

  const flushText = () => {
    if (pendingText !== '') {
      segments.push({ type: 'text', value: pendingText });
      pendingText = '';
    }
  };

  while (index < content.length) {
    const rest = content.slice(index);
    let matchedLength = 0;

    for (const { type, pattern } of PROTECTED_PATTERNS) {
      const match = pattern.exec(rest);
      if (match === null) continue;

      flushText();
      segments.push({
        type,
        value: type === 'spoiler' ? match[0].slice(2, -2) : match[0],
      });
      matchedLength = match[0].length;
      break;
    }

    if (matchedLength > 0) {
      index += matchedLength;
    } else {
      pendingText += content[index];
      index += 1;
    }
  }

  flushText();
  return segments;
}

/**
 * Rebuilds content from segments and their translations, mapping each protected
 * token through `renderToken` (used to turn custom emoji into links without
 * touching code spans). `translated` holds one entry per translatable segment
 * (`text` and `spoiler`) in order; spoiler values are wrapped in `||`.
 */
export function reassembleWithRenderer(
  segments: readonly Segment[],
  translated: readonly string[],
  renderToken: (tokenValue: string) => string,
): string {
  let translationIndex = 0;
  let result = '';

  for (const segment of segments) {
    if (segment.type === 'token') {
      result += renderToken(segment.value);
      continue;
    }

    const value = translated[translationIndex];
    if (value === undefined) {
      throw new Error(`Missing translation for segment ${translationIndex}`);
    }
    translationIndex += 1;

    result += segment.type === 'spoiler' ? `||${value}||` : value;
  }

  return result;
}

/**
 * Rebuilds content from segments and their translations.
 *
 * `translated` holds one entry per translatable segment (`text` and `spoiler`)
 * in order. Tokens are spliced back verbatim; spoiler values are wrapped in
 * their original `||` bars. An echoing translator therefore reproduces the
 * input byte for byte.
 */
export function reassemble(segments: readonly Segment[], translated: readonly string[]): string {
  return reassembleWithRenderer(segments, translated, (value) => value);
}
