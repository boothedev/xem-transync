const MAX_RETRIES = 3;
const FALLBACK_BACKOFF_MS = 2_000;
const DEFAULT_TIMEOUT_MS = 15_000;

export interface FetchWithRetryOptions {
  /** Provider label used to prefix error messages, e.g. "Google Translate". */
  label: string;
  /** Per-attempt request timeout in milliseconds (default 15s). */
  timeoutMs?: number;
  /** Backoff used when a response carries no usable Retry-After. */
  fallbackBackoffMs?: number;
}

function retryDelayMs(response: Response, fallbackMs: number): number {
  const header = response.headers.get('retry-after');
  if (header !== null) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
  }
  return fallbackMs;
}

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/**
 * POSTs `init` to `url`, retrying 429 and 5xx responses with Retry-After (or a
 * fallback backoff), and retrying network errors and per-attempt timeouts. Each
 * attempt is aborted after `timeoutMs` unless the caller supplied a signal.
 * Throws a provider-labelled error for non-retryable responses and once the
 * retry budget is exhausted.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  options: FetchWithRetryOptions,
): Promise<Response> {
  const fallbackBackoffMs = options.fallbackBackoffMs ?? FALLBACK_BACKOFF_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    let response: Response;
    try {
      const signal = init.signal ?? AbortSignal.timeout(timeoutMs);
      response = await fetch(url, { ...init, signal });
    } catch (error) {
      if (attempt === MAX_RETRIES) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`${options.label} request failed: ${message}`);
      }
      await delay(fallbackBackoffMs);
      continue;
    }

    if (response.ok) return response;

    if (response.status === 429 || response.status >= 500) {
      if (attempt === MAX_RETRIES) {
        throw new Error(
          `${options.label} request failed after ${MAX_RETRIES} retries (HTTP ${response.status})`,
        );
      }
      await delay(retryDelayMs(response, fallbackBackoffMs));
      continue;
    }

    throw new Error(`${options.label} request failed (HTTP ${response.status})`);
  }

  // Unreachable: the loop either returns or throws on its final attempt.
  throw new Error(`${options.label} request failed`);
}
