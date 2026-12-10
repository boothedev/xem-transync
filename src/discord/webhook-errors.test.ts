import { describe, expect, it } from 'vitest';
import {
  isBenignWebhookCleanupError,
  isGoneError,
  isUnknownChannelError,
  isUnknownMessageError,
  isUnknownWebhookError,
} from '@/discord/webhook-errors.js';

describe('webhook error predicates', () => {
  it('classifies unknown webhook separately from unknown message and channel', () => {
    const webhook = { code: 10_015, status: 404 };
    const message = { code: 10_008, status: 404 };
    const channel = { code: 10_003, status: 404 };

    expect(isUnknownWebhookError(webhook)).toBe(true);
    expect(isUnknownWebhookError(message)).toBe(false);
    expect(isUnknownMessageError(message)).toBe(true);
    expect(isUnknownMessageError(webhook)).toBe(false);
    expect(isUnknownChannelError(channel)).toBe(true);
    expect(isUnknownChannelError(message)).toBe(false);
  });

  it('does not treat any 404 as an unknown webhook', () => {
    expect(isUnknownWebhookError({ status: 404 })).toBe(false);
    expect(isUnknownMessageError({ status: 404 })).toBe(false);
    expect(isGoneError({ status: 404 })).toBe(true);
  });

  it('treats only missing messages/channels or a bare 404 as gone', () => {
    expect(isGoneError({ code: 10_008 })).toBe(true);
    expect(isGoneError({ code: 10_003 })).toBe(true);
    expect(isGoneError({ status: 404 })).toBe(true);
    expect(isGoneError({ code: 10_015, status: 404 })).toBe(false);
    expect(isGoneError({ code: 50_013, status: 403 })).toBe(false);
    expect(isGoneError(new Error('boom'))).toBe(false);
    expect(isGoneError(null)).toBe(false);
  });

  it('treats cleanup 404/10015 errors as benign but not permission failures', () => {
    expect(isBenignWebhookCleanupError({ code: 10_015 })).toBe(true);
    expect(isBenignWebhookCleanupError({ code: 10_003 })).toBe(true);
    expect(isBenignWebhookCleanupError({ status: 404 })).toBe(true);
    expect(isBenignWebhookCleanupError({ code: 50_013, status: 403 })).toBe(false);
  });
});
