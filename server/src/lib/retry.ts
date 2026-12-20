export interface BackoffOptions {
  baseMs: number;
  capMs: number;
  random?: () => number;
}

/**
 * Exponential backoff with "full jitter" (AWS Architecture Blog): sleep = random(0, min(cap, base * 2^(n-1))).
 * Full jitter spreads retries from many failed deliveries so a recovering endpoint is not hit by a synchronized wave.
 */
export function backoffDelay(attempt: number, { baseMs, capMs, random = Math.random }: BackoffOptions): number {
  const exp = Math.min(capMs, baseMs * 2 ** Math.max(0, attempt - 1));
  // Keep a small floor so a retry is never scheduled for "right now".
  return Math.max(Math.round(baseMs / 4), Math.round(random() * exp));
}

export type Outcome =
  | { kind: "success" }
  | { kind: "retry"; reason: string }
  | { kind: "permanent"; reason: string };

/** 2xx succeeds; timeouts, network errors, 5xx, 408, 409, 425, 429 are retried; other 4xx are permanent. */
export function classifyResponse(status: number | null, error?: string): Outcome {
  if (status === null) return { kind: "retry", reason: error ?? "Network error" };
  if (status >= 200 && status < 300) return { kind: "success" };
  if (status >= 500 || [408, 409, 425, 429].includes(status)) return { kind: "retry", reason: `HTTP ${status}` };
  return { kind: "permanent", reason: `HTTP ${status} (not retryable)` };
}

/** Parse a Retry-After header (seconds or HTTP date) into milliseconds, if present and sane. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | null {
  if (!value) return null;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs >= 0) return secs * 1000;
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, date - now);
  return null;
}
