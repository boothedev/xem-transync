/**
 * Canonical language registry shared by every translation provider and by the
 * `channels.lang` column.
 *
 * Codes are lowercase BCP-47-ish identifiers: `en`/`pt` are the base languages,
 * Chinese is split into `zh-hans`/`zh-hant`, and Norwegian Bokmål is `nb`. Each
 * provider maps these codes to its own API spelling inside `translate()` and
 * exposes only the canonical codes it supports.
 *
 * Display names are the single source of truth for slash-command autocomplete
 * and the `/sync list` output; providers must not keep their own name lists.
 */
export const LANGUAGES: ReadonlyMap<string, string> = new Map([
  ['af', 'Afrikaans'],
  ['sq', 'Albanian'],
  ['am', 'Amharic'],
  ['ar', 'Arabic'],
  ['hy', 'Armenian'],
  ['as', 'Assamese'],
  ['az', 'Azerbaijani (Latin)'],
  ['bn', 'Bangla'],
  ['ba', 'Bashkir'],
  ['eu', 'Basque'],
  ['be', 'Belarusian'],
  ['bho', 'Bhojpuri'],
  ['brx', 'Bodo'],
  ['bs', 'Bosnian (Latin)'],
  ['bg', 'Bulgarian'],
  ['yue', 'Cantonese (Traditional)'],
  ['ca', 'Catalan'],
  ['ceb', 'Cebuano'],
  ['hne', 'Chhattisgarhi'],
  ['lzh', 'Chinese (Literary)'],
  ['zh-hans', 'Chinese Simplified'],
  ['zh-hant', 'Chinese Traditional'],
  ['sn', 'Shona'],
  ['co', 'Corsican'],
  ['hr', 'Croatian'],
  ['cs', 'Czech'],
  ['da', 'Danish'],
  ['prs', 'Dari'],
  ['dv', 'Divehi'],
  ['doi', 'Dogri'],
  ['nl', 'Dutch'],
  ['en', 'English'],
  ['eo', 'Esperanto'],
  ['et', 'Estonian'],
  ['fo', 'Faroese'],
  ['fj', 'Fijian'],
  ['fil', 'Filipino'],
  ['fi', 'Finnish'],
  ['fr', 'French'],
  ['fr-ca', 'French (Canada)'],
  ['fy', 'Frisian'],
  ['gl', 'Galician'],
  ['ka', 'Georgian'],
  ['de', 'German'],
  ['el', 'Greek'],
  ['gu', 'Gujarati'],
  ['ht', 'Haitian Creole'],
  ['ha', 'Hausa'],
  ['haw', 'Hawaiian'],
  ['he', 'Hebrew'],
  ['hi', 'Hindi'],
  ['hmn', 'Hmong'],
  ['mww', 'Hmong Daw (Latin)'],
  ['hu', 'Hungarian'],
  ['is', 'Icelandic'],
  ['ig', 'Igbo'],
  ['id', 'Indonesian'],
  ['ikt', 'Inuinnaqtun'],
  ['iu', 'Inuktitut'],
  ['iu-latn', 'Inuktitut (Latin)'],
  ['ga', 'Irish'],
  ['it', 'Italian'],
  ['ja', 'Japanese'],
  ['jv', 'Javanese'],
  ['kn', 'Kannada'],
  ['ks', 'Kashmiri'],
  ['kk', 'Kazakh'],
  ['km', 'Khmer'],
  ['rw', 'Kinyarwanda'],
  ['tlh-latn', 'Klingon'],
  ['tlh-piqd', 'Klingon (plqaD)'],
  ['gom', 'Konkani'],
  ['ko', 'Korean'],
  ['ku', 'Kurdish (Central)'],
  ['kmr', 'Kurdish (Northern)'],
  ['ky', 'Kyrgyz (Cyrillic)'],
  ['lo', 'Lao'],
  ['la', 'Latin'],
  ['lv', 'Latvian'],
  ['lt', 'Lithuanian'],
  ['ln', 'Lingala'],
  ['dsb', 'Lower Sorbian'],
  ['lug', 'Luganda'],
  ['lb', 'Luxembourgish'],
  ['mk', 'Macedonian'],
  ['mai', 'Maithili'],
  ['mg', 'Malagasy'],
  ['ms', 'Malay (Latin)'],
  ['ml', 'Malayalam'],
  ['mt', 'Maltese'],
  ['mni', 'Manipuri'],
  ['mi', 'Maori'],
  ['mr', 'Marathi'],
  ['mn-cyrl', 'Mongolian (Cyrillic)'],
  ['mn-mong', 'Mongolian (Traditional)'],
  ['my', 'Myanmar'],
  ['ne', 'Nepali'],
  ['nb', 'Norwegian Bokmål'],
  ['nya', 'Nyanja'],
  ['or', 'Odia'],
  ['ps', 'Pashto'],
  ['fa', 'Persian'],
  ['pl', 'Polish'],
  ['pt', 'Portuguese'],
  ['pa', 'Punjabi'],
  ['otq', 'Queretaro Otomi'],
  ['ro', 'Romanian'],
  ['run', 'Rundi'],
  ['ru', 'Russian'],
  ['sm', 'Samoan (Latin)'],
  ['gd', 'Scots Gaelic'],
  ['sr-cyrl', 'Serbian (Cyrillic)'],
  ['sr-latn', 'Serbian (Latin)'],
  ['st', 'Sesotho'],
  ['nso', 'Sesotho sa Leboa'],
  ['tn', 'Setswana'],
  ['sd', 'Sindhi'],
  ['si', 'Sinhala'],
  ['sk', 'Slovak'],
  ['sl', 'Slovenian'],
  ['so', 'Somali (Arabic)'],
  ['es', 'Spanish'],
  ['su', 'Sundanese'],
  ['sw', 'Swahili (Latin)'],
  ['sv', 'Swedish'],
  ['ty', 'Tahitian'],
  ['tg', 'Tajik'],
  ['ta', 'Tamil'],
  ['tt', 'Tatar (Latin)'],
  ['te', 'Telugu'],
  ['th', 'Thai'],
  ['bo', 'Tibetan'],
  ['ti', 'Tigrinya'],
  ['to', 'Tongan'],
  ['tr', 'Turkish'],
  ['tk', 'Turkmen (Latin)'],
  ['uk', 'Ukrainian'],
  ['hsb', 'Upper Sorbian'],
  ['ur', 'Urdu'],
  ['ug', 'Uyghur (Arabic)'],
  ['uz', 'Uzbek (Latin)'],
  ['vi', 'Vietnamese'],
  ['cy', 'Welsh'],
  ['xh', 'Xhosa'],
  ['yi', 'Yiddish'],
  ['yo', 'Yoruba'],
  ['yua', 'Yucatec Maya'],
  ['zu', 'Zulu'],
]);

