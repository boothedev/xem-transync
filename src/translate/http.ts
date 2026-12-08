const MAX_RETRIES = 3;
const FALLBACK_BACKOFF_MS = 2_000;

export interface FetchWithRetryOptions {
  /** Provider label used to prefix error messages, e.g. "Google Translate". */
  label: string;
}

function retryDelayMs(response: Response): number {
  const header = response.headers.get('retry-after');
  if (header !== null) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
  }
  return FALLBACK_BACKOFF_MS;
}

/**
 * POSTs `init` to `url`, retrying 429 and 5xx responses with Retry-After (or a
 * 2s fallback). Throws a provider-labelled error for non-retryable responses and
 * once the retry budget is exhausted.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  options: FetchWithRetryOptions,
): Promise<Response> {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    const response = await fetch(url, init);

    if (response.ok) return response;

    if (response.status === 429 || response.status >= 500) {
      if (attempt === MAX_RETRIES) {
        throw new Error(
          `${options.label} request failed after ${MAX_RETRIES} retries (HTTP ${response.status})`,
        );
      }
      await new Promise<void>((resolve) => setTimeout(resolve, retryDelayMs(response)));
      continue;
    }

    throw new Error(`${options.label} request failed (HTTP ${response.status})`);
  }

  // Unreachable: the loop either returns or throws on its final attempt.
  throw new Error(`${options.label} request failed`);
}
