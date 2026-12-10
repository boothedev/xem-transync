import { describe, expect, it } from 'vitest';
import {
  AZURE_API_CODES,
  AZURE_LANGUAGE_CODES,
  DEEPL_API_CODES,
  DEEPL_LANGUAGE_CODES,
  GOOGLE_API_CODES,
  GOOGLE_LANGUAGE_CODES,
  LANGUAGES,
  normalizeLanguageCode,
} from '@/languages.js';
import { createAzureTranslationProvider } from '@/translate/azure.js';
import { createDeepLTranslationProvider } from '@/translate/deepl.js';
import { createGoogleTranslationProvider } from '@/translate/google.js';

const providers = [
  {
    name: 'azure',
    provider: createAzureTranslationProvider({ key: 'key', region: 'region' }),
    codes: AZURE_LANGUAGE_CODES,
    apiCodes: AZURE_API_CODES,
  },
  {
    name: 'google',
    provider: createGoogleTranslationProvider({ apiKey: 'key' }),
    codes: GOOGLE_LANGUAGE_CODES,
    apiCodes: GOOGLE_API_CODES,
  },
  {
    name: 'deepl',
    provider: createDeepLTranslationProvider({ authKey: 'key' }),
    codes: DEEPL_LANGUAGE_CODES,
    apiCodes: DEEPL_API_CODES,
  },
] as const;

describe('canonical language registry', () => {
  it('uses lowercase codes with non-empty display names', () => {
    for (const [code, name] of LANGUAGES) {
      expect(code).toBe(code.toLowerCase());
      expect(name.trim().length).toBeGreaterThan(0);
    }
  });

  it('contains the shared base codes used across providers', () => {
    for (const code of ['en', 'pt', 'zh-hans', 'zh-hant', 'nb']) {
      expect(LANGUAGES.has(code)).toBe(true);
    }
  });

  it('derives every provider language map from the registry', () => {
    for (const { name, provider, codes } of providers) {
      expect([...provider.languages.keys()], name).toEqual([...codes]);
      for (const [code, displayName] of provider.languages) {
        expect(LANGUAGES.has(code), `${name}:${code}`).toBe(true);
        expect(displayName, `${name}:${code}`).toBe(LANGUAGES.get(code));
      }
    }
  });

  it('has an Azure API spelling for every multi-part Azure code', () => {
    const multiPart = AZURE_LANGUAGE_CODES.filter((code) => code.includes('-'));
    expect(multiPart.length).toBeGreaterThan(0);
    for (const code of multiPart) {
      expect(AZURE_API_CODES[code], code).toBeDefined();
    }
  });

  it('maps canonical codes a provider exposes to non-empty API spellings', () => {
    for (const { name, provider, apiCodes } of providers) {
      for (const [code, apiCode] of Object.entries(apiCodes)) {
        expect(code).toBe(code.toLowerCase());
        expect(provider.languages.has(code), `${name}:${code}`).toBe(true);
        expect(apiCode.trim().length, `${name}:${code}`).toBeGreaterThan(0);
      }
    }
  });
});

describe('normalizeLanguageCode', () => {
  it('rewrites legacy spellings case-insensitively', () => {
    const cases: Record<string, string> = {
      'zh-Hans': 'zh-hans',
      'zh-CN': 'zh-hans',
      'zh-TW': 'zh-hant',
      'en-US': 'en',
      'en-GB': 'en',
      'pt-BR': 'pt',
      'pt-PT': 'pt',
      no: 'nb',
      iw: 'he',
      jw: 'jv',
      tl: 'fil',
      NY: 'nya',
      MN: 'mn-cyrl',
      SR: 'sr-cyrl',
    };
    for (const [input, expected] of Object.entries(cases)) {
      expect(normalizeLanguageCode(input)).toBe(expected);
    }
  });

  it('lowercase-matches canonical codes', () => {
    expect(normalizeLanguageCode('EN')).toBe('en');
    expect(normalizeLanguageCode('ZH-HANS')).toBe('zh-hans');
    expect(normalizeLanguageCode('Sr-Cyrl')).toBe('sr-cyrl');
  });

  it('leaves genuinely unknown codes untouched', () => {
    expect(normalizeLanguageCode('xx-YY')).toBe('xx-YY');
    expect(normalizeLanguageCode('klingon')).toBe('klingon');
  });

  it('is idempotent', () => {
    for (const code of ['zh-CN', 'pt-BR', 'no', 'tl', 'xx-YY']) {
      const once = normalizeLanguageCode(code);
      expect(normalizeLanguageCode(once)).toBe(once);
    }
  });
});