/** Builds a canonical code -> display name map for a provider's supported codes. */
export function languagesFor(codes: readonly string[]): ReadonlyMap<string, string> {
  const languages = new Map<string, string>();
  for (const code of codes) {
    const name = LANGUAGES.get(code);
    if (name === undefined) {
      throw new Error(`Unknown canonical language code: ${code}`);
    }
    languages.set(code, name);
  }
  return languages;
}

/**
 * Legacy spellings that predate the canonical registry. Keys are lowercase;
 * values must be canonical codes. Anything else is lowercased only when that
 * lowercase form is itself a canonical code, so genuinely unknown values are
 * preserved.
 */
const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  'zh-cn': 'zh-hans',
  'zh-tw': 'zh-hant',
  'en-us': 'en',
  'en-gb': 'en',
  'pt-br': 'pt',
  'pt-pt': 'pt',
  no: 'nb',
  iw: 'he',
  jw: 'jv',
  tl: 'fil',
  ny: 'nya',
  mn: 'mn-cyrl',
  sr: 'sr-cyrl',
};

/** Rewrites a legacy language spelling to its canonical form, idempotently. */
export function normalizeLanguageCode(value: string): string {
  const lower = value.toLowerCase();
  if (LANGUAGES.has(lower)) return lower;

  const alias = LANGUAGE_ALIASES[lower];
  return alias !== undefined && LANGUAGES.has(alias) ? alias : value;
}

/**
 * Azure Translator codes.
 *
 * Source: https://learn.microsoft.com/en-us/azure/ai-services/translator/language-support
 */
