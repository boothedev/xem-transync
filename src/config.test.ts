import { describe, expect, it } from 'vitest';
import { parseConfig } from './config.js';

function azureEnv(): NodeJS.ProcessEnv {
  return {
    DISCORD_TOKEN: 'test-discord-token',
    TRANSLATOR_PROVIDER: 'azure',
    AZURE_TRANSLATOR_KEY: 'test-azure-key',
    AZURE_TRANSLATOR_REGION: 'westeurope',
  };
}

describe('parseConfig', () => {
  it('selects azure when TRANSLATOR_PROVIDER is unset or blank', () => {
    for (const value of [undefined, '', '   ']) {
      const env = azureEnv();
      if (value === undefined) delete env.TRANSLATOR_PROVIDER;
      else env.TRANSLATOR_PROVIDER = value;

      const config = parseConfig(env);

      expect(config.translatorProvider).toBe('azure');
      expect(config.azureTranslatorKey).toBe('test-azure-key');
    }
  });

  it('trims and lowercases the provider setting', () => {
    const config = parseConfig({
      ...azureEnv(),
      TRANSLATOR_PROVIDER: '  GOOGLE ',
      GOOGLE_TRANSLATE_API_KEY: 'test-google-key',
    });

    expect(config.translatorProvider).toBe('google');
    expect(config.googleTranslateApiKey).toBe('test-google-key');
    expect(config.azureTranslatorKey).toBe('');
  });

  it('rejects an unsupported provider, naming the supported ones', () => {
    expect(() => parseConfig({ ...azureEnv(), TRANSLATOR_PROVIDER: 'bogus' })).toThrow(
      /bogus.*azure.*google.*deepl/,
    );
  });

  it('requires DISCORD_TOKEN', () => {
    const env = azureEnv();
    delete env.DISCORD_TOKEN;

    expect(() => parseConfig(env)).toThrow(
      'Missing required environment variable: DISCORD_TOKEN',
    );
  });

  it('treats a whitespace-only required value as missing', () => {
    expect(() => parseConfig({ ...azureEnv(), DISCORD_TOKEN: '   ' })).toThrow(
      'Missing required environment variable: DISCORD_TOKEN',
    );
  });

  it('requires both Azure credentials for azure', () => {
    const missingKey = azureEnv();
    delete missingKey.AZURE_TRANSLATOR_KEY;
    expect(() => parseConfig(missingKey)).toThrow(
      'Missing required environment variable: AZURE_TRANSLATOR_KEY',
    );

    const missingRegion = azureEnv();
    delete missingRegion.AZURE_TRANSLATOR_REGION;
    expect(() => parseConfig(missingRegion)).toThrow(
      'Missing required environment variable: AZURE_TRANSLATOR_REGION',
    );
  });

  it('requires only the Google key when google is selected', () => {
    const env: NodeJS.ProcessEnv = {
      DISCORD_TOKEN: 'token',
      TRANSLATOR_PROVIDER: 'google',
    };

    expect(() => parseConfig(env)).toThrow(
      'Missing required environment variable: GOOGLE_TRANSLATE_API_KEY',
    );
    expect(parseConfig({ ...env, GOOGLE_TRANSLATE_API_KEY: 'key' })).toMatchObject({
      translatorProvider: 'google',
      googleTranslateApiKey: 'key',
      azureTranslatorKey: '',
      deeplAuthKey: '',
    });
  });

  it('requires only the DeepL key when deepl is selected', () => {
    const env: NodeJS.ProcessEnv = {
      DISCORD_TOKEN: 'token',
      TRANSLATOR_PROVIDER: 'deepl',
    };

    expect(() => parseConfig(env)).toThrow(
      'Missing required environment variable: DEEPL_AUTH_KEY',
    );
    expect(parseConfig({ ...env, DEEPL_AUTH_KEY: 'key' })).toMatchObject({
      translatorProvider: 'deepl',
      deeplAuthKey: 'key',
      azureTranslatorKey: '',
      azureTranslatorRegion: '',
      googleTranslateApiKey: '',
    });
  });

  it('does not require unrelated provider credentials', () => {
    const azure = parseConfig(azureEnv());
    expect(azure.googleTranslateApiKey).toBe('');
    expect(azure.deeplAuthKey).toBe('');

    const google = parseConfig({
      DISCORD_TOKEN: 'token',
      TRANSLATOR_PROVIDER: 'google',
      GOOGLE_TRANSLATE_API_KEY: 'key',
    });
    expect(google.azureTranslatorKey).toBe('');
    expect(google.deeplAuthKey).toBe('');
  });

  it('falls back to the default database path when DB_PATH is empty or whitespace', () => {
    for (const value of [undefined, '', '   ']) {
      const env = azureEnv();
      if (value === undefined) delete env.DB_PATH;
      else env.DB_PATH = value;

      expect(parseConfig(env).dbPath).toBe('data/xem.sqlite');
    }
  });

  it('keeps a configured database path', () => {
    expect(parseConfig({ ...azureEnv(), DB_PATH: ' data/test.sqlite ' }).dbPath).toBe(
      'data/test.sqlite',
    );
    expect(parseConfig({ ...azureEnv(), DB_PATH: ':memory:' }).dbPath).toBe(':memory:');
  });
});
