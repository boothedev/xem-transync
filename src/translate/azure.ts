import { AZURE_API_CODES, AZURE_LANGUAGE_CODES, languagesFor } from '../languages.js';
import { fetchWithRetry } from './http.js';
import type { TranslationProvider } from './provider.js';

const TRANSLATE_URL = 'https://api.cognitive.microsofttranslator.com/translate?api-version=3.0';
const MAX_BATCH_SIZE = 100;
const PROVIDER_LABEL = 'Azure Translator';

interface AzureTranslationProviderOptions {
  key: string;
  region: string;
}

interface AzureTranslationResponse {
  translations?: Array<{ text?: string }>;
}

function parseTranslations(
  payload: unknown,
  inputs: readonly string[],
  status: number,
): string[] {
  if (!Array.isArray(payload) || payload.length !== inputs.length) {
    throw new Error(`Azure Translator returned an unexpected response (HTTP ${status})`);
  }

  return payload.map((item, index) => {
    const text = (item as AzureTranslationResponse | null)?.translations?.[0]?.text;
    if (typeof text !== 'string') {
      throw new Error(`Azure Translator response is missing translation at index ${index}`);
    }
    if (text.trim() === '' && (inputs[index] ?? '').trim() !== '') {
      throw new Error(`Azure Translator returned an empty translation at index ${index}`);
    }
    return text;
  });
}

class AzureTranslationProvider implements TranslationProvider {
  readonly name = 'azure';
  readonly languages = languagesFor(AZURE_LANGUAGE_CODES);

  constructor(private readonly options: AzureTranslationProviderOptions) {}

  /**
   * Translates each segment independently, preserving array order.
   *
   * No request is made when the languages match or there is nothing to
   * translate. Segments are sent in sequential batches of at most 100 (the
   * Azure limit).
   */
  async translate(segments: readonly string[], from: string, to: string): Promise<string[]> {
    if (from === to || segments.length === 0) return [...segments];

    const translated: string[] = [];
    for (let offset = 0; offset < segments.length; offset += MAX_BATCH_SIZE) {
      const batch = segments.slice(offset, offset + MAX_BATCH_SIZE);
      translated.push(...(await this.translateBatch(batch, from, to)));
    }
    return translated;
  }

  private async translateBatch(
    texts: readonly string[],
    from: string,
    to: string,
  ): Promise<string[]> {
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
        body: JSON.stringify(texts.map((Text) => ({ Text }))),
      },
      { label: PROVIDER_LABEL },
    );

    return parseTranslations(await response.json(), texts, response.status);
  }
}

/** Builds the Azure Translator backend for the given subscription credentials. */
export function createAzureTranslationProvider(
  options: AzureTranslationProviderOptions,
): TranslationProvider {
  return new AzureTranslationProvider(options);
}
