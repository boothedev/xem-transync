# Xem Transync

Discord translation & channel-sync bot. A message posted in any bound channel is translated into each sibling channel's language and reposted there via webhook under the original author's display name and avatar. Xem Transync keeps translated conversations in sync across Discord channels.

## Requirements

- **Node.js ≥ 22**
- A **Discord application** with a bot token and the **Message Content** intent enabled (Bot → Privileged Gateway Intents).
- A **translation provider** — **Microsoft Azure Translator** by default (F0 free tier: 2M characters/month), with its **key** and **region**. **Google Cloud Translation** and **DeepL** are also built in; see [Translation providers](#translation-providers).

## Setup

```bash
git clone https://github.com/boothedev/xem-transync.git
cd xem-transync
npm install      # or: npm ci  (reproducible, once package-lock.json exists)
cp .env.example .env
```

Then edit `.env`:

| Variable | Required | Description |
| --- | --- | --- |
| `DISCORD_TOKEN` | yes | Bot token from the Discord Developer Portal. |
| `TRANSLATOR_PROVIDER` | no | Translation provider: `azure` (default), `google`, or `deepl`. Unknown names abort startup. |
| `AZURE_TRANSLATOR_KEY` | when `TRANSLATOR_PROVIDER=azure` | Azure Translator resource key. |
| `AZURE_TRANSLATOR_REGION` | when `TRANSLATOR_PROVIDER=azure` | Azure resource region, e.g. `westeurope`. |
| `GOOGLE_TRANSLATE_API_KEY` | when `TRANSLATOR_PROVIDER=google` | Google Cloud Translation (v2) API key. |
| `DEEPL_AUTH_KEY` | when `TRANSLATOR_PROVIDER=deepl` | DeepL authentication key. Keys ending in `:fx` use the DeepL Free endpoint; all others use Pro. |
| `DB_PATH` | no | SQLite file path (default `data/xem.sqlite`). |

The bot exits at startup if any required variable is missing or empty, or if `TRANSLATOR_PROVIDER` names an unsupported provider. Only the credentials for the selected provider are required: `AZURE_TRANSLATOR_KEY` + `AZURE_TRANSLATOR_REGION` for `azure`, `GOOGLE_TRANSLATE_API_KEY` for `google`, and `DEEPL_AUTH_KEY` for `deepl`.

## Running

```bash
npm run dev              # tsx watch, reloads on change
npm run build && npm start   # compile to dist/ and run
npm test                 # vitest
npm run typecheck        # tsc --noEmit
```

The SQLite database (and its parent directory) is created automatically on first start.

## Inviting the bot

Use the OAuth2 URL below, replacing `YOUR_CLIENT_ID` with your application's client ID:

```
https://discord.com/oauth2/authorize?client_id=YOUR_CLIENT_ID&scope=bot%20applications.commands&permissions=536955904
```

- **Scopes:** `bot`, `applications.commands`
- **Permissions:** View Channel, Send Messages, Manage Webhooks, Read Message History, Embed Links (integer `536955904`)

The bot needs these permissions in every channel it will sync.

## Commands

All `/sync` subcommands require the **Manage Server** permission and reply ephemerally.

| Command | Description |
| --- | --- |
| `/sync create <group>` | Create a group (1–32 characters). Errors if it already exists. |
| `/sync rename <group> <new-name>` | Rename an existing group (autocompleted). |
| `/sync delete <group>` | Delete a group, its channel bindings, webhooks, and copies (autocompleted). |
| `/sync bind <channel> <group> <language>` | Bind a channel to an existing group with its language. The group is chosen from existing groups (autocompleted); unknown names are rejected. Rebinding an already-bound channel moves it. |
| `/sync unbind <channel>` | Remove a channel's binding, its webhook, and copies involving it. |
| `/sync list` | Show all groups with their channels and languages. |

`<language>` accepts any code from the active translation provider's subset of a shared canonical language registry (autocompleted); each channel in a group should have a distinct language. All providers use the same lowercase canonical codes (`en`, `fr`, `de`, `pt`, `zh-hans`, `zh-hant`, `nb`, …) with identical display names; the bot maps them to each provider's API codes internally. `channels.lang` stores canonical codes only. On startup the bot normalizes legacy stored codes (`zh-Hans`/`zh-CN` → `zh-hans`, `en-US`/`en-GB` → `en`, `pt-BR`/`pt-PT` → `pt`, `no` → `nb`), so existing databases keep working.

```
/sync create team
/sync bind #english team en
/sync bind #french team fr
/sync rename team international
```

## How syncing works

- Every message posted in a bound channel is translated to the language of each other channel in its group and reposted there by a per-channel webhook, using the original author's display name and avatar.
- **Edits** update the copies; **deletes** remove them.
- **Replies** become a blockquote of the referenced message: `> @referenced-author [translated quoted text](jump link to original message)`. The author is shown as a mention, the quoted text is flattened to plain text (mentions become `@user` / `#channel` / `@role` names, custom emoji become `:name:`, spoiler `||` markers are removed, newlines become spaces), and the quote is a masked link to the real original message.
- **Custom emojis** become clickable images: `[[emoji:<name>]](https://cdn.discordapp.com/emojis/<id>.<webp|gif>?size=48)` — the visible label is bracketed and wrapped in the Markdown link; animated emoji use `.gif` (animation is preserved), static emoji use `.webp`. Emoji inside code stays literal.
- **Spoilers** are flattened: the `||...||` markers are dropped and the inner text is translated inline as ordinary text (`I love you||r sister|| so much` → `I love your sister so much`).
- **Stickers** become named links: `[[sticker:<name>]](https://cdn.discordapp.com/stickers/<id>.<png|gif>)`; Discord default stickers are ignored.
- **Attachments** become bare URLs (one per line), e.g. `https://cdn.discordapp.com/attachments/...`; Discord renders them as links. Nothing is re-uploaded.
- **Voice messages** become bare URLs like any other attachment; they are not transcribed.
- Spaces around translated inline emoji and links are preserved.
- **Bot and webhook messages are ignored**, including the bot's own copies (loop prevention).
- **Thread messages are not synced.**

## Limitations

- No thread-message sync.
- No backfill: messages sent while the bot was offline are not synced.
- Synced channels are visible to all members; there is no per-language channel hiding.
- Spoiler tags are lost on linked attachments.
- Lottie stickers may not render as images (the link is still clickable).
- Voice messages are linked, not transcribed.
- After switching `TRANSLATOR_PROVIDER`, language codes supported by both providers keep working; a channel bound to a language the new provider does not support must be rebound.
- Reactions are not synced.
- Azure quota or region errors surface as a ⚠️ notice in the source channel; other targets continue.

## Architecture

TypeScript + discord.js v14. Persistence uses **better-sqlite3** with `groups`, `channels`, `webhooks`, and `copies` tables — `copies` maps each source message to the webhook message IDs it produced, enabling edit/delete/reply propagation. Translation goes through a swappable `TranslationProvider` interface; built-in providers are **Azure Translator**, **Google Cloud Translation**, and **DeepL** (see below). Each synced message's body is converted into a single template in which protected spans — fenced and inline code, custom emoji, user/role/channel mentions, timestamps, and URLs — become `{token:N}` placeholders; the template (plus the reply snippet, when present) is sent to the provider in one request per target. After translation the placeholders are restored: custom emoji as the bracketed image links above, and code, mentions, timestamps, and URLs verbatim. For example, `hey <@12321321>, how are you doing <:pikahi:12312343>?` becomes the template `hey {token:0}, how are you doing {token:1}?`. Copies are reposted as webhook messages, one webhook per channel, created lazily.

### Translation providers

Translation is pluggable behind a small interface in `src/translate/provider.ts`:

```ts
interface TranslationProvider {
  readonly name: string;
  readonly languages: ReadonlyMap<string, string>;
  translate(segments: readonly string[], from: string, to: string): Promise<string[]>;
}
```

`translate` returns one string per input segment in the same order; when `from === to`, or when `segments` is empty, it returns without a network call. `languages` is derived from the shared canonical language registry (lowercase codes such as `en`, `fr`, `de`, `pt`, `zh-hans`, `zh-hant`, `nb`) restricted to the provider's supported subset, maps each canonical code to its display name, and backs `/sync bind` autocomplete and validation. Display names are identical across providers. Each provider maps canonical codes to its own API codes internally (Azure, Google, DeepL), so stored codes are provider-independent.

`createTranslationProvider(config)` in `src/translate/index.ts` builds the provider selected by `TRANSLATOR_PROVIDER`, and `SUPPORTED_TRANSLATOR_PROVIDERS` (`['azure', 'google', 'deepl']`) is the allow-list — unknown names fail fast at startup. Built-in providers:

| Provider | Factory | Credentials |
| --- | --- | --- |
| Azure (`azure`) | `createAzureTranslationProvider({ key, region })` in `src/translate/azure.ts` | `AZURE_TRANSLATOR_KEY`, `AZURE_TRANSLATOR_REGION` |
| Google Cloud Translation (`google`) | `createGoogleTranslationProvider({ apiKey })` | `GOOGLE_TRANSLATE_API_KEY` (v2, API-key auth) |
| DeepL (`deepl`) | `createDeepLTranslationProvider({ authKey })` | `DEEPL_AUTH_KEY` (`:fx` keys use the Free endpoint, others Pro) |

The sync pipeline and event handlers receive the provider via dependency injection, so sync logic never changes when a provider is added.

To add a provider later:

1. Create `src/translate/<provider>.ts` with an implementation of `TranslationProvider`, deriving its `languages` from the shared canonical registry and providing a mapping from canonical codes to that provider's API codes.
2. Register it in `createTranslationProvider` and add its name to `SUPPORTED_TRANSLATOR_PROVIDERS`.
3. Set `TRANSLATOR_PROVIDER=<name>` and that provider's credentials in `.env`.

No changes to the pipeline or event handlers are needed.
