# Architecture

A TypeScript Discord bot built on discord.js v14 with SQLite persistence via better-sqlite3. This is a high-level map, not a line-by-line walkthrough.

## Module layout

```text
src/
  index.ts              Discord client, intents, command registration, login
  config.ts             .env loading, pure parseConfig(env), startup wrapper
  languages.ts          canonical language registry, aliases, provider codes
  translator-providers.ts  provider allow-list shared with config
  db/
    index.ts            schema, language normalization, prepared statements, query helpers
  discord/
    commands.ts         /sync slash commands and autocomplete
    channels.ts         cache-first guild channel lookup shared by commands and replies
    events.ts           event handlers, orchestration, per-message queue wiring
    filters.ts          ignore and synced-change predicates
    replies.ts          per-target reply link resolution, bounded copy lookup cache
    message-queue.ts    keyed serialization of tasks by message id
    chunk-plan.ts       pure edit/delete/send chunk reconciliation plan
    list-embed.ts       embed-budgeted /sync list rendering
    webhook-errors.ts   10015/10008/10003 taxonomy and gone detection
    webhooks.ts         per-channel webhook lifecycle, send/edit/delete
  sync/
    pipeline.ts         translation request assembly, chunking, reply prefix
    render.ts           emoji/sticker/attachment rendering, reply snippets
    tokenize.ts         protected-span tokenization and restoration
  translate/
    provider.ts         TranslationProvider interface
    index.ts            provider factory
    http.ts             shared 15s-per-attempt timeout, retry, labelled errors
    response.ts         shared provider response validation
    azure.ts google.ts deepl.ts
```

## Storage

The database is opened at `DB_PATH` (default `data/xem.sqlite`; blank or whitespace falls back to the default); the file and its parent directory are created on first start. Foreign keys are enabled. The schema has four tables:

| Table | Columns | Purpose |
| --- | --- | --- |
| `groups` | `id`, `guild_id`, `name` | A named set of channels that translate to each other. Unique per `(guild_id, name)`. |
| `channels` | `guild_id`, `channel_id` (PK), `group_id`, `lang` | A bound channel, its group, and its canonical language code. `group_id` references `groups(id)` with `ON DELETE CASCADE`. |
| `webhooks` | `channel_id` (PK), `webhook_id`, `webhook_token` | The bot's webhook credentials for a target channel. |
| `copies` | `id`, `source_message_id`, `source_channel_id`, `source_author_id`, `target_channel_id`, `target_message_id` | One row per delivered webhook message, linking it to the source message. Unique per `(source_message_id, target_channel_id, target_message_id)`. |

Indexes cover `copies(source_message_id)`, `copies(target_message_id)`, `copies(source_channel_id)`, `copies(target_channel_id)`, and `channels(group_id)`. All SQL lives in `src/db/index.ts` behind exported query helpers; callers do not write their own SQL.

## Startup

1. `src/config.ts` loads `.env` when present (real environment variables win), then calls the pure `parseConfig(env)`. It trims and lowercases `TRANSLATOR_PROVIDER`, treats missing or whitespace-only required values as errors, falls back to `data/xem.sqlite` for a blank `DB_PATH`, and requires only the credentials for the selected provider. A thin startup wrapper logs the validation error and exits the process.
2. `package.json` declares `engines.node: ">=22"`. `npm run build` runs `clean` as a `prebuild` step, deleting `dist/` before `tsc` compiles.
3. `createTranslationProvider(config)` builds the selected backend.
4. The Discord client logs in with the Guilds, Guild Messages, and Message Content intents plus Message/Channel partials.
5. On `ClientReady`, the `/sync` command definitions are registered globally.

## Message pipeline

For each incoming message:

1. `filters.ts` drops messages that are ignored (bots, webhooks, DMs, threads, system, unsupported types, or empty).
2. The handler looks up the source channel's binding; unbound channels are skipped.
3. It loads the other channels in the same group and resolves any reply reference through `replies.ts`.
4. For each target, it builds one template for the body (plus the reply snippet when present), sends it to the provider in a single `translate` call, restores protected spans (custom emoji become inline hyperlinks), and collects sticker and attachment media. A body made only of protected placeholders is not sent for translation; its tokens still render.
5. The result is chunked to Discord's limit. Plain text (including emoji) is sent as normal content; messages with stickers or attachments become Components V2 messages with a text display followed by sticker and image/video media galleries, then posted sequentially through the target channel's webhook, impersonating the original author.
6. Each delivered message id is recorded in `copies` immediately after that chunk is sent, so a later chunk failure cannot leave earlier deliveries untracked.

