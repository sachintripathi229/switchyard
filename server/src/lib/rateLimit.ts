/**
 * In-memory token bucket keyed by an arbitrary string.
 * Refills continuously at `perMinute / 60` tokens per second up to a burst of `perMinute`.
 */
export class TokenBuckets {
  private buckets = new Map<string, { tokens: number; updated: number }>();

  constructor(private readonly maxKeys = 10_000) {}

  take(key: string, perMinute: number, now = Date.now()): { allowed: boolean; retryAfterMs: number } {
    const capacity = Math.max(1, perMinute);
    const ratePerMs = capacity / 60_000;
    let b = this.buckets.get(key);
    if (!b) {
      if (this.buckets.size >= this.maxKeys) this.evict(now);
      b = { tokens: capacity, updated: now };
      this.buckets.set(key, b);
    }
    b.tokens = Math.min(capacity, b.tokens + (now - b.updated) * ratePerMs);
    b.updated = now;
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return { allowed: true, retryAfterMs: 0 };
    }
    return { allowed: false, retryAfterMs: Math.ceil((1 - b.tokens) / ratePerMs) };
  }

  private evict(now: number) {
    for (const [k, v] of this.buckets) if (now - v.updated > 60_000) this.buckets.delete(k);
    if (this.buckets.size >= this.maxKeys) this.buckets.clear();
  }
}
