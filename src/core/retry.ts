/** HTTP statuses that are safe to retry for every method, including POST. */
export const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([408, 429, 500, 502, 503, 504]);

/** A `Retry-After` hint longer than this is treated as "do not retry now". */
export const MAX_RETRY_AFTER_MS = 60_000;

/**
 * Parses `retry-after-ms` (milliseconds) or `Retry-After` (delta-seconds or HTTP-date).
 * Returns `undefined` when absent or unparseable.
 */
export function parseRetryAfter(headers: Headers, now: number = Date.now()): number | undefined {
  const ms = headers.get("retry-after-ms");
  if (ms !== null && ms.trim() !== "") {
    const value = Number(ms);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  const raw = headers.get("retry-after");
  if (raw === null || raw.trim() === "") return undefined;
  const trimmed = raw.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - now);
}

export interface BackoffConfig {
  initialDelayMs: number;
  maxDelayMs: number;
}

/** Exponential backoff with up to 25% downward jitter. `attempt` is zero-based. */
export function computeBackoff(attempt: number, config: BackoffConfig, random: () => number = Math.random): number {
  const base = Math.min(config.initialDelayMs * 2 ** attempt, config.maxDelayMs);
  return Math.max(0, base * (1 - random() * 0.25));
}
