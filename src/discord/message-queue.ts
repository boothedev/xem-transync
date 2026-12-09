export type EnqueueTask = <T>(key: string, task: () => Promise<T>) => Promise<T>;

/**
 * Serializes tasks that share a key. Messages use their id, so an update or
 * delete always runs after an in-flight create for the same message, and
 * updates run in event order.
 */
export function createKeyedQueue(): EnqueueTask {
  const tails = new Map<string, Promise<unknown>>();

  return <T>(key: string, task: () => Promise<T>): Promise<T> => {
    const previous = tails.get(key) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    tails.set(key, run);

    void run
      .finally(() => {
        if (tails.get(key) === run) tails.delete(key);
      })
      .catch(() => undefined);

    return run;
  };
}
