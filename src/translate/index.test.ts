import { describe, expect, it } from 'vitest';
import type { Config } from '@/config.js';
import { createTranslationProvider, SUPPORTED_TRANSLATOR_PROVIDERS } from '@/translate/index.js';

const baseConfig: Config = {
  discordToken: 'test-discord-token',
  translatorProvider: 'azure',
  azureTranslatorKey: 'test-azure-key',
  azureTranslatorRegion: 'test-azure-region',
  googleTranslateApiKey: 'test-google-key',
  deeplAuthKey: 'test-deepl-key',
  dbPath: ':memory:',
};

describe('createTranslationProvider', () => {
  it('builds an azure provider for the azure setting', () => {
    const provider = createTranslationProvider(baseConfig);

    expect(provider.name).toBe('azure');
  });

  it('builds a google provider for the google setting', () => {
    const provider = createTranslationProvider({ ...baseConfig, translatorProvider: 'google' });

    expect(provider.name).toBe('google');
  });

  it('builds a deepl provider for the deepl setting', () => {
    const provider = createTranslationProvider({ ...baseConfig, translatorProvider: 'deepl' });

    expect(provider.name).toBe('deepl');
  });

  it('throws for an unknown provider, naming it and the supported providers', () => {
    expect(() =>
      createTranslationProvider({
        ...baseConfig,
        translatorProvider: 'bogus' as unknown as Config['translatorProvider'],
      }),
    ).toThrow(/bogus.*azure.*google.*deepl/);
  });

  it('lists azure, google and deepl as supported providers', () => {
    expect(SUPPORTED_TRANSLATOR_PROVIDERS).toContain('azure');
    expect(SUPPORTED_TRANSLATOR_PROVIDERS).toContain('google');
    expect(SUPPORTED_TRANSLATOR_PROVIDERS).toContain('deepl');
  });
});
