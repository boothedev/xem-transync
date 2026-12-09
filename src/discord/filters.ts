import { MessageType, type Message, type PartialMessage } from 'discord.js';

/** True for messages that must never be synced (loop prevention and unsupported event types). */
export function isIgnored(message: Message): boolean {
  return (
    message.guild === null ||
    message.author.bot ||
    message.webhookId !== null ||
    message.channel.isThread() ||
    message.system ||
    (message.type !== MessageType.Default && message.type !== MessageType.Reply) ||
    (message.content === '' && message.attachments.size === 0 && message.stickers.size === 0)
  );
}

/**
 * True when an edit actually changes something the sync pipeline consumes.
 * Embed-only updates (link unfurls, suppressed embeds) must not trigger a new
 * provider call or webhook edits.
 */
export function hasSyncedChanges(
  oldMessage: Message | PartialMessage,
  newMessage: Message,
): boolean {
  if (oldMessage.partial) return true;
  const old = oldMessage as Message;

  if (old.content !== newMessage.content) return true;
  if ((old.reference?.messageId ?? null) !== (newMessage.reference?.messageId ?? null)) {
    return true;
  }

  // Signed CDN query parameters may be refreshed on an unrelated update; keep
  // the stable id/path but ignore the signature.
  const attachmentKeys = (message: Message): string[] =>
    [...message.attachments.values()].map(
      (attachment) => `${attachment.id}:${attachment.url.split('?')[0]}`,
    );
  const oldAttachments = attachmentKeys(old);
  const newAttachments = attachmentKeys(newMessage);
  if (
    oldAttachments.length !== newAttachments.length ||
    oldAttachments.some((key, index) => key !== newAttachments[index])
  ) {
    return true;
  }

  const oldStickers = [...old.stickers.values()].map((sticker) => sticker.id);
  const newStickers = [...newMessage.stickers.values()].map((sticker) => sticker.id);
  return (
    oldStickers.length !== newStickers.length ||
    oldStickers.some((id, index) => id !== newStickers[index])
  );
}
