import { existsSync } from 'node:fs';
import {
  SUPPORTED_TRANSLATOR_PROVIDERS,
  isSupportedTranslatorProvider,
} from './translator-providers.js';

export interface Config {
  readonly discordToken: string;
  readonly translatorProvider: string;
  readonly azureTranslatorKey: string;
  readonly azureTranslatorRegion: string;
  readonly googleTranslateApiKey: string;
  readonly deeplAuthKey: string;
  readonly dbPath: string;
}

const DEFAULT_DB_PATH = 'data/xem.sqlite';
const DEFAULT_TRANSLATOR_PROVIDER = 'azure';

// Load a local .env when present. Real environment variables win over the file.
if (existsSync('.env')) {
  try {
    process.loadEnvFile('.env');
  } catch {
    // Ignore malformed .env files; the missing-variable check below still runs.
  }
}

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    console.error(`Missing required environment variable: ${name}`);
    process.exit(1);
  }
  return value;
}

function translatorProvider(): string {
  const configured = process.env.TRANSLATOR_PROVIDER?.trim().toLowerCase();
  const value =
    configured === undefined || configured === '' ? DEFAULT_TRANSLATOR_PROVIDER : configured;

  if (!isSupportedTranslatorProvider(value)) {
    console.error(
      `Unsupported translator provider: "${value}". ` +
        `Supported providers: ${SUPPORTED_TRANSLATOR_PROVIDERS.join(', ')}`,
    );
    process.exit(1);
  }
  return value;
}

const selectedTranslatorProvider = translatorProvider();

export const config: Config = {
  discordToken: required('DISCORD_TOKEN'),
  translatorProvider: selectedTranslatorProvider,
  // Credentials only matter for the selected provider.
  azureTranslatorKey:
    selectedTranslatorProvider === 'azure' ? required('AZURE_TRANSLATOR_KEY') : '',
  azureTranslatorRegion:
    selectedTranslatorProvider === 'azure' ? required('AZURE_TRANSLATOR_REGION') : '',
  googleTranslateApiKey:
    selectedTranslatorProvider === 'google' ? required('GOOGLE_TRANSLATE_API_KEY') : '',
  deeplAuthKey:
    selectedTranslatorProvider === 'deepl' ? required('DEEPL_AUTH_KEY') : '',
  dbPath: process.env.DB_PATH ?? DEFAULT_DB_PATH,
};
