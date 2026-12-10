import { describe, expect, it } from 'vitest';
import { createKeyedQueue } from '@/discord/message-queue.js';

/** ES2022's lib does not expose Promise.withResolvers. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolver) => {
    resolve = resolver;
  });
  return { promise, resolve };
}

describe('createKeyedQueue', () => {
  it('runs tasks with the same key in order and allows other keys independently', async () => {
    const enqueue = createKeyedQueue();
    const events: string[] = [];
    const gate = deferred<void>();

    const first = enqueue('message-1', async () => {
      events.push('first-start');
      await gate.promise;
      events.push('first-end');
    });
    const second = enqueue('message-1', async () => {
      events.push('second');
    });
    const other = enqueue('message-2', async () => {
      events.push('other');
    });

    await other;
    expect(events).toEqual(['first-start', 'other']);
    expect(events).not.toContain('second');

    gate.resolve();
    await Promise.all([first, second]);
    expect(events).toEqual(['first-start', 'other', 'first-end', 'second']);
  });

  it('continues the chain after a rejected task', async () => {
    const enqueue = createKeyedQueue();
    const events: string[] = [];

    const failed = enqueue('message-1', async () => {
      throw new Error('boom');
    });
    const next = enqueue('message-1', async () => {
      events.push('next');
    });

    await expect(failed).rejects.toThrow('boom');
    await next;
    expect(events).toEqual(['next']);
  });
});
