import { existsSync } from 'node:fs';
import {
  SUPPORTED_TRANSLATOR_PROVIDERS,
  isSupportedTranslatorProvider,
  type TranslatorProviderName,
} from './translator-providers.js';

export interface Config {
  readonly discordToken: string;
  readonly translatorProvider: TranslatorProviderName;
  readonly azureTranslatorKey: string;
  readonly azureTranslatorRegion: string;
  readonly googleTranslateApiKey: string;
  readonly deeplAuthKey: string;
  readonly dbPath: string;
}

const DEFAULT_DB_PATH = 'data/xem.sqlite';
const DEFAULT_TRANSLATOR_PROVIDER = 'azure';

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value.trim() === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function selectedProvider(env: NodeJS.ProcessEnv): TranslatorProviderName {
  const configured = env.TRANSLATOR_PROVIDER?.trim().toLowerCase();
  const provider =
    configured === undefined || configured === ''
      ? DEFAULT_TRANSLATOR_PROVIDER
      : configured;

  if (!isSupportedTranslatorProvider(provider)) {
    throw new Error(
      `Unsupported translator provider: "${provider}". ` +
        `Supported providers: ${SUPPORTED_TRANSLATOR_PROVIDERS.join(', ')}`,
    );
  }
  return provider;
}

/**
 * Validates environment variables into a Config, throwing on invalid input.
 * Pure: no `.env` loading, logging, or process termination.
 */
export function parseConfig(env: NodeJS.ProcessEnv): Config {
  const translatorProvider = selectedProvider(env);
  const configuredDbPath = env.DB_PATH?.trim();

  return {
    discordToken: required(env, 'DISCORD_TOKEN'),
    translatorProvider,
    // Credentials only matter for the selected provider.
    azureTranslatorKey:
      translatorProvider === 'azure' ? required(env, 'AZURE_TRANSLATOR_KEY') : '',
    azureTranslatorRegion:
      translatorProvider === 'azure' ? required(env, 'AZURE_TRANSLATOR_REGION') : '',
    googleTranslateApiKey:
      translatorProvider === 'google' ? required(env, 'GOOGLE_TRANSLATE_API_KEY') : '',
    deeplAuthKey:
      translatorProvider === 'deepl' ? required(env, 'DEEPL_AUTH_KEY') : '',
    dbPath:
      configuredDbPath === undefined || configuredDbPath === ''
        ? DEFAULT_DB_PATH
        : configuredDbPath,
  };
}

// Load a local .env when present. Real environment variables win over the file.
if (existsSync('.env')) {
  try {
    process.loadEnvFile('.env');
  } catch {
    // Ignore malformed .env files; the missing-variable check below still runs.
  }
}

function loadConfig(): Config {
  try {
    return parseConfig(process.env);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

export const config: Config = loadConfig();
