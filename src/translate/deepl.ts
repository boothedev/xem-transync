import { DEEPL_API_CODES, DEEPL_LANGUAGE_CODES, languagesFor } from '@/languages.js';
import { fetchWithRetry } from '@/translate/http.js';
import type { TranslationProvider } from '@/translate/provider.js';
import { parseTranslations } from '@/translate/response.js';

const FREE_TRANSLATE_URL = 'https://api-free.deepl.com/v2/translate';
const PRO_TRANSLATE_URL = 'https://api.deepl.com/v2/translate';
const PROVIDER_LABEL = 'DeepL';

interface DeepLTranslationResponse {
  translations?: Array<{ text?: string }>;
}

class DeepLTranslationProvider implements TranslationProvider {
  readonly name = 'deepl';
  readonly languages = languagesFor(DEEPL_LANGUAGE_CODES);

  constructor(private readonly options: { authKey: string }) {}

  /**
   * Translates all segments in a single request, preserving array order.
   * Matching canonical languages or an empty input short-circuit without a
   * request. Source language is omitted so DeepL detects it.
   */
  async translate(segments: readonly string[], from: string, to: string): Promise<string[]> {
    if (from === to || segments.length === 0) return [...segments];

    const target = DEEPL_API_CODES[to] ?? to.toUpperCase();
    const body = new URLSearchParams();
    for (const text of segments) body.append('text', text);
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

    const payload: unknown = await response.json();
    const translations = (payload as DeepLTranslationResponse | null)?.translations;
    return parseTranslations(
      Array.isArray(translations)
        ? translations.map((item) => item?.text)
        : undefined,
      segments,
      PROVIDER_LABEL,
      response.status,
    );
  }
}

/** Builds the DeepL backend for the given API authentication key. */
export function createDeepLTranslationProvider(options: {
  authKey: string;
}): TranslationProvider {
  return new DeepLTranslationProvider(options);
}
