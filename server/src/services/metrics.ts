import type { DB } from "../db/index.js";
import { detectAnomalies, percentile } from "../lib/anomaly.js";

export const BUCKET_MS = 15 * 60_000;
export const WINDOW_MS = 24 * 60 * 60_000;

export function overview(db: DB, ownerId: string, now = Date.now()) {
  // Align buckets to wall-clock quarter hours so the chart doesn't shift every second.
  const end = Math.floor(now / BUCKET_MS) * BUCKET_MS + BUCKET_MS;
  const start = end - WINDOW_MS;
  const bucketCount = WINDOW_MS / BUCKET_MS;

  const rows = db
    .prepare(
      `SELECT CAST((e.received_at - @start) / @bucket AS INTEGER) AS b, COUNT(*) AS total, SUM(e.verified = 0) AS rejected
       FROM events e JOIN sources s ON s.id = e.source_id
       WHERE s.owner_id = @owner AND e.received_at >= @start
       GROUP BY b`,
    )
    .all({ owner: ownerId, start, bucket: BUCKET_MS }) as Array<{ b: number; total: number; rejected: number }>;

  const totals = new Array<number>(bucketCount).fill(0);
  const rejected = new Array<number>(bucketCount).fill(0);
  for (const r of rows) {
    if (r.b >= 0 && r.b < bucketCount) {
      totals[r.b] = r.total;
      rejected[r.b] = r.rejected;
    }
  }
  const scored = detectAnomalies(totals);
  // The current bucket is still filling up, so never flag it as a drop.
  const series = totals.map((total, i) => ({
    t: start + i * BUCKET_MS,
    total,
    rejected: rejected[i] ?? 0,
    expected: Math.round((scored[i]?.expected ?? 0) * 10) / 10,
    anomaly: Boolean(scored[i]?.anomaly) && !(i === bucketCount - 1 && (scored[i]?.zScore ?? 0) < 0),
  }));

  const byStatus = db
    .prepare(
      `SELECT d.status, COUNT(*) AS n FROM deliveries d
       JOIN destinations ds ON ds.id = d.destination_id JOIN sources s ON s.id = ds.source_id
       WHERE s.owner_id = ? AND d.created_at >= ?
       GROUP BY d.status`,
    )
    .all(ownerId, now - WINDOW_MS) as Array<{ status: string; n: number }>;
  const status: Record<string, number> = { pending: 0, delivering: 0, succeeded: 0, dead: 0, filtered: 0 };
  for (const r of byStatus) status[r.status] = r.n;

  const durations = (
    db
      .prepare(
        `SELECT a.duration_ms AS ms FROM attempts a
         JOIN deliveries d ON d.id = a.delivery_id JOIN destinations ds ON ds.id = d.destination_id
         JOIN sources s ON s.id = ds.source_id
         WHERE s.owner_id = ? AND a.started_at >= ? AND a.status_code BETWEEN 200 AND 299
         ORDER BY a.duration_ms`,
      )
      .all(ownerId, now - WINDOW_MS) as Array<{ ms: number }>
  ).map((r) => r.ms);

  const counts = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM deliveries d JOIN destinations ds ON ds.id = d.destination_id JOIN sources s ON s.id = ds.source_id
            WHERE s.owner_id = @owner AND d.status = 'dead') AS dead_total,
         (SELECT COUNT(*) FROM deliveries d JOIN destinations ds ON ds.id = d.destination_id JOIN sources s ON s.id = ds.source_id
            WHERE s.owner_id = @owner AND d.status IN ('pending','delivering')) AS backlog,
         (SELECT COUNT(*) FROM attempts a JOIN deliveries d ON d.id = a.delivery_id JOIN destinations ds ON ds.id = d.destination_id
            JOIN sources s ON s.id = ds.source_id WHERE s.owner_id = @owner AND a.started_at >= @since) AS attempts_24h`,
    )
    .get({ owner: ownerId, since: now - WINDOW_MS }) as { dead_total: number; backlog: number; attempts_24h: number };

  const destinations = db
    .prepare(
      `SELECT ds.id, ds.name, ds.url, ds.enabled, ds.consecutive_failures, ds.circuit_open_until, s.id AS source_id, s.name AS source_name,
         SUM(d.status = 'succeeded') AS succeeded, SUM(d.status = 'dead') AS dead,
         SUM(d.status IN ('pending','delivering')) AS backlog
       FROM destinations ds JOIN sources s ON s.id = ds.source_id
       LEFT JOIN deliveries d ON d.destination_id = ds.id AND d.created_at >= @since
       WHERE s.owner_id = @owner
       GROUP BY ds.id ORDER BY s.name, ds.name`,
    )
    .all({ owner: ownerId, since: now - WINDOW_MS }) as Array<{
    id: string;
    name: string;
    url: string;
    enabled: number;
    consecutive_failures: number;
    circuit_open_until: number | null;
    source_id: string;
    source_name: string;
    succeeded: number | null;
    dead: number | null;
    backlog: number | null;
  }>;

  const finished = (status.succeeded ?? 0) + (status.dead ?? 0);
  const totalEvents = totals.reduce((a, b) => a + b, 0);
  return {
    window: { start, end, bucket_ms: BUCKET_MS },
    events: {
      total: totalEvents,
      rejected: rejected.reduce((a, b) => a + b, 0),
      anomalies: series.filter((s) => s.anomaly).length,
    },
    deliveries: {
      ...status,
      success_rate: finished === 0 ? null : (status.succeeded ?? 0) / finished,
      dead_total: counts.dead_total,
      backlog: counts.backlog,
      attempts: counts.attempts_24h,
    },
    latency_ms: { p50: percentile(durations, 50), p95: percentile(durations, 95), p99: percentile(durations, 99) },
    series,
    destinations: destinations.map((d) => {
      const done = (d.succeeded ?? 0) + (d.dead ?? 0);
      return {
        id: d.id,
        name: d.name,
        url: d.url,
        source_id: d.source_id,
        source_name: d.source_name,
        enabled: d.enabled === 1,
        circuit: d.circuit_open_until && d.circuit_open_until > now ? "open" : d.consecutive_failures > 0 ? "degraded" : "closed",
        circuit_open_until: d.circuit_open_until && d.circuit_open_until > now ? d.circuit_open_until : null,
        consecutive_failures: d.consecutive_failures,
        success_rate: done === 0 ? null : (d.succeeded ?? 0) / done,
        backlog: d.backlog ?? 0,
      };
    }),
  };
}
