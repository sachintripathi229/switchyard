export interface AnomalyPoint {
  value: number;
  expected: number;
  zScore: number;
  anomaly: boolean;
}

/**
 * Streaming anomaly detection with an exponentially weighted moving mean and variance.
 * Each point is scored against the statistics of the points *before* it, so a spike cannot hide itself.
 * O(1) memory per series, which is why it is a common choice for live traffic monitoring.
 */
export function detectAnomalies(
  series: number[],
  { alpha = 0.3, threshold = 3, warmup = 8, minDeviation = 5 } = {},
): AnomalyPoint[] {
  let mean = series[0] ?? 0;
  let variance = 0;
  return series.map((value, i) => {
    const std = Math.sqrt(variance);
    // Floor the standard deviation (Poisson-style sqrt(mean), at least 1) so quiet, flat traffic doesn't flag every small blip.
    const effectiveStd = Math.max(std, Math.sqrt(Math.max(mean, 1)));
    const zScore = i === 0 ? 0 : (value - mean) / effectiveStd;
    const anomaly = i >= warmup && Math.abs(zScore) >= threshold && Math.abs(value - mean) >= minDeviation;
    const point = { value, expected: mean, zScore, anomaly };
    const diff = value - mean;
    const incr = alpha * diff;
    mean += incr;
    variance = (1 - alpha) * (variance + diff * incr);
    return point;
  });
}

export function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? null;
}
