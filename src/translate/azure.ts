import { AZURE_API_CODES, AZURE_LANGUAGE_CODES, languagesFor } from '@/languages.js';
import { fetchWithRetry } from '@/translate/http.js';
import type { TranslationProvider } from '@/translate/provider.js';
import { parseTranslations } from '@/translate/response.js';

const TRANSLATE_URL = 'https://api.cognitive.microsofttranslator.com/translate?api-version=3.0';
const PROVIDER_LABEL = 'Azure Translator';

interface AzureTranslationProviderOptions {
  key: string;
  region: string;
}

interface AzureTranslationResponse {
  translations?: Array<{ text?: string }>;
}

class AzureTranslationProvider implements TranslationProvider {
  readonly name = 'azure';
  readonly languages = languagesFor(AZURE_LANGUAGE_CODES);

  constructor(private readonly options: AzureTranslationProviderOptions) {}

  /**
   * Translates all segments in a single request, preserving array order.
   *
   * No request is made when the languages match or there is nothing to
   * translate.
   */
  async translate(segments: readonly string[], from: string, to: string): Promise<string[]> {
    if (from === to || segments.length === 0) return [...segments];

    const source = AZURE_API_CODES[from] ?? from;
    const target = AZURE_API_CODES[to] ?? to;
    const url = `${TRANSLATE_URL}&from=${encodeURIComponent(source)}&to=${encodeURIComponent(target)}`;
    const response = await fetchWithRetry(
      url,
      {
        method: 'POST',
        headers: {
          'Ocp-Apim-Subscription-Key': this.options.key,
          'Ocp-Apim-Subscription-Region': this.options.region,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(segments.map((Text) => ({ Text }))),
      },
      { label: PROVIDER_LABEL },
    );

    const payload: unknown = await response.json();
    const texts = Array.isArray(payload)
      ? payload.map(
          (item) => (item as AzureTranslationResponse | null)?.translations?.[0]?.text,
        )
      : undefined;
    return parseTranslations(texts, segments, PROVIDER_LABEL, response.status);
  }
}

/** Builds the Azure Translator backend for the given subscription credentials. */
export function createAzureTranslationProvider(
  options: AzureTranslationProviderOptions,
): TranslationProvider {
  return new AzureTranslationProvider(options);
}
