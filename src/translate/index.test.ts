import { describe, expect, it } from 'vitest';
import type { Config } from '../config.js';
import { createTranslationProvider, SUPPORTED_TRANSLATOR_PROVIDERS } from './index.js';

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
    expect(typeof provider.translate).toBe('function');
  });

  it('builds a google provider for the google setting', () => {
    const provider = createTranslationProvider({ ...baseConfig, translatorProvider: 'google' });

    expect(provider.name).toBe('google');
    expect(typeof provider.translate).toBe('function');
  });

  it('builds a deepl provider for the deepl setting', () => {
    const provider = createTranslationProvider({ ...baseConfig, translatorProvider: 'deepl' });

    expect(provider.name).toBe('deepl');
    expect(typeof provider.translate).toBe('function');
  });

  it('throws for an unknown provider, naming it and the supported providers', () => {
    expect(() =>
      createTranslationProvider({ ...baseConfig, translatorProvider: 'bogus' }),
    ).toThrow(/bogus.*azure.*google.*deepl/);
  });

  it('lists azure, google and deepl as supported providers', () => {
    expect(SUPPORTED_TRANSLATOR_PROVIDERS).toContain('azure');
    expect(SUPPORTED_TRANSLATOR_PROVIDERS).toContain('google');
    expect(SUPPORTED_TRANSLATOR_PROVIDERS).toContain('deepl');
  });
});
