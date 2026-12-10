import type { Config } from '@/config.js';
import { SUPPORTED_TRANSLATOR_PROVIDERS } from '@/translator-providers.js';
import { createAzureTranslationProvider } from '@/translate/azure.js';
import { createDeepLTranslationProvider } from '@/translate/deepl.js';
import { createGoogleTranslationProvider } from '@/translate/google.js';
import type { TranslationProvider } from '@/translate/provider.js';

export { SUPPORTED_TRANSLATOR_PROVIDERS };

/** Selects and builds the configured translation backend. */
export function createTranslationProvider(config: Config): TranslationProvider {
  switch (config.translatorProvider) {
    case 'azure':
      return createAzureTranslationProvider({
        key: config.azureTranslatorKey,
        region: config.azureTranslatorRegion,
      });
    case 'google':
      return createGoogleTranslationProvider({ apiKey: config.googleTranslateApiKey });
    case 'deepl':
      return createDeepLTranslationProvider({ authKey: config.deeplAuthKey });
    default:
      throw new Error(
        `Unsupported translator provider: "${config.translatorProvider}". ` +
          `Supported providers: ${SUPPORTED_TRANSLATOR_PROVIDERS.join(', ')}`,
      );
  }
}
