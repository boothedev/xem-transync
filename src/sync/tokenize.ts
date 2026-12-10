export interface TokenizedContent {
  /** Translatable text with each protected span replaced by `{token:N}`. */
  template: string;
  /** Raw protected spans, indexed left to right by their placeholder number. */
  tokens: string[];
}

/**
 * Protected spans, matched in this exact order at each position:
 * backtick fence -> tilde fence -> multi-backtick inline code -> single-backtick
 * inline code -> custom emoji -> mentions/roles/channels -> timestamps -> URLs
 * (angle-bracket form first). Spoilers are handled separately: their `||` bars
 * are stripped and their inner text is scanned recursively so nested protected
 * spans still become tokens.
 */
const PROTECTED_PATTERNS: readonly RegExp[] = [
  /^```[^\n]*\n[\s\S]*?```/,
  /^~~~[^\n]*\n[\s\S]*?~~~/,
  /^(`{2,})(?!`)[\s\S]*?(?<!`)\1(?!`)/,
  /^`[^`\n]+`/,
  /^<a?:[\w~]+:\d+>/,
  /^<@!?\d+>|^<@&\d+>|^<#\d+>/,
  /^<t:\d+(?::[a-zA-Z])?>/,
  /^<https?:\/\/[^>\s]*>/,
  /^https?:\/\/\S+/,
];

const SPOILER_PATTERN = /^\|\|[\s\S]*?\|\|/;

/**
 * Literal placeholder-shaped text must survive translation too: if it were
 * copied into the template, `fillTokens` would mistake it for a generated
 * placeholder. Match it as a protected token and store it verbatim.
 */
const LITERAL_PLACEHOLDER = /^\{\s*token\s*:\s*\d+\s*\}/i;

/**
 * Builds one translation template from message content. Each protected span
 * becomes `{token:N}` and its raw text is stored at index N; text outside
 * protected spans is copied verbatim. Spoiler bars are removed and the spoiler
 * body is tokenized inline, so its text stays translatable.
 */
export function extractTokens(content: string): TokenizedContent {
  const tokens: string[] = [];
  let template = '';

  const scan = (value: string): void => {
    let index = 0;
    let text = '';

    const flushText = () => {
      template += text;
      text = '';
    };

    while (index < value.length) {
      const rest = value.slice(index);

      let protectedText: string | undefined;
      for (const pattern of PROTECTED_PATTERNS) {
        const match = pattern.exec(rest);
        if (match !== null) {
          protectedText = match[0];
          break;
        }
      }
      if (protectedText !== undefined) {
        flushText();
        template += `{token:${tokens.length}}`;
        tokens.push(protectedText);
        index += protectedText.length;
        continue;
      }

      const spoiler = SPOILER_PATTERN.exec(rest);
      if (spoiler !== null) {
        flushText();
        scan(spoiler[0].slice(2, -2));
        index += spoiler[0].length;
        continue;
      }

      const literalPlaceholder = LITERAL_PLACEHOLDER.exec(rest);
      if (literalPlaceholder !== null) {
        flushText();
        template += `{token:${tokens.length}}`;
        tokens.push(literalPlaceholder[0]);
        index += literalPlaceholder[0].length;
        continue;
      }

      text += value[index];
      index += 1;
    }

    flushText();
  };

  scan(content);
  return { template, tokens };
}

/**
 * Translators may move or space out placeholders (`{token:0}`, `{ Token : 0 }`),
 * but the `token` keyword and the index must survive.
 */
const PLACEHOLDER = /\{\s*token\s*:\s*(\d+)\s*\}/gi;

/** True when a template contains real prose rather than only protected tokens. */
export function hasTranslatableText(template: string): boolean {
  return template.replace(PLACEHOLDER, '').trim() !== '';
}

/** Renders every translated token placeholder, refusing to drop content. */
export function fillTokens(
  translatedTemplate: string,
  tokens: readonly string[],
  renderToken: (token: string) => string,
): string {
  const used = new Set<number>();

  const filled = translatedTemplate.replace(PLACEHOLDER, (_match, rawIndex: string) => {
    const index = Number(rawIndex);
    const token = tokens[index];
    if (!Number.isSafeInteger(index) || token === undefined) {
      throw new Error(
        `Translated template references missing token placeholder {token:${rawIndex}} ` +
          `(only ${tokens.length} token(s) were extracted)`,
      );
    }
    used.add(index);
    return renderToken(token);
  });

  for (let index = 0; index < tokens.length; index += 1) {
    if (!used.has(index)) {
      throw new Error(`Translation dropped token placeholder {token:${index}}`);
    }
  }

  return filled;
}