export const AZURE_LANGUAGE_CODES: readonly string[] = [
  'af', 'sq', 'am', 'ar', 'hy', 'as', 'az', 'bn', 'ba', 'eu', 'bho', 'brx', 'bs',
  'bg', 'yue', 'ca', 'hne', 'lzh', 'zh-hans', 'zh-hant', 'sn', 'hr', 'cs', 'da',
  'prs', 'dv', 'doi', 'nl', 'en', 'et', 'fo', 'fj', 'fil', 'fi', 'fr', 'fr-ca',
  'gl', 'ka', 'de', 'el', 'gu', 'ht', 'ha', 'he', 'hi', 'mww', 'hu', 'is', 'ig',
  'id', 'ikt', 'iu', 'iu-latn', 'ga', 'it', 'ja', 'kn', 'ks', 'kk', 'km', 'rw',
  'tlh-latn', 'tlh-piqd', 'gom', 'ko', 'ku', 'kmr', 'ky', 'lo', 'lv', 'lt', 'ln',
  'dsb', 'lug', 'mk', 'mai', 'mg', 'ms', 'ml', 'mt', 'mni', 'mi', 'mr', 'mn-cyrl',
  'mn-mong', 'my', 'ne', 'nb', 'nya', 'or', 'ps', 'fa', 'pl', 'pt', 'pa', 'otq',
  'ro', 'run', 'ru', 'sm', 'sr-cyrl', 'sr-latn', 'st', 'nso', 'tn', 'sd', 'si',
  'sk', 'sl', 'so', 'es', 'sw', 'sv', 'ty', 'ta', 'tt', 'te', 'th', 'bo', 'ti',
  'to', 'tr', 'tk', 'uk', 'hsb', 'ur', 'ug', 'uz', 'vi', 'cy', 'xh', 'yo', 'yua',
  'zu',
];

/**
 * Canonical code -> Azure API spelling. Azure accepts base codes unchanged;
 * multi-part codes use the mixed casing from its language-support table.
 */
export const AZURE_API_CODES: Readonly<Record<string, string>> = {
  'zh-hans': 'zh-Hans',
  'zh-hant': 'zh-Hant',
  'fr-ca': 'fr-ca',
  'iu-latn': 'iu-Latn',
  'tlh-latn': 'tlh-Latn',
  'tlh-piqd': 'tlh-Piqd',
  'mn-cyrl': 'mn-Cyrl',
  'mn-mong': 'mn-Mong',
  'sr-cyrl': 'sr-Cyrl',
  'sr-latn': 'sr-Latn',
};

/**
 * Google Cloud Translation codes.
 *
 * Source: https://cloud.google.com/translate/docs/languages
 */
export const GOOGLE_LANGUAGE_CODES: readonly string[] = [
  'af', 'sq', 'am', 'ar', 'hy', 'az', 'eu', 'be', 'bn', 'bs', 'bg', 'ca', 'ceb',
  'nya', 'zh-hans', 'zh-hant', 'co', 'hr', 'cs', 'da', 'nl', 'en', 'eo', 'et',
  'fil', 'fi', 'fr', 'fy', 'gl', 'ka', 'de', 'el', 'gu', 'ht', 'ha', 'haw', 'he',
  'hi', 'hmn', 'hu', 'is', 'ig', 'id', 'ga', 'it', 'ja', 'jv', 'kn', 'kk', 'km',
  'ko', 'ku', 'ky', 'lo', 'la', 'lv', 'lt', 'lb', 'mk', 'mg', 'ms', 'ml', 'mt',
  'mi', 'mr', 'mn-cyrl', 'my', 'ne', 'nb', 'or', 'ps', 'fa', 'pl', 'pt', 'pa',
  'ro', 'ru', 'sm', 'gd', 'sr-cyrl', 'st', 'sn', 'sd', 'si', 'sk', 'sl', 'so',
  'es', 'su', 'sw', 'sv', 'tg', 'ta', 'tt', 'te', 'th', 'tr', 'tk', 'uk', 'ur',
  'ug', 'uz', 'vi', 'cy', 'xh', 'yi', 'yo', 'zu',
];

/**
 * Canonical code -> Google API spelling. Google accepts the modern codes for
 * Hebrew (`he`), Javanese (`jv`) and Filipino (`fil`), but not the canonical
 * script-qualified or legacy codes below.
 */
export const GOOGLE_API_CODES: Readonly<Record<string, string>> = {
  'zh-hans': 'zh-CN',
  'zh-hant': 'zh-TW',
  nb: 'no',
  nya: 'ny',
  'mn-cyrl': 'mn',
  'sr-cyrl': 'sr',
};

/**
 * DeepL target languages (source language is always auto-detected).
 *
 * Source: https://developers.deepl.com/docs/getting-started/supported-languages
 */
export const DEEPL_LANGUAGE_CODES: readonly string[] = [
  'ar', 'bg', 'cs', 'da', 'de', 'el', 'en', 'es', 'et', 'fi', 'fr', 'hu', 'id',
  'it', 'ja', 'ko', 'lt', 'lv', 'nb', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl',
  'sv', 'tr', 'uk', 'zh-hans', 'zh-hant',
];

/** Canonical code -> DeepL `target_lang` spelling; others are uppercased. */
export const DEEPL_API_CODES: Readonly<Record<string, string>> = {
  en: 'EN-US',
  pt: 'PT-BR',
  'zh-hans': 'ZH-HANS',
  'zh-hant': 'ZH-HANT',
  nb: 'NB',
};
