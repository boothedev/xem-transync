import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGoogleTranslationProvider } from './google.js';
import type { TranslationProvider } from './provider.js';

const fetchMock = vi.fn<typeof fetch>();
let provider: TranslationProvider;

const REQUIRED_LANGUAGES = [
  'en',
  'es',
  'fr',
  'de',
  'it',
  'pt',
  'ru',
  'ja',
  'ko',
  'zh-hans',
  'zh-hant',
  'ar',
  'hi',
  'tr',
  'pl',
  'nl',
  'uk',
  'vi',
  'th',
  'id',
] as const;

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function translations(...texts: string[]): Response {
  return jsonResponse({
    data: { translations: texts.map((translatedText) => ({ translatedText })) },
  });
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  provider = createGoogleTranslationProvider({ apiKey: 'test-google-key' });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createGoogleTranslationProvider', () => {
  it('reports its name as google', () => {
    expect(provider.name).toBe('google');
  });

  it('exposes the required canonical lowercase languages', () => {
    for (const code of REQUIRED_LANGUAGES) {
      expect(provider.languages.has(code)).toBe(true);
    }
    for (const code of provider.languages.keys()) {
      expect(code).toBe(code.toLowerCase());
    }
  });

  it('sends one batched request with the required URL, headers and body', async () => {
    fetchMock.mockResolvedValueOnce(translations('Bonjour', 'Monde'));

    const result = await provider.translate(['Hello', 'World'], 'en', 'fr');

    expect(result).toEqual(['Bonjour', 'Monde']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(
      'https://translation.googleapis.com/language/translate/v2?key=test-google-key',
    );
    expect(init?.method).toBe('POST');
    expect(init?.headers).toMatchObject({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual({
      q: ['Hello', 'World'],
      source: 'en',
      target: 'fr',
      format: 'text',
    });
  });

  it('maps canonical codes to Google API codes for source and target', async () => {
    fetchMock
      .mockResolvedValueOnce(translations('你好'))
      .mockResolvedValueOnce(translations('Hello'));

    await provider.translate(['Hello'], 'en', 'zh-hans');
    await provider.translate(['你好'], 'zh-hant', 'en');

    const first = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body));
    const second = JSON.parse(String(fetchMock.mock.calls[1]![1]?.body));
    expect(first).toMatchObject({ source: 'en', target: 'zh-CN' });
    expect(second).toMatchObject({ source: 'zh-TW', target: 'en' });
  });

  it('maps Norwegian and Nyanja to their Google API codes', async () => {
    fetchMock
      .mockResolvedValueOnce(translations('Hei'))
      .mockResolvedValueOnce(translations('Moni'));

    await provider.translate(['Hello'], 'en', 'nb');
    await provider.translate(['Hello'], 'en', 'nya');

    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toMatchObject({
      source: 'en',
      target: 'no',
    });
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]?.body))).toMatchObject({
      source: 'en',
      target: 'ny',
    });
  });

  it('maps the response array by index, not by content', async () => {
    fetchMock.mockResolvedValueOnce(translations('Zwei', 'Eins'));

    await expect(provider.translate(['one', 'two'], 'en', 'de')).resolves.toEqual([
      'Zwei',
      'Eins',
    ]);
  });

  it('decodes HTML entities and numeric entities returned by Google', async () => {
    fetchMock.mockResolvedValueOnce(
      translations(
        'A &amp; B &lt;x&gt; &quot;q&quot; &#39;s&#39; &#x1F600; &#65; &nbsp;end',
      ),
    );

    await expect(provider.translate(['source'], 'en', 'fr')).resolves.toEqual([
      'A & B <x> "q" \'s\' 😀 A \u00a0end',
    ]);
  });

  it('does not call Google when source and target languages match', async () => {
    const input = ['unchanged', 'text'];
    await expect(provider.translate(input, 'en', 'en')).resolves.toEqual(input);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('retries a 429 exactly three times, then throws', async () => {
    fetchMock.mockResolvedValue(
      new Response('', { status: 429, headers: { 'Retry-After': '0' } }),
    );

    await expect(provider.translate(['Hello'], 'en', 'fr')).rejects.toThrow(
      /Google Translate.*429/,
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
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body)).q).toHaveLength(100);
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]?.body)).q).toHaveLength(50);
  });

  it('returns an empty array without fetching when there is nothing to translate', async () => {
    await expect(provider.translate([], 'en', 'fr')).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
