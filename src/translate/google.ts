import { GOOGLE_API_CODES, GOOGLE_LANGUAGE_CODES, languagesFor } from '../languages.js';
import { fetchWithRetry } from './http.js';
import type { TranslationProvider } from './provider.js';

const TRANSLATE_URL = 'https://translation.googleapis.com/language/translate/v2';
const MAX_BATCH_SIZE = 100;
const PROVIDER_LABEL = 'Google Translate';

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
};

function decodeNumericEntity(entity: string): string | undefined {
  const isHex = entity.startsWith('#x') || entity.startsWith('#X');
  const digits = entity.slice(isHex ? 2 : 1);
  const code = Number.parseInt(digits, isHex ? 16 : 10);
  if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return undefined;
  return String.fromCodePoint(code);
}

/** Decodes the HTML entities Google returns in translated text. */
export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith('#')) return decodeNumericEntity(entity) ?? match;
    return NAMED_ENTITIES[entity] ?? match;
  });
}

interface GoogleTranslationResponse {
  data?: { translations?: Array<{ translatedText?: string }> };
}

function parseTranslations(
  payload: unknown,
  inputs: readonly string[],
  status: number,
): string[] {
  const translations = (payload as GoogleTranslationResponse | null)?.data?.translations;
  if (!Array.isArray(translations) || translations.length !== inputs.length) {
    throw new Error(`Google Translate returned an unexpected response (HTTP ${status})`);
  }

  return translations.map((item, index) => {
    const raw = item?.translatedText;
    if (typeof raw !== 'string') {
      throw new Error(`Google Translate response is missing translation at index ${index}`);
    }

    const text = decodeHtmlEntities(raw);
    if (text.trim() === '' && (inputs[index] ?? '').trim() !== '') {
      throw new Error(`Google Translate returned an empty translation at index ${index}`);
    }
    return text;
  });
}

class GoogleTranslationProvider implements TranslationProvider {
  readonly name = 'google';
  readonly languages = languagesFor(GOOGLE_LANGUAGE_CODES);

  constructor(private readonly options: { apiKey: string }) {}

  /**
   * Translates segments in sequential batches of at most 100 (the Google limit).
   * Matching languages or an empty input short-circuit without a request.
   */
  async translate(segments: readonly string[], from: string, to: string): Promise<string[]> {
    if (from === to || segments.length === 0) return [...segments];

    const source = GOOGLE_API_CODES[from] ?? from;
    const target = GOOGLE_API_CODES[to] ?? to;
    const translated: string[] = [];
    for (let offset = 0; offset < segments.length; offset += MAX_BATCH_SIZE) {
      const batch = segments.slice(offset, offset + MAX_BATCH_SIZE);
      translated.push(...(await this.translateBatch(batch, source, target)));
    }
    return translated;
  }

  private async translateBatch(
    texts: readonly string[],
    source: string,
    target: string,
  ): Promise<string[]> {
    const url = `${TRANSLATE_URL}?key=${encodeURIComponent(this.options.apiKey)}`;
    const response = await fetchWithRetry(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: texts, source, target, format: 'text' }),
      },
      { label: PROVIDER_LABEL },
    );

    return parseTranslations(await response.json(), texts, response.status);
  }
}

/** Builds the Google Cloud Translation backend for the given API key. */
export function createGoogleTranslationProvider(options: {
  apiKey: string;
}): TranslationProvider {
  return new GoogleTranslationProvider(options);
}
