# Xem Transync

Discord translation & channel-sync bot. A message posted in any bound channel is translated into each sibling channel's language and reposted there via webhook under the original author's display name and avatar. Xem Transync keeps translated conversations in sync across Discord channels.

## Requirements

- **Node.js ≥ 22**
- A **Discord application** with a bot token and the **Message Content** intent enabled (Bot → Privileged Gateway Intents).
- A **translation provider** — **Microsoft Azure Translator** by default (F0 free tier: 2M characters/month), with its **key** and **region**. Other providers can be plugged in; see [Translation providers](#translation-providers).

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
| `TRANSLATOR_PROVIDER` | no | Translation provider to use (default `azure`). Unknown names abort startup. |
| `AZURE_TRANSLATOR_KEY` | when `TRANSLATOR_PROVIDER=azure` | Azure Translator resource key. |
| `AZURE_TRANSLATOR_REGION` | when `TRANSLATOR_PROVIDER=azure` | Azure resource region, e.g. `westeurope`. |
| `DB_PATH` | no | SQLite file path (default `data/xem.sqlite`). |

The bot exits at startup if any required variable is missing or empty, or if `TRANSLATOR_PROVIDER` names an unsupported provider. The Azure key and region are only required when the provider is `azure`.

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

`<language>` accepts any code from the Azure Translator language list (autocompleted); each channel in a group should have a distinct language.

```
/sync create team
/sync bind #english team en
/sync bind #french team fr
/sync rename team international
```

## How syncing works

- Every message posted in a bound channel is translated to the language of each other channel in its group and reposted there by a per-channel webhook, using the original author's display name and avatar.
- **Edits** update the copies; **deletes** remove them.
- **Replies** become a blockquote of the referenced message: `> @referenced-author [translated quoted text](jump link to original message)`. The author is shown as a mention, the quoted text is flattened to plain text (mentions become `@user` / `#channel` / `@role` names, custom emoji become `:name:`, newlines become spaces), and the quote is a masked link to the real original message.
- **Custom emojis** become clickable images: `<:name:id>` → `[:name:](https://cdn.discordapp.com/emojis/<id>.webp?size=48)`; emoji inside code stays literal.
- **Stickers** become named links: `[sticker name](https://cdn.discordapp.com/stickers/<id>.<png|gif>)`; Discord default stickers are ignored.
- **Attachments** become named links: `[filename.ext](cdn url)`. Nothing is re-uploaded.
- **Bot and webhook messages are ignored**, including the bot's own copies (loop prevention).
- **Thread messages are not synced.**

## Limitations

- No thread-message sync.
- No backfill: messages sent while the bot was offline are not synced.
- Synced channels are visible to all members; there is no per-language channel hiding.
- Spoiler tags are lost on linked attachments.
- Lottie stickers may not render as images (the link is still clickable).
- Reactions are not synced.
- Azure quota or region errors surface as a ⚠️ notice in the source channel; other targets continue.

## Architecture

TypeScript + discord.js v14. Persistence uses **better-sqlite3** with `groups`, `channels`, `webhooks`, and `copies` tables — `copies` maps each source message to the webhook message IDs it produced, enabling edit/delete/reply propagation. Translation goes through a swappable `TranslationProvider` interface; the built-in provider is the **Azure Translator** REST API. Messages are tokenized so code blocks, mentions, emojis, timestamps, and URLs pass through untranslated. Copies are reposted as webhook messages, one webhook per channel, created lazily.

### Translation providers

Translation is pluggable behind a small interface in `src/translate/provider.ts`:

```ts
interface TranslationProvider {
  readonly name: string;
  translate(segments: readonly string[], from: string, to: string): Promise<string[]>;
}
```

`translate` returns one string per input segment in the same order; when `from === to`, or when `segments` is empty, it returns without a network call. `createTranslationProvider(config)` in `src/translate/index.ts` builds the provider selected by `TRANSLATOR_PROVIDER`, and `SUPPORTED_TRANSLATOR_PROVIDERS` (currently `['azure']`) is the allow-list — unknown names fail fast at startup. The Azure provider is `createAzureTranslationProvider({ key, region })` in `src/translate/azure.ts`, the only built-in provider today. The sync pipeline and event handlers receive the provider via dependency injection, so sync logic never changes when a provider is added.

To add a provider later (e.g. Google Cloud Translation or DeepL):

1. Create `src/translate/<provider>.ts` with an implementation of `TranslationProvider`.
2. Register it in `createTranslationProvider` and add its name to `SUPPORTED_TRANSLATOR_PROVIDERS`.
3. Set `TRANSLATOR_PROVIDER=<name>` and that provider's credentials in `.env`.

No changes to the pipeline or event handlers are needed.
