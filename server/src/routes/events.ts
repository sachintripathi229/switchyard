import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { currentUser } from "../app.js";
import type { DB } from "../db/index.js";
import { badRequest, notFound } from "../lib/errors.js";
import { eventSummary } from "../services/ingest.js";
import { overview } from "../services/metrics.js";
import { replayEvent, retryDeliveries } from "../services/ops.js";
import type { AttemptRow, DeliveryRow, EventRow } from "../types.js";

const idParam = z.object({ id: z.string().min(1).max(64) });

function getOwnedEvent(db: DB, id: string, ownerId: string): EventRow & { source_name: string } {
  const e = db
    .prepare("SELECT e.*, s.name AS source_name FROM events e JOIN sources s ON s.id = e.source_id WHERE e.id = ? AND s.owner_id = ?")
    .get(id, ownerId) as (EventRow & { source_name: string }) | undefined;
  if (!e) throw notFound("Event");
  return e;
}

/** Cursor = "<received_at>:<id>"; keyset pagination stays fast at any depth, unlike OFFSET. */
function parseCursor(cursor: string | undefined): { t: number; id: string } | null {
  if (!cursor) return null;
  const [t, id] = cursor.split(":");
  if (!t || !id || !Number.isFinite(Number(t))) throw badRequest("Invalid cursor");
  return { t: Number(t), id };
}

