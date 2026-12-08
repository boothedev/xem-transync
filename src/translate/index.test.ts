import { describe, expect, it } from 'vitest';
import type { Config } from '../config.js';
import { createTranslationProvider, SUPPORTED_TRANSLATOR_PROVIDERS } from './index.js';

const baseConfig: Config = {
  discordToken: 'test-discord-token',
  translatorProvider: 'azure',
  azureTranslatorKey: 'test-azure-key',
  azureTranslatorRegion: 'test-azure-region',
  dbPath: ':memory:',
};

describe('createTranslationProvider', () => {
  it('builds an azure provider for the azure setting', () => {
    const provider = createTranslationProvider(baseConfig);

    expect(provider.name).toBe('azure');
    expect(typeof provider.translate).toBe('function');
  });

  it('throws for an unknown provider, naming it and the supported providers', () => {
    expect(() =>
      createTranslationProvider({ ...baseConfig, translatorProvider: 'deepl' }),
    ).toThrow(/deepl.*azure/);
  });

  it('lists azure as a supported provider', () => {
    expect(SUPPORTED_TRANSLATOR_PROVIDERS).toContain('azure');
  });
});
