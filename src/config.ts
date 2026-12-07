import { existsSync } from 'node:fs';

export interface Config {
  readonly discordToken: string;
  readonly azureTranslatorKey: string;
  readonly azureTranslatorRegion: string;
  readonly dbPath: string;
}

const DEFAULT_DB_PATH = 'data/xem.sqlite';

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

export const config: Config = {
  discordToken: required('DISCORD_TOKEN'),
  azureTranslatorKey: required('AZURE_TRANSLATOR_KEY'),
  azureTranslatorRegion: required('AZURE_TRANSLATOR_REGION'),
  dbPath: process.env.DB_PATH ?? DEFAULT_DB_PATH,
};