Targets are processed concurrently; a failure in one target is reported in the source channel without stopping the others.

## Dependency injection

`createTranslationProvider` is the only place that knows about concrete providers. Its result is passed to `registerEventHandlers` and `handleInteraction`, and from there into the sync pipeline. The pipeline depends only on the `TranslationProvider` interface, so provider selection never leaks into sync or event code.

## Event flow

`registerEventHandlers` wraps message work in a keyed queue (`message-queue.ts`) keyed by message id, so create/update/delete for the same message run in event order. Bulk deletes enqueue each message separately.

| Event | Behavior |
| --- | --- |
| `MessageCreate` | Translate and deliver to every sibling channel; record each copy as it is sent. |
| `MessageUpdate` | No-op when only embeds or unrelated metadata changed (`hasSyncedChanges`). Otherwise re-render copies, planning edits/deletes/sends with `chunk-plan.ts`. A missing delivered message (10008) rebuilds the affected chunk region from the first gap. Surplus rows are untracked only after their remote deletion succeeds or they are confirmed gone. |
| `MessageDelete` | Delete every copy produced by the source message. A row is untracked only when the remote deletion succeeds or the message/channel is confirmed gone; transient failures keep the row tracked for a later retry. If the deleted message was itself a copy, only its target rows are removed. |
| `MessageBulkDelete` | Apply the same delete behavior per message through the queue. |
| `ChannelDelete` | Remove the binding, webhook, and copies; delete the group if it has no channels left. Already-delivered messages remain in channel history. |
| `InteractionCreate` | Handle `/sync` commands and autocomplete. `/sync list` builds an embed within Discord's field and total-character limits via `list-embed.ts`, truncating with ellipses instead of failing. |
| `ClientReady` | Register slash commands. |

Handler failures are logged and never crash the process. There is no startup, offline, or guild-removal reconciliation of missed events.

## Reverse lookups via `copies`

The `copies` table is what makes propagation possible:

- An edit or delete by source message id reads all copies through `source_message_id`.
- A reply that references a delivered copy looks it up through `target_message_id` to find its source. For each target channel, the bot then looks up the copy of that source in the target channel through `(source_message_id, target_channel_id)` and links the quote to its `target_message_id`; when the target channel is the source message's own channel, the source message id is used directly. The link falls back to the original source message when the target channel has no such copy, for example when the reference is outside the group or the message was never synced. The quote's snippet is still built from the **original source message**, so the rendered copy is not translated a second time; if the source cannot be fetched, the copy's content is used as a fallback.
- Copy lookups are cached in a bounded in-memory LRU (1000 entries) that also caches misses, so repeated replies do not hit SQLite; the database remains the source of truth, and newly recorded copies prime the cache.
- A reference with no text quotes a small label instead: `attachment`, `sticker`, or `message`.
- Deleting a delivered copy on its own removes only that copy row; it does not cascade to the source or siblings.

## Webhook lifecycle and retry

- Webhooks are created lazily the first time a channel needs one, then cached in memory and persisted in `webhooks`. Creation is single-flight per channel, so simultaneous first messages share one webhook and one stored token.
- When no webhook is stored, the bot reuses an existing one only if it is owned by the bot's application, has the exact `WEBHOOK_NAME` (`Xem Translator`), and has a token; otherwise it creates one with that name.
- Usernames containing `clyde` or `discord` are sanitized because Discord rejects them.
- Plain text chunks are sent with ordinary `content`; component chunks are sent with `components` and the `MessageFlags.IsComponentsV2` flag on both create and edit. Only Discord error 10015 (Unknown Webhook) causes the stored webhook to be forgotten, refreshed, and the operation retried once. Error 10008 (Unknown Message) triggers chunk-region rebuilding on edits; 10003 (Unknown Channel) and bare 404s are treated as gone during cleanup/deletion. Error handling lives in `webhook-errors.ts`.
- Unbind, group deletion, and channel deletion remove the bot's webhook and copy tracking on a best-effort basis; they do not delete messages already delivered to history.

## Build history

The pre-implementation design is kept for reference only: [Implementation plan](history/implementation-plan.md). It is historical and intentionally omits or contradicts current behavior in places.

See [Sync behavior](sync-behavior.md) for the user-visible rules and [Translation providers](translation-providers.md) for provider details.
