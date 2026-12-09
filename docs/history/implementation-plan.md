> **Historical implementation plan.** Superseded by README and `docs/`;
> several details (batch translation, spoiler bars, bind-creates-group,
> Azure-only) are intentionally obsolete.

# xem — Discord translation & channel-sync bot

## Context

Empty directory `/home/quangp/Boo/coding/discord-bots/xem` — greenfield project. Build a Discord bot that syncs messages across admin-defined channel groups: each channel in a group has a declared language; a message posted in any member channel is translated to every other member channel's language and reposted there via webhook under the original author's display name and avatar. Edits propagate to copies; replies carry a mention of the referenced author + translated quote + jump link to the real referenced message; bot/webhook messages are ignored (loop prevention); attachments/emojis/stickers are linked, never re-uploaded. Admin manages everything via slash commands.

Decisions (user-selected): TypeScript + discord.js v14, SQLite via better-sqlite3, vitest; Microsoft Azure Translator (F0 free tier, 2M chars/month) via `AZURE_TRANSLATOR_KEY` + `AZURE_TRANSLATOR_REGION`.

API facts verified against Discord docs this session, design depends on them:
- Execute Webhook has **no `message_reference` field** → webhook copies cannot be native Discord replies; the fake reply (mention + quote + jump link) is the only correct approach. `allowed_mentions` IS supported on execute.
- Webhook-created messages can be edited/deleted: `PATCH`/`DELETE /webhooks/{webhook.id}/{webhook.token}/messages/{message.id}`.
- Execute Webhook supports `username`, `avatar_url`, `allowed_mentions`; webhook usernames must not contain substrings `clyde`/`discord` (case-insensitive) else 400.
- Sticker CDN path: `https://cdn.discordapp.com/stickers/{sticker_id}.png`.
- Masked links `[.](url)` to cdn.discordapp.com attachment/sticker URLs render as images/attachment cards (no rich preview needed); types that don't render stay clickable.

## Approach

Ordered steps; each leaves the project compiling and tests passing.

### Step 1 — Scaffold
`npm init -y`, then dependencies: `discord.js@^14`, `better-sqlite3` (latest); dev: `typescript`, `tsx`, `vitest`, `@types/node`, `@types/better-sqlite3`. Node ≥22.
- `tsconfig.json`: `"module": "nodenext"`, `"target": "es2022"`, `"strict": true`, outDir `dist`, rootDir `src`.
- package.json scripts: `dev` = `tsx watch src/index.ts`, `build` = `tsc`, `start` = `node dist/index.js`, `test` = `vitest run`, `typecheck` = `tsc --noEmit`.
- `.gitignore`: `node_modules/`, `dist/`, `data/`, `.env`.
- `.env.example` + `src/config.ts`: read `DISCORD_TOKEN`, `AZURE_TRANSLATOR_KEY`, `AZURE_TRANSLATOR_REGION`, optional `DB_PATH` (default `data/xem.sqlite`). If any of the first three missing: `console.error` + `process.exit(1)`.
- `src/index.ts`: discord.js `Client` with intents `[Guilds, GuildMessages, MessageContent]`, `login(TOKEN)`; on `ready`: `client.application.commands.set(COMMANDS)` (global registration) then `console.log('ready')`.

### Step 2 — SQLite schema (`src/db.ts`)
better-sqlite3; `mkdirSync(dirname(DB_PATH), {recursive:true})` before open. No migration framework; `CREATE TABLE IF NOT EXISTS`:

```sql
groups(id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, name TEXT NOT NULL, UNIQUE(guild_id, name));
channels(guild_id TEXT NOT NULL, channel_id TEXT PRIMARY KEY, group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE, lang TEXT NOT NULL);
webhooks(channel_id TEXT PRIMARY KEY, webhook_id TEXT NOT NULL, webhook_token TEXT NOT NULL);
copies(id INTEGER PRIMARY KEY AUTOINCREMENT,
       source_message_id TEXT NOT NULL, source_channel_id TEXT NOT NULL, source_author_id TEXT NOT NULL,
       target_channel_id TEXT NOT NULL, target_message_id TEXT NOT NULL,
       UNIQUE(source_message_id, target_channel_id, target_message_id));
```

Indexes: `copies(source_message_id)`, `copies(target_message_id)`, `channels(group_id)`.

