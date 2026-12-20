import type { DB } from "../db/index.js";
import { matchesFilter, type FilterRule } from "../lib/filter.js";
import { newId } from "../lib/ids.js";
import { verifySignature, type Headers } from "../lib/signatures.js";
import type { DestinationRow, EventRow, SourceRow } from "../types.js";
import { publish } from "./feed.js";

const REDACTED_HEADERS = new Set(["authorization", "cookie", "proxy-authorization"]);

export interface IngestInput {
  source: SourceRow;
  method: string;
  headers: Headers;
  rawBody: Buffer;
  ip: string | null;
  now?: number;
}

export type IngestResult =
  | { status: "accepted"; eventId: string; deliveries: number; filtered: number }
  | { status: "duplicate"; eventId: string }
  | { status: "rejected"; eventId: string; reason: string };

export function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

export function eventSummary(e: Pick<EventRow, "id" | "source_id" | "received_at" | "verified" | "verification_error" | "size_bytes" | "content_type" | "body">, sourceName?: string) {
  const json = parseJson(e.body) as Record<string, unknown> | undefined;
  const type = json && typeof json === "object" ? (json.type ?? json.event ?? json.action) : undefined;
  return {
    id: e.id,
    source_id: e.source_id,
    source_name: sourceName,
    received_at: e.received_at,
    verified: e.verified === 1,
    verification_error: e.verification_error,
    size_bytes: e.size_bytes,
    content_type: e.content_type,
    event_type: typeof type === "string" ? type : null,
  };
}

/** Persist an inbound webhook and fan it out to the source's destinations in one transaction. */
export function ingestEvent(db: DB, input: IngestInput): IngestResult {
  const now = input.now ?? Date.now();
  const { source } = input;
  const verification = verifySignature({
    method: source.verification,
    secret: source.signing_secret,
    headers: input.headers,
    rawBody: input.rawBody,
    signatureHeader: source.signature_header,
    now,
  });

  const idempotencyKey = source.idempotency_header ? (input.headers[source.idempotency_header.toLowerCase()] ?? null) : null;
  if (idempotencyKey && verification.ok) {
    const existing = db
      .prepare("SELECT id FROM events WHERE source_id = ? AND idempotency_key = ?")
      .get(source.id, idempotencyKey) as { id: string } | undefined;
    if (existing) return { status: "duplicate", eventId: existing.id };
  }

  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.headers)) {
    if (v !== undefined) headers[k] = REDACTED_HEADERS.has(k) ? "[redacted]" : v;
  }
  const body = input.rawBody.toString("utf8");
  const event: EventRow = {
    id: newId("evt", now),
    source_id: source.id,
    received_at: now,
    method: input.method,
    headers_json: JSON.stringify(headers),
    body,
    content_type: input.headers["content-type"] ?? null,
    size_bytes: input.rawBody.length,
    source_ip: input.ip,
    verified: verification.ok ? 1 : 0,
    verification_error: verification.ok ? null : verification.reason,
    // Rejected events never claim the idempotency key, so a correctly signed retry still gets through.
    idempotency_key: verification.ok ? idempotencyKey : null,
  };

  let deliveries = 0;
  let filtered = 0;
  const run = db.transaction(() => {
    db.prepare(
      `INSERT INTO events (id, source_id, received_at, method, headers_json, body, content_type, size_bytes, source_ip, verified, verification_error, idempotency_key)
       VALUES (@id, @source_id, @received_at, @method, @headers_json, @body, @content_type, @size_bytes, @source_ip, @verified, @verification_error, @idempotency_key)`,
    ).run(event);
    publish(db, source.owner_id, "event.received", eventSummary(event, source.name), now);
    if (!verification.ok) return;

    const destinations = db.prepare("SELECT * FROM destinations WHERE source_id = ?").all(source.id) as DestinationRow[];
    const ctx = { body: parseJson(body), headers };
    const insert = db.prepare(
      `INSERT INTO deliveries (id, event_id, destination_id, status, attempt_count, next_attempt_at, created_at, updated_at, completed_at)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`,
    );
    for (const d of destinations) {
      const rules = JSON.parse(d.filter_json) as FilterRule[];
      if (matchesFilter(rules, ctx)) {
        insert.run(newId("dlv", now), event.id, d.id, "pending", now, now, now, null);
        deliveries++;
      } else {
        insert.run(newId("dlv", now), event.id, d.id, "filtered", null, now, now, now);
        filtered++;
      }
    }
  });

  try {
    run();
  } catch (err) {
    // Two concurrent requests with the same idempotency key: the unique index makes the loser a duplicate.
    if (idempotencyKey && err instanceof Error && /UNIQUE constraint failed: events/.test(err.message)) {
      const existing = db
        .prepare("SELECT id FROM events WHERE source_id = ? AND idempotency_key = ?")
        .get(source.id, idempotencyKey) as { id: string };
      return { status: "duplicate", eventId: existing.id };
    }
    throw err;
  }

  if (!verification.ok) return { status: "rejected", eventId: event.id, reason: verification.reason };
  return { status: "accepted", eventId: event.id, deliveries, filtered };
}
