# Xem Transync

Discord translation & channel-sync bot. A message posted in any bound channel is translated into each sibling channel's language and reposted there through a webhook under the original author's display name and avatar, keeping multi-language conversations in sync.

## Requirements

- **Node.js ≥ 22**
- A **Discord application** with a bot token and the **Message Content** intent enabled (Bot → Privileged Gateway Intents).
- A **translation provider** and credentials: **Azure Translator** (default; F0 free tier includes 2M characters/month), **Google Cloud Translation**, or **DeepL**. See [Translation providers](docs/translation-providers.md).

## Setup

```bash
git clone https://github.com/boothedev/xem-transync.git
cd xem-transync
npm install        # or npm ci for a reproducible install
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

The bot exits at startup if a required variable is missing or empty, or if `TRANSLATOR_PROVIDER` names an unsupported provider. Only the credentials for the selected provider are required.

## Running

```bash
npm run dev                  # tsx watch, reloads on change
npm run build && npm start   # clean build to dist/, then run
npm test                     # vitest
npm run typecheck            # tsc --noEmit
```

The SQLite database and its parent directory are created automatically on first start.

## Deployment

### Docker

```bash
docker build -t xem-transync .
docker run --rm --env-file .env -v xem-data:/app/data xem-transync
```

The image runs as the unprivileged `node` user. Its entrypoint fixes ownership of
`/app/data` (Fly mounts volumes root-owned) and then drops privileges. The image
contains no credentials or `.env`; pass them at runtime.

### Fly.io

`fly.toml` and `.github/workflows/ci.yml` are included: CI typechecks, tests,
builds the image, and deploys `main` to Fly.

1. Install [flyctl](https://fly.io/docs/flyctl/install/) and `fly auth login`.
2. Create the app, then set its name in `fly.toml`; create the volume in
   `primary_region`:
   ```bash
   fly apps create <your-app-name>
   fly volumes create xem_data --size 1 --region sjc
   ```
3. Set the bot secrets (never commit them):
   ```bash
   fly secrets set DISCORD_TOKEN=... AZURE_TRANSLATOR_KEY=... AZURE_TRANSLATOR_REGION=...
   ```
4. Deploy with `fly deploy`, or push to `main` after adding a deploy token as the
   `FLY_API_TOKEN` repository secret:
   ```bash
   fly tokens create deploy -x 999999h
   ```
5. Keep exactly one Machine running (`fly scale count 1`, and the workflow deploys
   with `--ha=false`). SQLite has a single writer and a second gateway session
   would duplicate replies.

The bot is a worker with no inbound HTTP service, so `fly.toml` declares no
`services` and no HTTP health checks; Fly restarts the Machine if the process
exits. The database lives on the `xem_data` volume at `/app/data/xem.sqlite`
(`DB_PATH`); losing that volume loses all group/channel bindings and webhooks.

## Inviting the bot

Replace `YOUR_CLIENT_ID` with your application's client ID:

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
| `/sync bind <group> <language> [channel]` | Bind a channel to an existing group with its language (autocompleted); omit `channel` to bind the channel the command is run in. Omitting `channel` only works in text and announcement channels — in a thread or voice channel, pass `channel` explicitly. Unknown group names are rejected; rebinding a bound channel moves it. |
| `/sync bind-bulk <group> <channel-1> <language-1> ... <channel-12> <language-12>` | Bind up to 12 channels to one existing group in a single invocation, each with its own language (autocompleted). Invalid group or language, or a duplicate channel, rejects the whole command. |
| `/sync unbind <channel>` | Remove a channel's binding, its webhook, and copies involving it. |
| `/sync list` | Show groups with their channels and languages (truncated to Discord embed limits). |

`<language>` accepts a canonical code from the selected provider's supported set (autocompleted); give each channel in a group a distinct language. Stored codes are provider-independent, and legacy spellings are normalized on startup — see the [canonical language registry](docs/translation-providers.md#canonical-language-registry).

```
/sync create team
# run in #english — binds the current channel:
/sync bind team en
# or name the channel explicitly:
/sync bind team fr #french
/sync bind-bulk team #english en #french fr
/sync rename team international
```

`bind-bulk` accepts up to 12 channel/language pairs per invocation (Discord's 25-option limit); run it again to bind more channels. Every pair must be complete — a channel without its language rejects the whole command.

## How syncing works

- Each eligible message in a bound channel is translated into every sibling channel's language and reposted via a per-channel webhook as the original author.
- **Edits** update the copies; **deletes** remove them.
- **Replies** include a blockquote quoting the referenced message, linked to that message's translated copy in the channel, or to the original when there is no copy.
- **Media**: custom emoji become inline hyperlinks in normal text messages; messages with stickers or attachments use Components V2 with a text display plus sticker and image/video media galleries. Non-media attachment URLs and voice messages stay in the text display. Nothing is re-uploaded.
- Bots, webhooks, and thread messages are ignored, and the bot never translates its own copies.

Exact formats, chunking, and edge cases: [Sync behavior](docs/sync-behavior.md).

## Limitations

- No thread-message sync and no backfill.
- Synced channels are visible to all members; there is no per-language channel hiding.
- Voice messages are linked, not transcribed; reactions are not synced.
- If one target fails, a ⚠️ notice appears in the source channel while other targets continue.
- Unbinding or deleting a group/channel leaves already-delivered messages in history; they stop receiving updates.

See the [full limitations list](docs/sync-behavior.md#limitations).

## Documentation

- [Sync behavior](docs/sync-behavior.md) — message rendering, replies, edits/deletes, limitations.
- [Translation providers](docs/translation-providers.md) — interface, languages, credentials, adding a provider.
- [Architecture](docs/architecture.md) — modules, storage, pipeline, event flow, webhooks.
- [Development](docs/development.md) — tests, module seams, conventions.
- [Implementation plan (historical)](docs/history/implementation-plan.md) — original design, superseded by these docs.
