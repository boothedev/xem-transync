import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeepLTranslationProvider } from './deepl.js';
import type { TranslationProvider } from './provider.js';

const fetchMock = vi.fn<typeof fetch>();
let provider: TranslationProvider;

const REQUIRED_LANGUAGES = [
  'ar',
  'bg',
  'cs',
  'da',
  'de',
  'el',
  'en',
  'es',
  'et',
  'fi',
  'fr',
  'hu',
  'id',
  'it',
  'ja',
  'ko',
  'lt',
  'lv',
  'nb',
  'nl',
  'pl',
  'pt',
  'ro',
  'ru',
  'sk',
  'sl',
  'sv',
  'tr',
  'uk',
  'zh-hans',
  'zh-hant',
] as const;

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function translations(...texts: string[]): Response {
  return jsonResponse({ translations: texts.map((text) => ({ text })) });
}

function bodyParams(init: RequestInit | undefined): URLSearchParams {
  expect(init?.body).toBeInstanceOf(URLSearchParams);
  return init?.body as URLSearchParams;
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  provider = createDeepLTranslationProvider({ authKey: 'test-deepl-key' });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createDeepLTranslationProvider', () => {
  it('reports its name as deepl', () => {
    expect(provider.name).toBe('deepl');
  });

  it('exposes the required canonical lowercase languages', () => {
    for (const code of REQUIRED_LANGUAGES) {
      expect(provider.languages.has(code)).toBe(true);
    }
    for (const code of provider.languages.keys()) {
      expect(code).toBe(code.toLowerCase());
    }
  });

  it('posts form-encoded text to the pro endpoint with auth headers', async () => {
    fetchMock.mockResolvedValueOnce(translations('Bonjour', 'Monde'));

    const result = await provider.translate(['Hello', 'World'], 'en', 'fr');

    expect(result).toEqual(['Bonjour', 'Monde']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://api.deepl.com/v2/translate');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toMatchObject({
      Authorization: 'DeepL-Auth-Key test-deepl-key',
      'Content-Type': 'application/x-www-form-urlencoded',
    });

    const params = bodyParams(init);
    expect(params.getAll('text')).toEqual(['Hello', 'World']);
    expect(params.get('target_lang')).toBe('FR');
    expect(params.has('source_lang')).toBe(false);
  });

  it('uses the free endpoint when the auth key ends with :fx', async () => {
    const freeProvider = createDeepLTranslationProvider({ authKey: 'test-deepl-key:fx' });
    fetchMock.mockResolvedValueOnce(translations('Bonjour'));

    await freeProvider.translate(['Hello'], 'en', 'fr');

    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      'https://api-free.deepl.com/v2/translate',
    );
  });

  it('maps canonical codes to DeepL target_lang spellings', async () => {
    fetchMock.mockImplementation(async () => translations('x'));

    await provider.translate(['Hello'], 'de', 'en');
    await provider.translate(['Hello'], 'de', 'pt');
    await provider.translate(['Hello'], 'de', 'zh-hans');
    await provider.translate(['Hello'], 'de', 'zh-hant');
    await provider.translate(['Hello'], 'de', 'nb');
    await provider.translate(['Hello'], 'de', 'fr');

    const targets = fetchMock.mock.calls.map((call) =>
      bodyParams(call[1]).get('target_lang'),
    );
    expect(targets).toEqual(['EN-US', 'PT-BR', 'ZH-HANS', 'ZH-HANT', 'NB', 'FR']);
  });

  it('maps the response array by index, not by content', async () => {
    fetchMock.mockResolvedValueOnce(translations('Zwei', 'Eins'));

    await expect(provider.translate(['one', 'two'], 'en', 'de')).resolves.toEqual([
      'Zwei',
      'Eins',
    ]);
  });

  it('does not call DeepL when source and target languages match', async () => {
    const input = ['unchanged', 'text'];
    await expect(provider.translate(input, 'en', 'en')).resolves.toEqual(input);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('retries a 429 exactly three times, then throws', async () => {
    fetchMock.mockResolvedValue(
      new Response('', { status: 429, headers: { 'Retry-After': '0' } }),
    );

    await expect(provider.translate(['Hello'], 'en', 'fr')).rejects.toThrow(
      /DeepL.*429/,
    );
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('retries 5xx responses and recovers on a later attempt', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('', { status: 500, headers: { 'Retry-After': '0' } }))
      .mockResolvedValueOnce(translations('Bonjour'));

    await expect(provider.translate(['Hello'], 'en', 'fr')).resolves.toEqual(['Bonjour']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('treats an empty translation of non-empty input as a failure', async () => {
    fetchMock.mockResolvedValueOnce(translations('   '));

    await expect(provider.translate(['Hello'], 'en', 'fr')).rejects.toThrow(
      /empty translation/,
    );
  });

  it('rejects a response with a mismatched translation count', async () => {
    fetchMock.mockResolvedValueOnce(translations('only one'));

    await expect(provider.translate(['one', 'two'], 'en', 'fr')).rejects.toThrow(
      /unexpected response/,
    );
  });

  it('sends more than 50 segments as sequential batches of 50', async () => {
    const input = Array.from({ length: 120 }, (_, i) => `s${i}`);
    fetchMock
      .mockResolvedValueOnce(translations(...input.slice(0, 50).map((s) => `a${s}`)))
      .mockResolvedValueOnce(translations(...input.slice(50, 100).map((s) => `b${s}`)))
      .mockResolvedValueOnce(translations(...input.slice(100).map((s) => `c${s}`)));

    const result = await provider.translate(input, 'en', 'fr');

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result).toHaveLength(120);
    expect(result[0]).toBe('as0');
    expect(result[50]).toBe('bs50');
    expect(result[100]).toBe('cs100');
    expect(bodyParams(fetchMock.mock.calls[0]![1]).getAll('text')).toHaveLength(50);
    expect(bodyParams(fetchMock.mock.calls[1]![1]).getAll('text')).toHaveLength(50);
    expect(bodyParams(fetchMock.mock.calls[2]![1]).getAll('text')).toHaveLength(20);
  });

  it('returns an empty array without fetching when there is nothing to translate', async () => {
    await expect(provider.translate([], 'en', 'fr')).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
