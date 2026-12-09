# Translation providers

Translation is pluggable behind a small interface. Xem Transync ships with Azure Translator, Google Cloud Translation, and DeepL.

## The TranslationProvider interface

Defined in `src/translate/provider.ts`:

```ts
interface TranslationProvider {
  readonly name: string;
  readonly languages: ReadonlyMap<string, string>;
  translate(segments: readonly string[], from: string, to: string): Promise<string[]>;
}
```

- `translate` returns one string per input segment, in the same order. Each call sends the whole array in **one** HTTP request; the pipeline supplies at most two entries (reply snippet first, then the body template). When `from === to` or `segments` is empty, it returns the segments unchanged without a network call.
- `languages` maps each canonical language code the provider supports to its display name. It backs `/sync bind` autocomplete and validation, and the `/sync list` output.

### HTTP behavior

All built-in providers go through `fetchWithRetry` in `src/translate/http.ts`:

- Each attempt has a **15-second timeout**.
- 429 and 5xx responses are retried using `Retry-After` when present (2-second fallback backoff); network rejections and per-attempt timeouts are retried too.
- The budget is up to 3 retries (4 attempts total), shared across response and network failures.
- Non-retryable responses fail immediately. Final errors are prefixed with the provider label (for example `Azure Translator request failed ...`).

The pipeline and event handlers receive the provider by dependency injection, so sync logic does not change when a provider is added or selected.

## Canonical language registry

All providers and the `channels.lang` column share one canonical registry in `src/languages.ts`.

- Codes are lowercase, BCP-47-ish identifiers: `en`, `fr`, `de`, `pt`, `zh-hans`, `zh-hant`, `nb`, and so on.
- Chinese is split into `zh-hans` and `zh-hant`; Norwegian Bokmål is `nb`.
- Display names live only in the shared registry; providers must not keep their own name lists.
- Each provider exposes only its supported subset of the registry, and maps canonical codes to its own API spelling internally. Stored codes are therefore provider-independent.

On startup the bot normalizes legacy stored spellings in `channels.lang`:

| Legacy spelling | Canonical code |
| --- | --- |
| `zh-Hans`, `zh-CN` | `zh-hans` |
| `zh-Hant`, `zh-TW` | `zh-hant` |
| `en-US`, `en-GB` | `en` |
| `pt-BR`, `pt-PT` | `pt` |
| `no` | `nb` |
| `iw` | `he` |
| `jw` | `jv` |
| `tl` | `fil` |
| `ny` | `nya` |
| `mn` | `mn-cyrl` |
| `sr` | `sr-cyrl` |

Normalization is idempotent, so existing databases keep working.

## Supported providers

| Provider | `TRANSLATOR_PROVIDER` | Factory | Credentials |
| --- | --- | --- | --- |
| Azure Translator | `azure` (default) | `createAzureTranslationProvider({ key, region })` in `src/translate/azure.ts` | `AZURE_TRANSLATOR_KEY`, `AZURE_TRANSLATOR_REGION` |
| Google Cloud Translation | `google` | `createGoogleTranslationProvider({ apiKey })` in `src/translate/google.ts` | `GOOGLE_TRANSLATE_API_KEY` (v2, API-key auth) |
| DeepL | `deepl` | `createDeepLTranslationProvider({ authKey })` in `src/translate/deepl.ts` | `DEEPL_AUTH_KEY` (`:fx` keys use the Free endpoint, others Pro) |

Azure's F0 free tier includes 2 million characters per month.

## Credentials and startup validation

Only the credentials for the selected provider are required:

- `azure`: `AZURE_TRANSLATOR_KEY` + `AZURE_TRANSLATOR_REGION`
- `google`: `GOOGLE_TRANSLATE_API_KEY`
- `deepl`: `DEEPL_AUTH_KEY`

`createTranslationProvider(config)` in `src/translate/index.ts` builds the selected provider. `SUPPORTED_TRANSLATOR_PROVIDERS` (`['azure', 'google', 'deepl']`) is the allow-list: an unknown name, or a missing/empty required credential, aborts startup.

## Adding a provider

1. Create `src/translate/<provider>.ts` implementing `TranslationProvider`. Derive `languages` from the shared canonical registry and map canonical codes to the provider's API codes.
2. Register it in `createTranslationProvider` and add its name to `SUPPORTED_TRANSLATOR_PROVIDERS` in `src/translator-providers.ts`.
3. Set `TRANSLATOR_PROVIDER=<name>` and that provider's credentials in `.env`.

No changes to the pipeline or event handlers are needed.

## Switching providers

After changing `TRANSLATOR_PROVIDER`, language codes supported by both the old and new provider keep working. A channel bound to a language the new provider does not support must be rebound with `/sync bind`.