Invariants: one group per channel (PK `channel_id`); `lang` = lowercase Azure language code; `copies` holds one row per delivered chunk (multi-chunk messages → several rows per source+target, chunk order = `ORDER BY id ASC`). All queries are prepared statements; no in-memory cache (better-sqlite3 is in-process; avoids invalidation bugs).

### Step 3 — Azure Translator (`src/translate/azure.ts`, `src/languages.ts`)
`translateSegments(segments: string[], from: string, to: string): Promise<string[]>`:
- `from === to` → return segments unchanged (no HTTP call).
- One request per message: `fetch("https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&from=" + from + "&to=" + to)`; headers `Ocp-Apim-Subscription-Key: ${AZURE_TRANSLATOR_KEY}`, `Ocp-Apim-Subscription-Region: ${AZURE_TRANSLATOR_REGION}`, `Content-Type: application/json`; body = JSON array `segments.map(s => ({Text: s}))`. Azure accepts up to 100 elements and mirrors array order in the response; parse `body[i].translations[0].text`. If `segments.length > 100`, send sequentially in batches of 100 and concatenate.
- Retry on 429/5xx up to 3× honoring `Retry-After` header (fallback 2s backoff). Empty/whitespace result for a non-empty input counts as failure. Final failure throws.
- `src/languages.ts`: static `Map<code, name>` — copy the language-code list from https://learn.microsoft.com/en-us/azure/ai-services/translator/language-support (F0 includes the same languages) into a `Map<string, string>`; used for slash-command autocomplete and input validation.

Batching by index (not placeholder tokens inside one string) is deliberate: no assumption that the API preserves placeholder characters — each translatable span is its own array element, reassembled by index.

### Step 4 — Tokenizer (`src/tokenize.ts`)
`tokenize(content: string): Array<{type:'text'|'token'|'spoiler', value: string}>` and `reassemble(segments, translated: string[]): string` — `translated` is the per-`text`-segment list in order; `token`/`spoiler` values are spliced back verbatim (spoiler inner text is itself a translated segment).

Protected spans, matched in this order over the whole content (order matters — fences before inline code):
1. Fenced code blocks: `` ```lang\n…\n``` `` → `token` (never translated).
2. Inline code `` `…` `` → `token`.
3. Custom emoji `<a?:[\w~]+:\d+>` → `token`.
4. Mentions/roles/channels `<@!?\d+>`, `<@&\d+>`, `<#\d+>` → `token`.
5. Timestamps `<t:\d+(?::[a-zA-Z])?>` → `token`.
6. Raw URLs `https?://\S+` and angle-bracket-suppressed `<https?://…>` → `token` (whole bracketed form).
7. Spoilers `||…||` → `spoiler` (inner text gets translated, bars restored).
8. Everything else → `text` (newlines stay inside text segments; Azure preserves them).

Markdown emphasis (`**`, `*`, `__`, headings) and Unicode emoji pass through untranslated-token-free as `text`; minor mangling risk accepted.

### Step 5 — Payload builder (`src/pipeline.ts`)
Pure functions, no discord.js imports — input is a plain object so vitest can drive it:
`{content: string, attachments: Array<{url: string}>, stickers: Array<{id: string}>, replyPrefix: string, from: string, to: string}` → `{chunks: string[]}`.

