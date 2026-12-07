import { describe, expect, it } from 'vitest';
import { isUnknownWebhookError, sanitizeUsername, WEBHOOK_NAME } from './webhooks.js';

describe('webhook helpers', () => {
  it('replaces forbidden clyde/discord substrings case-insensitively', () => {
    expect(sanitizeUsername('Clyde')).toBe('•');
    expect(sanitizeUsername('DISCORD fan')).toBe('• fan');
    expect(sanitizeUsername('clYde disCord')).toBe('• •');
    expect(sanitizeUsername('xem bot')).toBe('xem bot');
  });

  it('recognizes unknown-webhook failures', () => {
    expect(isUnknownWebhookError({ code: 10_015 })).toBe(true);
    expect(isUnknownWebhookError({ status: 404 })).toBe(true);
    expect(isUnknownWebhookError({ code: 50_013, status: 403 })).toBe(false);
    expect(isUnknownWebhookError(new Error('boom'))).toBe(false);
    expect(isUnknownWebhookError(null)).toBe(false);
  });

  it('uses the documented webhook name', () => {
    expect(WEBHOOK_NAME).toBe('Xem Translator');
  });
});
