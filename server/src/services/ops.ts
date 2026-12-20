import type { DB } from "../db/index.js";
import { matchesFilter, type FilterRule } from "../lib/filter.js";
import { newId } from "../lib/ids.js";
import type { DestinationRow, EventRow } from "../types.js";
import { parseJson } from "./ingest.js";

/**
 * Replay an event. With explicit destination ids the filters are bypassed (the operator chose them);
 * otherwise the event is re-routed through every destination's current filter.
 * Replays create new delivery rows so the original history is preserved.
 */
export function replayEvent(db: DB, event: EventRow, destinationIds?: string[], now = Date.now()): string[] {
  const all = db.prepare("SELECT * FROM destinations WHERE source_id = ?").all(event.source_id) as DestinationRow[];
  const explicit = destinationIds && destinationIds.length > 0;
  const chosen = explicit ? all.filter((d) => destinationIds.includes(d.id)) : all;
  const ctx = { body: parseJson(event.body), headers: JSON.parse(event.headers_json) as Record<string, unknown> };
  const created: string[] = [];
  const insert = db.prepare(
    `INSERT INTO deliveries (id, event_id, destination_id, status, attempt_count, next_attempt_at, created_at, updated_at)
     VALUES (?, ?, ?, 'pending', 0, ?, ?, ?)`,
  );
  db.transaction(() => {
    for (const d of chosen) {
      if (!explicit && !matchesFilter(JSON.parse(d.filter_json) as FilterRule[], ctx)) continue;
      const id = newId("dlv", now);
      insert.run(id, event.id, d.id, now, now, now);
      created.push(id);
    }
  })();
  return created;
}

/** Move dead deliveries back onto the queue with a fresh retry budget. Attempt history is kept. */
export function retryDeliveries(db: DB, ownerId: string, ids: string[] | "all-dead", now = Date.now()): number {
  const scope =
    ids === "all-dead"
      ? { sql: "", params: [] as string[] }
      : { sql: `AND d.id IN (${ids.map(() => "?").join(",")})`, params: ids };
  if (ids !== "all-dead" && ids.length === 0) return 0;
  const res = db
    .prepare(
      `UPDATE deliveries SET status = 'pending', attempt_count = 0, next_attempt_at = ?, completed_at = NULL, updated_at = ?
       WHERE id IN (
         SELECT d.id FROM deliveries d
         JOIN destinations ds ON ds.id = d.destination_id JOIN sources s ON s.id = ds.source_id
         WHERE s.owner_id = ? AND d.status = 'dead' ${scope.sql}
       )`,
    )
    .run(now, now, ownerId, ...scope.params);
  return res.changes;
}