- `linkList` = `\n` + `attachments.map(a => `[.](${a.url})`)` lines, then `stickers.map(s => `[.](https://cdn.discordapp.com/stickers/${s.id}.png)`)` lines; empty when nothing attached.
- Body = `reassemble(tokenize(content), await translateSegments(text-segments, from, to))`; empty when content empty. Only `text`/`spoiler` segments are sent to Azure; a message whose only segments are tokens translates nothing.
- Combine `replyPrefix + body + linkList`. If total ≤2000 chars → one chunk. Else split only `body` at `\n\n`, then `\n`, hard-cut only when one paragraph alone exceeds 2000; `replyPrefix` + `linkList` ride the first chunk; every chunk asserted ≤2000.

### Step 6 — Webhook management (`src/webhooks.ts`)
- Lazy `Map<channelId, WebhookClient>` from the `webhooks` table (discord.js `WebhookClient` handles Discord rate limits/429 internally — no custom queue).
- `ensureWebhook(guild, channelId)`: table hit → return; else `channel.fetchWebhooks()`, reuse one with `application_id === client.user.id`, else `channel.createWebhook({name: 'Xem Translator'})`; store id+token.
- `send(channelId, chunks, username, avatarUrl)`: `WebhookClient.send({content, username, avatarURL: avatarUrl, allowedMentions: {parse: ['users']}})` once per chunk, return message ids in order.
- `editCopy(channelId, targetMessageId, content)`, `deleteCopy(channelId, targetMessageId)` via `WebhookClient.editMessage/deleteMessage`.
- On send/edit error code `10015` or 404: drop cached client + table row, `ensureWebhook` again, retry once.
- Username sanitization: replace case-insensitive substrings `clyde` and `discord` with `•` before sending (Discord 400s otherwise). Avatar: `user.displayAvatarURL({extension: 'png', size: 128})`.

### Step 7 — Event handlers (`src/events.ts`)

`messageCreate` (guild only):
1. Ignore if: `!message.guild`, `message.author.bot`, `message.webhookId != null` (the loop-prevention linchpin — every synced copy IS a webhook message), `message.channel.isThread()`, `message.system`, `message.type` not in `{0 /*DEFAULT*/, 19 /*REPLY*/}`.
2. `SELECT * FROM channels WHERE channel_id = ?` → none: return. Targets = `SELECT * FROM channels WHERE group_id = ? AND channel_id != ?` → none: return.
3. Return if content empty AND no attachments AND no stickers.
4. Reply resolution when `message.reference?.messageId`:
   - `message.channel.messages.fetch(reference.messageId)`. On failure (deleted): `replyPrefix = ''`, proceed with body only.
   - Is the referenced message itself a copy? `SELECT * FROM copies WHERE target_message_id = ?`. If yes: `realAuthor = source_author_id`, `realLink = https://discord.com/channels/{guildId}/{source_channel_id}/{source_message_id}`. If no: `realAuthor = referenced.author.id`, `realLink = https://discord.com/channels/{guildId}/{referenced.channelId}/{referenced.id}`.
   - `snippet` = first 280 chars of `referenced.content` (segment-safe truncation); translate snippet to target language like any segment (batch it with the body's segments when possible); append `…` when truncated.
   - `replyPrefix = `<@{realAuthor}> [> {translatedSnippet}]({realLink})\n`` — mention OUTSIDE the link label (mentions don't resolve inside link labels). This prefix goes to every target channel; it pings the real author even when the referenced message was a spoofed webhook copy.
5. For each target (targets processed in parallel; chunks per target sequential): `ensureWebhook(target)`; `buildSyncedParts`; `send`; insert one `copies` row per returned chunk id with `source_author_id = message.author.id`.
   - Any failure (webhook creation 403, Azure failure after retries): send plain bot message in the SOURCE channel ``⚠️ Couldn't sync to <#targetChannelId> — {reason}``; other targets continue unaffected.

`messageUpdate`:
1. Same ignore conditions.
2. `copies` rows by `source_message_id` (ORDER BY id) → none: return (messages sent while bot offline are untracked; no backfill).
3. Rebuild `chunks` from updated content. `n = min(oldRows, newChunks)`: edit rows 0..n-1 with new chunks 0..n-1; if old count > new, `deleteCopy` surplus rows and delete their DB rows; if new > old, send surplus chunks and insert rows.

`messageDelete` / `messageDeleteBulk`:
- For each deleted id: if `copies` rows exist with `source_message_id = id` → `deleteCopy` each (ignore 404/10015) and delete rows (source deletion deletes its copies). Else if rows exist with `target_message_id = id` → delete just those rows (deleting a copy never cascades to source or sibling copies; deletion is one-way).

`channelDelete`:
- `DELETE FROM channels WHERE channel_id = ?`; best-effort delete the bot's webhook in that channel (skip on 404); `DELETE FROM copies WHERE source_channel_id = ? OR target_channel_id = ?`; if the group now has 0 channels, `DELETE FROM groups WHERE id = ?`.

### Step 8 — Slash commands (`src/commands.ts`)
Root `/sync`, every subcommand `defaultMemberPermissions: PermissionFlagsBits.ManageGuild`, replies ephemeral:
- `bind <channel> <group> <language>` — `channel`: text channel option; `group`: string 1–32 chars; `language`: string, autocomplete from `languages.ts`. Group absent → create. Channel already bound → move it (update group_id+lang). Reply: `Bound #ch to group "g" (English/en).`
- `unbind <channel>` — remove binding; best-effort delete the bot's webhook in that channel; delete `copies` rows where source/target = channel. Reply confirms.
- `delete <group>` — delete group, its `channels` rows, bot webhooks in member channels, and `copies` rows involving member channels. Reply confirms.
- `list` — embed: per group, `#channel — English (en)` lines; empty state: `No groups yet.`

### Step 9 — README.md
Prereqs (Node ≥22; Discord app with Message Content intent enabled; Azure Translator F0 resource), env vars, `npm ci && npm run build && npm start` (dev: `npm run dev`), invite URL (scopes `bot applications.commands`; permissions ViewChannel, SendMessages, ManageWebhooks, ReadMessageHistory, EmbedLinks), `/sync` usage, limitations: no thread-message sync, no backfill for messages sent while offline, spoiler tags lost on linked attachments, Lottie stickers may not render as images (link still clickable), reactions not synced.

## Critical files & anchors

- Discord webhook docs (https://docs.discord.com/developers/resources/webhook.md) — Execute Webhook JSON params and PATCH/DELETE message endpoints; re-read before Step 6.
- `src/tokenize.ts` — protected-span regexes and match order; sole place mentions/emoji/URLs/code survive.
- `src/pipeline.ts` — chunking, and the exact output strings ``<@{authorId}> [> {snippet}]({jumpLink})`` and `[.]({url})`.
- `src/events.ts` — the skip-condition list (esp. `webhookId != null`).
- `src/db.ts` — schema; `copies` is the backbone of edit/delete/reply reverse lookup.

## Verification

Automated — no credentials needed; `npm run typecheck` and `npm test` (vitest):
1. `tokenize.test.ts`: input `sudo `rm -rf /` ok <@123> <a:cat:42> https://example.com/a ||spoiled||` → segments with inline code, mention, custom emoji, URL as single tokens; reassembly with an echoing translator is byte-identical.
2. `azure.test.ts`: `vi.stubGlobal('fetch', …)` — assert URL contains `api-version=3.0&from=en&to=fr`, Ocp-Apim-* headers, body `[{"Text":"…"}]`; 429 → exactly 3 retries then throw; array response mapped by index; `en→en` makes no fetch call.
3. `pipeline.test.ts`: 4900-char translated body → all chunks ≤2000, split prefers `\n\n`; first chunk carries `replyPrefix` and `linkList`; attachment-only input → single chunk of `[.](url)` lines; same-language target → text untouched.
4. `pipeline.test.ts` reply prefix: given copies row `{source_author_id:'111', source_channel_id:'222', source_message_id:'333'}` and guild `999` → prefix exactly `<@111> [> snippet…](https://discord.com/channels/999/222/333)`.
5. `db.test.ts`: group/channel/webhook/copies insert; cascade on group delete; UNIQUE constraint on copies.

Manual smoke (real server, real Azure key; after `npm run dev` + invite):
1. Create text channels `#en`, `#fr`, `#ru` visible to everyone.
2. `/sync bind #en group1 en`, `/sync bind #fr group1 fr`, `/sync bind #ru group1 ru`; `/sync list` shows group1.
3. Post `Hello world, how are you?` in #en as a normal member → #fr and #ru get webhook messages under the member's name/avatar, translated (a `Xem Translator` webhook appears in each channel's Integrations).
4. Edit the #en message → both copies update.
5. Delete the #en message → both copies disappear.
6. In #fr, reply to the #en message's FR copy → #en and #ru get `<@member> [> quoted FR text](jump-link)` + translated body; the jump link opens the original #en message.
7. Post an image in #en → #fr/#ru show it rendered from the `[.](url)` link, no re-upload.
8. Post a custom emoji + a sticker → emoji preserved, sticker linked in copies.
9. Have another bot/webhook post in #en → nothing synced.
10. Post in a thread under #en → not synced.

## Assumptions & contingencies

- **Channel visibility (user's open question, unanswered → preselected default applies):** synced channels remain visible to all members; v1 has no hiding/per-language roles. Rationale: Discord notifies a mentioned user even in a hidden channel but the message is unreadable to them — hiding is broken UX with no API workaround. If the user later insists on hiding, it is admin manual server-config (roles + channel perms), no bot code, and unreadable pings are accepted. Do NOT build hiding features.
- **Azure F0:** 2M chars/month. Wrong region → 401/403 on translate, surfaces as the source-channel ⚠️ notice (no crash); quota exhaustion behaves the same.
- **WebhookClient rate limiting:** if Discord 429s still appear in bursts (not expected — discord.js buckets webhook routes), fallback is a per-channel FIFO queue with 400ms spacing in `src/webhooks.ts`, same interface.
