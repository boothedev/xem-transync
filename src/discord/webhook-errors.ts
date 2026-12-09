/** Discord error codes that are meaningful for webhook message operations. */
const UNKNOWN_WEBHOOK = 10_015;
const UNKNOWN_MESSAGE = 10_008;
const UNKNOWN_CHANNEL = 10_003;

interface DiscordErrorFields {
  code?: unknown;
  status?: unknown;
}

function fields(error: unknown): DiscordErrorFields {
  if (typeof error !== 'object' || error === null) return {};
  const { code, status } = error as DiscordErrorFields;
  return { code, status };
}

/** True only for "Unknown Webhook" (10015); this is the only error that warrants replacing the stored webhook. */
export function isUnknownWebhookError(error: unknown): boolean {
  return fields(error).code === UNKNOWN_WEBHOOK;
}

/** True for "Unknown Message" (10008), e.g. a delivered copy was deleted out from under us. */
export function isUnknownMessageError(error: unknown): boolean {
  return fields(error).code === UNKNOWN_MESSAGE;
}

/** True for "Unknown Channel" (10003), e.g. cleanup after the target channel disappeared. */
export function isUnknownChannelError(error: unknown): boolean {
  return fields(error).code === UNKNOWN_CHANNEL;
}

/**
 * True when the remote message/channel is confirmed gone. A bare 404 is treated
 * as gone as well, but an explicit 10015 is not: the webhook is gone even though
 * the message it created may still exist.
 */
export function isGoneError(error: unknown): boolean {
  const { code, status } = fields(error);
  if (code === UNKNOWN_MESSAGE || code === UNKNOWN_CHANNEL) return true;
  if (code === UNKNOWN_WEBHOOK) return false;
  return status === 404;
}

/** Errors that make best-effort channel webhook cleanup a no-op. */
export function isBenignWebhookCleanupError(error: unknown): boolean {
  return isGoneError(error) || isUnknownWebhookError(error);
}
