# xem

Discord translation & channel-sync bot. A message posted in any bound channel is translated into each sibling channel's language and reposted there via webhook under the original author's display name and avatar.

## Requirements

- **Node.js ≥ 22**
- A **Discord application** with a bot token and the **Message Content** intent enabled (Bot → Privileged Gateway Intents).
- A **Microsoft Azure Translator** resource (F0 free tier: 2M characters/month) with its **key** and **region**.

## Setup

```bash
git clone <repo-url> xem
cd xem
npm install      # or: npm ci  (reproducible, once package-lock.json exists)
cp .env.example .env
```

Then edit `.env`:

| Variable | Required | Description |
| --- | --- | --- |
| `DISCORD_TOKEN` | yes | Bot token from the Discord Developer Portal. |
| `AZURE_TRANSLATOR_KEY` | yes | Azure Translator resource key. |
| `AZURE_TRANSLATOR_REGION` | yes | Azure resource region, e.g. `westeurope`. |
| `DB_PATH` | no | SQLite file path (default `data/xem.sqlite`). |

The bot exits at startup if any required variable is missing or empty.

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
| `/sync bind <channel> <group> <language>` | Bind a channel to a group with its language. Creates the group if it does not exist. Rebinding an already-bound channel moves it. |
| `/sync unbind <channel>` | Remove a channel's binding, its webhook, and copies involving it. |
| `/sync delete <group>` | Delete a group, its channel bindings, webhooks, and copies. |
| `/sync list` | Show all groups with their channels and languages. |

`<language>` accepts any code from the Azure Translator language list (autocompleted); each channel in a group should have a distinct language.

## How syncing works

- Every message posted in a bound channel is translated to the language of each other channel in its group and reposted there by a per-channel webhook, using the original author's display name and avatar.
- **Edits** update the copies; **deletes** remove them.
- **Replies** become a mention of the referenced author, a translated quote of the referenced message, and a jump link to the real original message.
- **Attachments, custom emojis, and stickers** are linked, never re-uploaded.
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

TypeScript + discord.js v14. Persistence uses **better-sqlite3** with `groups`, `channels`, `webhooks`, and `copies` tables — `copies` maps each source message to the webhook message IDs it produced, enabling edit/delete/reply propagation. Translation goes through the **Azure Translator** REST API; messages are tokenized so code blocks, mentions, emojis, timestamps, and URLs pass through untranslated. Copies are reposted as webhook messages, one webhook per channel, created lazily.