export async function eventRoutes(app: FastifyInstance) {
  const { db, hub } = app.ctx;

  app.get("/api/events", async (req) => {
    const user = currentUser(req);
    const q = z
      .object({
        source_id: z.string().max(64).optional(),
        status: z.enum(["all", "rejected", "failing", "pending", "delivered"]).default("all"),
        search: z.string().trim().max(100).optional(),
        cursor: z.string().max(100).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(40),
      })
      .parse(req.query);
    const where = ["s.owner_id = @owner"];
    const params: Record<string, unknown> = { owner: user.id, limit: q.limit + 1 };
    if (q.source_id) {
      where.push("e.source_id = @source");
      params.source = q.source_id;
    }
    if (q.status === "rejected") where.push("e.verified = 0");
    if (q.status === "failing") where.push("EXISTS (SELECT 1 FROM deliveries d WHERE d.event_id = e.id AND d.status = 'dead')");
    if (q.status === "pending")
      where.push("EXISTS (SELECT 1 FROM deliveries d WHERE d.event_id = e.id AND d.status IN ('pending','delivering'))");
    if (q.status === "delivered")
      where.push(
        "e.verified = 1 AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.event_id = e.id AND d.status NOT IN ('succeeded','filtered'))",
      );
    if (q.search) {
      where.push("(e.id = @exact OR e.body LIKE @like ESCAPE '\\')");
      params.exact = q.search;
      params.like = `%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    }
    const cursor = parseCursor(q.cursor);
    if (cursor) {
      where.push("(e.received_at < @ct OR (e.received_at = @ct AND e.id < @cid))");
      params.ct = cursor.t;
      params.cid = cursor.id;
    }
    const rows = db
      .prepare(
        `SELECT e.id, e.source_id, e.received_at, e.verified, e.verification_error, e.size_bytes, e.content_type, e.body,
                s.name AS source_name,
                (SELECT COUNT(*) FROM deliveries d WHERE d.event_id = e.id AND d.status = 'succeeded') AS succeeded,
                (SELECT COUNT(*) FROM deliveries d WHERE d.event_id = e.id AND d.status = 'dead') AS dead,
                (SELECT COUNT(*) FROM deliveries d WHERE d.event_id = e.id AND d.status IN ('pending','delivering')) AS pending,
                (SELECT COUNT(*) FROM deliveries d WHERE d.event_id = e.id AND d.status = 'filtered') AS filtered
         FROM events e JOIN sources s ON s.id = e.source_id
         WHERE ${where.join(" AND ")}
         ORDER BY e.received_at DESC, e.id DESC
         LIMIT @limit`,
      )
      .all(params) as Array<EventRow & { source_name: string; succeeded: number; dead: number; pending: number; filtered: number }>;
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      events: page.map((r) => ({
        ...eventSummary(r, r.source_name),
        deliveries: { succeeded: r.succeeded, dead: r.dead, pending: r.pending, filtered: r.filtered },
      })),
      next_cursor: rows.length > q.limit && last ? `${last.received_at}:${last.id}` : null,
    };
  });

  app.get("/api/events/:id", async (req) => {
    const user = currentUser(req);
    const e = getOwnedEvent(db, idParam.parse(req.params).id, user.id);
    const deliveries = db
      .prepare(
        `SELECT d.*, ds.name AS destination_name, ds.url AS destination_url
         FROM deliveries d JOIN destinations ds ON ds.id = d.destination_id
         WHERE d.event_id = ? ORDER BY d.created_at, ds.name`,
      )
      .all(e.id) as Array<DeliveryRow & { destination_name: string; destination_url: string }>;
    const attempts = db
      .prepare(
        `SELECT a.* FROM attempts a JOIN deliveries d ON d.id = a.delivery_id WHERE d.event_id = ? ORDER BY a.attempt_no`,
      )
      .all(e.id) as AttemptRow[];
    return {
      event: {
        ...eventSummary(e, e.source_name),
        method: e.method,
        source_ip: e.source_ip,
        idempotency_key: e.idempotency_key,
        headers: JSON.parse(e.headers_json),
        body: e.body,
      },
      deliveries: deliveries.map((d) => ({ ...d, attempts: attempts.filter((a) => a.delivery_id === d.id) })),
    };
  });

  app.post("/api/events/:id/replay", async (req) => {
    const user = currentUser(req);
    const e = getOwnedEvent(db, idParam.parse(req.params).id, user.id);
    if (e.verified !== 1) throw badRequest("Events that failed signature verification cannot be replayed");
    const { destination_ids } = z
      .object({ destination_ids: z.array(z.string().max(64)).max(50).optional() })
      .parse(req.body ?? {});
    const created = replayEvent(db, e, destination_ids);
    if (created.length === 0) throw badRequest("No destination matched this event");
    return { created: created.length, delivery_ids: created };
  });

  app.get("/api/deliveries", async (req) => {
    const user = currentUser(req);
    const q = z
      .object({
        status: z.enum(["dead", "pending", "delivering", "succeeded", "filtered"]).default("dead"),
        source_id: z.string().max(64).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(100),
      })
      .parse(req.query);
    const rows = db
      .prepare(
        `SELECT d.*, ds.name AS destination_name, ds.url AS destination_url, s.id AS source_id, s.name AS source_name,
                e.received_at, e.body
         FROM deliveries d
         JOIN destinations ds ON ds.id = d.destination_id
         JOIN sources s ON s.id = ds.source_id
         JOIN events e ON e.id = d.event_id
         WHERE s.owner_id = @owner AND d.status = @status ${q.source_id ? "AND s.id = @source" : ""}
         ORDER BY d.updated_at DESC LIMIT @limit`,
      )
      .all({ owner: user.id, status: q.status, source: q.source_id, limit: q.limit }) as Array<
      DeliveryRow & { destination_name: string; destination_url: string; source_id: string; source_name: string; received_at: number; body: string }
    >;
    return {
      deliveries: rows.map(({ body, ...r }) => ({
        ...r,
        event_type: eventSummary({ ...r, id: r.event_id, body, verified: 1, verification_error: null, size_bytes: 0, content_type: null }).event_type,
      })),
    };
  });

  app.post("/api/deliveries/retry", async (req) => {
    const user = currentUser(req);
    const input = z
      .union([z.object({ ids: z.array(z.string().max(64)).min(1).max(500) }), z.object({ all: z.literal(true) })])
      .parse(req.body);
    const n = retryDeliveries(db, user.id, "all" in input ? "all-dead" : input.ids);
    return { requeued: n };
  });

  app.get("/api/metrics/overview", async (req) => overview(db, currentUser(req).id));

  // Server-Sent Events: one-way, auto-reconnecting, and plain HTTP — a better fit than WebSockets for a live feed.
  app.get("/api/stream", async (req, reply) => {
    const user = currentUser(req);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write("retry: 3000\n\n");
    const unsubscribe = hub.subscribe(user.id, (msg) => {
      res.write(`id: ${msg.seq}\nevent: ${msg.kind}\ndata: ${JSON.stringify(msg.payload)}\n\n`);
    });
    const heartbeat = setInterval(() => res.write(": ping\n\n"), 15_000);
    req.raw.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });
}
