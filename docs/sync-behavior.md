# Sync behavior

How a message travels through Xem Transync, and exactly what the translated copies look like.

## Pipeline overview

Every eligible message posted in a bound channel is sent to each *other* channel in its group. Each target costs at most one translation request:

1. The message body is converted into a single template. Protected spans — fenced code (backtick or tilde), inline code (one or more backticks), custom emoji, user/role/channel mentions, timestamps, and URLs — become `{token:N}` placeholders. For example, `hey <@12321321>, how are you doing <:pikahi:12312343>?` becomes `hey {token:0}, how are you doing {token:1}?`.
2. If the message is a reply, its quoted snippet is added to the same request, snippet first.
3. The template and snippet are translated together, then the placeholders are restored: custom emoji become inline image hyperlinks, while code, mentions, timestamps, and URLs are inserted verbatim.
4. Text is split into chunks that fit Discord's 2,000-character limit. A message with only text (including emoji) is sent as ordinary message content; messages with stickers or attachments are sent as Components V2 messages.

A body made only of protected placeholders — mentions, emoji, code, URLs, and similar with no prose outside them — is **not sent to the provider**; the tokens still render. If such a message is also a reply, only the reply snippet is translated.

The original text is never posted, and posts are not re-uploaded; translations are reposted by a webhook using the original author's display name and avatar.

## Translated content

- Only normal user messages are translated. Bots, webhooks, system messages, thread messages, and message types other than **Default** and **Reply** are skipped, as are messages with no content, attachments, or stickers.
- Whitespace at the edges of the body and reply snippet is preserved, so translated links and emoji do not collide with neighboring words.
- **Spoilers are flattened:** the `||...||` markers are dropped and the inner text is translated inline as ordinary text (`I love you||r sister|| so much` → `I love your sister so much`).
- Empty translations are never sent; if the body is empty but attachments or stickers exist, only their media galleries or non-media attachment URLs are posted.

## Replies

A reply copy starts with a blockquote pointing at the referenced message in the target channel:

```md
> <@123456789> [translated quoted text](https://discord.com/channels/<guild>/<channel>/<message>)
```

- The referenced author is shown as a user mention.
- The quoted snippet is flattened to plain text before translation: user, role, and channel mentions become `@name` / `#name`, custom emoji become `:name:`, spoiler markers are removed, and newlines collapse to spaces.
- The snippet is capped at 40 characters: longer quotes are cut at 38 characters and end with an ellipsis.
- The quote links to the referenced message's translated copy in the channel where the reply is posted; when that channel is the referenced message's own channel, it links to the source message itself. If the target channel has no copy — the referenced message is outside the group or was never synced — the link falls back to the original source message.
- If the replied-to message is itself a copy delivered by the bot, the quote's text comes from the **original source message**, so the rendered copy is not translated a second time. If the source message cannot be fetched, the copy's content is used as a fallback.
- When the referenced message has no text, the quote uses a small label instead: `attachment` for an attachment-only message, `sticker` for a sticker-only message, or `message` when there is nothing else. The label is translated and rendered as the quote's link text.

## Emoji, stickers, attachments, and voice

Messages containing only text and custom emoji are sent as normal content. As soon as the message has a sticker or attachment, the copy is a Components V2 message with components in this order:

1. **Text Display** — the translated text (including a reply blockquote and inline emoji hyperlinks) and bare URLs for non-media attachments, if any.
2. **Media Gallery** — CDN URLs for all stickers, if any.
3. **Media Gallery** — CDN URLs for all image and video attachments, if any.

Empty categories are omitted. Galleries hold at most ten items each, so a category with more than ten URLs uses multiple consecutive galleries.

### Custom emoji

Custom emoji stay in the message text as `[:name:]` hyperlinks:

```md
[:<name>:](https://cdn.discordapp.com/emojis/<id>.<webp|gif>?size=48)
```

Animated emoji use `.gif` so animation is preserved; static emoji use `.webp`. Emoji inside code stays literal.

### Stickers

Renderable stickers use their CDN image URL:

```text
https://cdn.discordapp.com/stickers/<id>.png
https://media.discordapp.net/stickers/<id>.gif
```

