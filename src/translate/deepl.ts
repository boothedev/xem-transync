import { fetchWithRetry } from './http.js';
import type { TranslationProvider } from './provider.js';

const FREE_TRANSLATE_URL = 'https://api-free.deepl.com/v2/translate';
const PRO_TRANSLATE_URL = 'https://api.deepl.com/v2/translate';
const MAX_BATCH_SIZE = 50;
const PROVIDER_LABEL = 'DeepL';

/**
 * Canonical (lowercase) DeepL target languages.
 *
 * Source: https://developers.deepl.com/docs/getting-started/supported-languages
 * Keys are the codes stored by commands; translate() uppercases them for the
 * `target_lang` form field.
 */
const DEEPL_LANGUAGES: ReadonlyMap<string, string> = new Map([
  ['ar', 'Arabic'],
  ['bg', 'Bulgarian'],
  ['cs', 'Czech'],
  ['da', 'Danish'],
  ['de', 'German'],
  ['el', 'Greek'],
  ['en-gb', 'English (British)'],
  ['en-us', 'English (American)'],
  ['es', 'Spanish'],
  ['et', 'Estonian'],
  ['fi', 'Finnish'],
  ['fr', 'French'],
  ['hu', 'Hungarian'],
  ['id', 'Indonesian'],
  ['it', 'Italian'],
  ['ja', 'Japanese'],
  ['ko', 'Korean'],
  ['lt', 'Lithuanian'],
  ['lv', 'Latvian'],
  ['nb', 'Norwegian Bokmål'],
  ['nl', 'Dutch'],
  ['pl', 'Polish'],
  ['pt-br', 'Portuguese (Brazilian)'],
  ['pt-pt', 'Portuguese (European)'],
  ['ro', 'Romanian'],
  ['ru', 'Russian'],
  ['sk', 'Slovak'],
  ['sl', 'Slovenian'],
  ['sv', 'Swedish'],
  ['tr', 'Turkish'],
  ['uk', 'Ukrainian'],
  ['zh-hans', 'Chinese Simplified'],
  ['zh-hant', 'Chinese Traditional'],
]);

interface DeepLTranslationResponse {
  translations?: Array<{ text?: string }>;
}

function parseTranslations(
  payload: unknown,
  inputs: readonly string[],
  status: number,
): string[] {
  const translations = (payload as DeepLTranslationResponse | null)?.translations;
  if (!Array.isArray(translations) || translations.length !== inputs.length) {
    throw new Error(`DeepL returned an unexpected response (HTTP ${status})`);
  }

  return translations.map((item, index) => {
    const text = item?.text;
    if (typeof text !== 'string') {
      throw new Error(`DeepL response is missing translation at index ${index}`);
    }
    if (text.trim() === '' && (inputs[index] ?? '').trim() !== '') {
      throw new Error(`DeepL returned an empty translation at index ${index}`);
    }
    return text;
  });
}

class DeepLTranslationProvider implements TranslationProvider {
  readonly name = 'deepl';
  readonly languages = DEEPL_LANGUAGES;

  constructor(private readonly options: { authKey: string }) {}

  /**
   * Translates segments in sequential batches of at most 50 (the DeepL limit).
   * Matching canonical languages or an empty input short-circuit without a
   * request. Source language is omitted so DeepL detects it.
   */
  async translate(segments: readonly string[], from: string, to: string): Promise<string[]> {
    if (from === to || segments.length === 0) return [...segments];

    const target = to.toUpperCase();
    const translated: string[] = [];
    for (let offset = 0; offset < segments.length; offset += MAX_BATCH_SIZE) {
      const batch = segments.slice(offset, offset + MAX_BATCH_SIZE);
      translated.push(...(await this.translateBatch(batch, target)));
    }
    return translated;
  }

  private async translateBatch(
    texts: readonly string[],
    target: string,
  ): Promise<string[]> {
    const body = new URLSearchParams();
    for (const text of texts) body.append('text', text);
    body.set('target_lang', target);

    const url = this.options.authKey.endsWith(':fx')
      ? FREE_TRANSLATE_URL
      : PRO_TRANSLATE_URL;
    const response = await fetchWithRetry(
      url,
      {
        method: 'POST',
        headers: {
          Authorization: `DeepL-Auth-Key ${this.options.authKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body,
      },
      { label: PROVIDER_LABEL },
    );

    return parseTranslations(await response.json(), texts, response.status);
  }
}

/** Builds the DeepL backend for the given API authentication key. */
export function createDeepLTranslationProvider(options: {
  authKey: string;
}): TranslationProvider {
  return new DeepLTranslationProvider(options);
}
