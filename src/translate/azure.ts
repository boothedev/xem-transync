import { config } from '../config.js';

const TRANSLATE_URL = 'https://api.cognitive.microsofttranslator.com/translate?api-version=3.0';
const MAX_BATCH_SIZE = 100;
const MAX_RETRIES = 3;
const FALLBACK_BACKOFF_MS = 2_000;

interface AzureTranslationResponse {
  translations?: Array<{ text?: string }>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelayMs(response: Response): number {
  const header = response.headers.get('retry-after');
  if (header !== null) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
  }
  return FALLBACK_BACKOFF_MS;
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

async function translateBatch(texts: readonly string[], from: string, to: string): Promise<string[]> {
  const url = `${TRANSLATE_URL}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': config.azureTranslatorKey,
        'Ocp-Apim-Subscription-Region': config.azureTranslatorRegion,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(texts.map((Text) => ({ Text }))),
    });

    if (response.ok) {
      return parseTranslations(await response.json(), texts, response.status);
    }

    if (response.status === 429 || response.status >= 500) {
      if (attempt === MAX_RETRIES) {
        throw new Error(`Azure Translator request failed after ${MAX_RETRIES} retries (HTTP ${response.status})`);
      }
      await sleep(retryDelayMs(response));
      continue;
    }

    throw new Error(`Azure Translator request failed (HTTP ${response.status})`);
  }

  // Unreachable: the loop either returns or throws on its final attempt.
  throw new Error('Azure Translator request failed');
}

/**
 * Translates each segment independently, preserving array order.
 *
 * No request is made when the languages match or there is nothing to translate.
 * Segments are sent in sequential batches of at most 100 (the Azure limit).
 */
export async function translateSegments(
  segments: string[],
  from: string,
  to: string,
): Promise<string[]> {
  if (from === to || segments.length === 0) return segments;

  const translated: string[] = [];
  for (let offset = 0; offset < segments.length; offset += MAX_BATCH_SIZE) {
    const batch = segments.slice(offset, offset + MAX_BATCH_SIZE);
    translated.push(...(await translateBatch(batch, from, to)));
  }
  return translated;
}