PNG, APNG, and GIF stickers are included, including Discord's default (standard) stickers. GIF stickers use the media host. Lottie stickers are skipped because Discord serves them as JSON rather than a renderable image, and webhooks cannot send sticker messages directly.

### Attachments

Image and video attachments (`image/*` and `video/*`, or image/video extensions when Discord omits the content type) go to the media gallery. Other attachments become bare URLs on their own line in the Text Display, for example `https://cdn.discordapp.com/attachments/...`. Discord's expiring signature query parameters are removed, while scheme, host, and path are kept. Nothing is re-uploaded.

### Voice messages

Voice messages are non-media attachments, so their URLs appear in the Text Display like other files. They are **not** transcribed.

## Chunking

Text chunks are limited to 2,000 characters. Long output is split at paragraph breaks first, then line breaks, and only hard-cut when a single line has no break inside the limit. The reply blockquote stays at the start of the first chunk, and galleries are attached to the first chunk. Whitespace-only chunks are never sent.

## Edits, deletes, and channel removal

- **Edits** that only change embeds, link previews, or unrelated metadata are ignored. Edits to content, the reply target, attachments, or stickers update the existing copies in every target channel. If an edit changes the number of chunks, surplus copies are deleted and new chunks are sent.
- If a delivered copy was deleted out from under the bot, editing the source message recreates the missing chunk and re-sends the remaining chunks from that point, keeping chunk order aligned.
- A copy is untracked only after its remote deletion succeeds or Discord confirms the message is gone. Transient delete failures keep the row tracked so a later edit or delete can retry; failed deletions leave the message visible.
- **Deletes** remove every copy produced by the deleted source message. Deleting a delivered copy on its own does not cascade to the source or to sibling copies.
- **Bulk deletes** clean up each deleted message the same way.
- **Unbinding**, **group deletion**, and **deleting a bound channel** remove the binding, webhook, and copy tracking, but they intentionally do **not** delete messages already delivered to channel history. Those messages stay visible, and future edits/deletes of the source no longer propagate to them.

## Ignored messages and loop prevention

The bot ignores:

- bot messages and webhook messages, including its own copies (this prevents translation loops);
- direct messages;
- thread messages;
- system messages and message types other than **Default** and **Reply**;
- messages with no text, attachments, or stickers.

Thread messages are never synced, and replies inside threads are not propagated.

## Failures

Each target is synced independently. If one target fails, the error is logged and a ⚠️ notice is posted in the source channel; the other targets continue.

- Only Discord error **10015 (Unknown Webhook)** refreshes the stored webhook and retries the operation once. Other errors do not replace the webhook.
- **10008 (Unknown Message)** during an edit triggers the chunk-region rebuild described above. **10003 (Unknown Channel)** and bare 404s are treated as gone during cleanup and deletion.
- If the provider drops a `{token:N}` placeholder or emits an unknown placeholder index, token restoration fails and that target is reported as failed rather than silently losing content.
- After a delete, tracking is removed only when remote deletion succeeds or the message/channel is confirmed gone. Transient failures keep the rows for a later retry.
- There is no offline or guild-removal reconciliation: events missed while the bot was down, or changes after removal from a guild, are not backfilled.

## `/sync list`

`/sync list` renders groups and their channel languages within Discord's embed limits. When there are too many groups or too much text, it truncates with ellipses — and an “and N more groups” note when space allows — instead of failing.

## Limitations

- No thread-message sync.
- No backfill: messages sent while the bot was offline are not synced.
- Synced channels are visible to all members; there is no per-language channel hiding.
- Spoiler tags are lost on linked attachments.
- Lottie stickers are skipped: their CDN endpoint serves JSON, and webhooks cannot send sticker messages directly.
- Voice messages are linked, not transcribed.
- Reactions are not synced.
- Unbinding a channel or deleting a group/channel does not remove already-delivered messages from history; they stop receiving future edits and deletes.
- No reconciliation after the bot was offline or removed from a guild.
- Provider output that drops a placeholder or emits an unknown placeholder index fails that target.
- After switching `TRANSLATOR_PROVIDER`, languages supported by both providers keep working; a channel bound to a language the new provider does not support must be rebound.

For provider behavior and credentials, see [Translation providers](translation-providers.md). For internals, see [Architecture](architecture.md).
