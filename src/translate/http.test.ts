import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchWithRetry } from '@/translate/http.js';

const fetchMock = vi.fn<typeof fetch>();
const init: RequestInit = { method: 'POST', body: 'payload' };
const options = { label: 'Test Provider', fallbackBackoffMs: 0 };

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchWithRetry', () => {
  it('returns a successful response without retrying', async () => {
    const response = new Response('ok', { status: 200 });
    fetchMock.mockResolvedValueOnce(response);

    await expect(fetchWithRetry('https://example.test', init, options)).resolves.toBe(
      response,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not retry a non-retryable response', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 400 }));

    await expect(fetchWithRetry('https://example.test', init, options)).rejects.toThrow(
      'Test Provider request failed (HTTP 400)',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries a network rejection with the same budget and wraps the final failure', async () => {
    fetchMock.mockRejectedValue(new Error('connection refused'));

    await expect(fetchWithRetry('https://example.test', init, options)).rejects.toThrow(
      'Test Provider request failed: connection refused',
    );
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('retries a timeout-shaped rejection and recovers', async () => {
    fetchMock
      .mockRejectedValueOnce(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));

    await expect(
      fetchWithRetry('https://example.test', init, options),
    ).resolves.toBeInstanceOf(Response);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('sets a per-attempt abort signal on the request', async () => {
    fetchMock.mockResolvedValueOnce(new Response('ok', { status: 200 }));

    await fetchWithRetry('https://example.test', init, options);

    const passedInit = fetchMock.mock.calls[0]![1];
    expect(passedInit?.signal).toBeInstanceOf(AbortSignal);
    expect(passedInit?.signal?.aborted).toBe(false);
  });

  it('keeps a caller-provided signal instead of creating a timeout signal', async () => {
    fetchMock.mockResolvedValueOnce(new Response('ok', { status: 200 }));
    const controller = new AbortController();

    await fetchWithRetry(
      'https://example.test',
      { ...init, signal: controller.signal },
      options,
    );

    expect(fetchMock.mock.calls[0]![1]?.signal).toBe(controller.signal);
  });

  it('aborts and retries when the injected request timeout elapses', async () => {
    fetchMock.mockImplementation(
      (_url, requestInit) =>
        new Promise<Response>((_resolve, reject) => {
          requestInit?.signal?.addEventListener('abort', () =>
            reject(requestInit.signal?.reason),
          );
        }),
    );

    await expect(
      fetchWithRetry('https://example.test', init, { ...options, timeoutMs: 5 }),
    ).rejects.toThrow(/Test Provider request failed: .*timeout/);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
