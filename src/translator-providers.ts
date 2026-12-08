/**
 * Translation backends that can be selected with `TRANSLATOR_PROVIDER`.
 *
 * Kept outside `src/translate/` so `config.ts` can validate the setting without
 * importing the translation module (which imports `Config`).
 */
export const SUPPORTED_TRANSLATOR_PROVIDERS = ['azure', 'google', 'deepl'] as const;

export type TranslatorProviderName = (typeof SUPPORTED_TRANSLATOR_PROVIDERS)[number];

export function isSupportedTranslatorProvider(
  value: string,
): value is TranslatorProviderName {
  return (SUPPORTED_TRANSLATOR_PROVIDERS as readonly string[]).includes(value);
}
