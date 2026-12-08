import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAzureTranslationProvider } from './azure.js';
import type { TranslationProvider } from './provider.js';

const fetchMock = vi.fn<typeof fetch>();
let provider: TranslationProvider;

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function translations(...texts: string[]): Response {
  return jsonResponse(texts.map((text) => ({ translations: [{ text }] })));
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  provider = createAzureTranslationProvider({ key: 'test-azure-key', region: 'test-azure-region' });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createAzureTranslationProvider', () => {
  it('reports its name as azure', () => {
    expect(provider.name).toBe('azure');
  });

  it('exposes canonical language codes with shared display names', () => {
    expect(provider.languages.get('zh-hans')).toBe('Chinese Simplified');
    expect(provider.languages.get('zh-hant')).toBe('Chinese Traditional');
    expect(provider.languages.get('en')).toBe('English');
    expect(provider.languages.get('pt')).toBe('Portuguese');
    expect(provider.languages.get('nb')).toBe('Norwegian Bokmål');
  });

  it('sends one batched request with the required URL, headers and body', async () => {
    fetchMock.mockResolvedValueOnce(translations('Bonjour', 'Monde'));

    const result = await provider.translate(['Hello', 'World'], 'en', 'fr');

    expect(result).toEqual(['Bonjour', 'Monde']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('api-version=3.0&from=en&to=fr');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toMatchObject({
      'Ocp-Apim-Subscription-Key': 'test-azure-key',
      'Ocp-Apim-Subscription-Region': 'test-azure-region',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(String(init?.body))).toEqual([{ Text: 'Hello' }, { Text: 'World' }]);
  });

  it('maps canonical Chinese codes to Azure API spellings for source and target', async () => {
    fetchMock.mockResolvedValueOnce(translations('你好'));

    await provider.translate(['Hello'], 'zh-hans', 'zh-hant');

    expect(String(fetchMock.mock.calls[0]![0])).toContain('&from=zh-Hans&to=zh-Hant');
  });

  it('maps canonical script codes to documented Azure API casing', async () => {
    fetchMock.mockResolvedValueOnce(translations('Hello'));

    await provider.translate(['Zdravo'], 'sr-cyrl', 'en');

    expect(String(fetchMock.mock.calls[0]![0])).toContain('&from=sr-Cyrl&to=en');
  });

  it('maps the response array by index, not by content', async () => {
    fetchMock.mockResolvedValueOnce(translations('Zwei', 'Eins'));

    await expect(provider.translate(['one', 'two'], 'en', 'de')).resolves.toEqual([
      'Zwei',
      'Eins',
    ]);
  });

  it('does not call Azure when source and target languages match', async () => {
    const input = ['unchanged', 'text'];
    await expect(provider.translate(input, 'en', 'en')).resolves.toEqual(input);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('retries a 429 exactly three times, then throws', async () => {
    fetchMock.mockResolvedValue(
      new Response('', { status: 429, headers: { 'Retry-After': '0' } }),
    );

    await expect(provider.translate(['Hello'], 'en', 'fr')).rejects.toThrow(/429/);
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

    await expect(provider.translate(['Hello'], 'en', 'fr')).rejects.toThrow(/empty translation/);
  });

  it('sends more than 100 segments as sequential batches of 100', async () => {
    const input = Array.from({ length: 150 }, (_, i) => `s${i}`);
    fetchMock
      .mockResolvedValueOnce(translations(...input.slice(0, 100).map((s) => `a${s}`)))
      .mockResolvedValueOnce(translations(...input.slice(100).map((s) => `b${s}`)));

    const result = await provider.translate(input, 'en', 'fr');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result).toHaveLength(150);
    expect(result[0]).toBe('as0');
    expect(result[100]).toBe('bs100');
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toHaveLength(100);
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]?.body))).toHaveLength(50);
  });

  it('returns an empty array without fetching when there is nothing to translate', async () => {
    await expect(provider.translate([], 'en', 'fr')).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
