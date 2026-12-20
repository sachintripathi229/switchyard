import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { currentUser } from "../app.js";
import type { Headers } from "../lib/signatures.js";
import { ingestEvent } from "../services/ingest.js";
import type { SourceRow } from "../types.js";

export interface SinkRecord {
  id: number;
  name: string;
  received_at: number;
  method: string;
  headers: Record<string, string>;
  body: string;
  responded: number;
  delay_ms: number;
}

const SINK_CAPACITY = 300;

function flatHeaders(req: FastifyRequest): Headers {
  const out: Headers = {};
  for (const [k, v] of Object.entries(req.headers)) out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
  return out;
}

export async function publicRoutes(app: FastifyInstance) {
  const { db, config, buckets } = app.ctx;
  const sink: SinkRecord[] = [];
  let sinkSeq = 0;

  // Public endpoints receive arbitrary content types, and signatures must be checked against the exact
  // raw bytes, so this scope swaps Fastify's parsers for a single raw-buffer parser.
  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "buffer", bodyLimit: config.maxBodyBytes }, (_req, body, done) =>
      done(null, body),
    );

    scope.route({
      method: ["POST", "PUT", "PATCH"],
      url: "/in/:slug",
      handler: async (req, reply) => {
        const { slug } = req.params as { slug: string };
        const source = db.prepare("SELECT * FROM sources WHERE slug = ?").get(slug) as SourceRow | undefined;
        if (!source) return reply.code(404).send({ error: "Unknown endpoint" });

        const rl = buckets.take(`ingest:${source.id}`, source.rate_limit_per_min);
        if (!rl.allowed) {
          reply.header("retry-after", Math.ceil(rl.retryAfterMs / 1000));
          return reply.code(429).send({ error: "Rate limit exceeded for this endpoint" });
        }

        const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const result = ingestEvent(db, { source, method: req.method, headers: flatHeaders(req), rawBody, ip: req.ip });
        if (result.status === "rejected") return reply.code(401).send({ error: result.reason, id: result.eventId });
        if (result.status === "duplicate") return reply.code(200).send({ id: result.eventId, duplicate: true });
        return reply.code(202).send({ id: result.eventId, deliveries: result.deliveries, filtered: result.filtered });
      },
    });

    if (config.sinkEnabled) {
      // A built-in receiver so the whole pipeline can be demoed offline. Query params shape its behaviour:
      // ?fail=0.3 (failure probability), ?status=503 (status used for failures), ?delay=250 (ms latency).
      scope.all("/sink/:name", async (req, reply) => {
        const { name } = req.params as { name: string };
        const q = z
          .object({
            fail: z.coerce.number().min(0).max(1).default(0),
            status: z.coerce.number().int().min(100).max(599).default(500),
            delay: z.coerce.number().int().min(0).max(30_000).default(0),
          })
          .catch({ fail: 0, status: 500, delay: 0 })
          .parse(req.query);
        const jitter = q.delay ? Math.round(q.delay * (0.5 + Math.random())) : Math.round(5 + Math.random() * 40);
        await new Promise((r) => setTimeout(r, jitter));
        const failed = Math.random() < q.fail;
        const responded = failed ? q.status : 200;
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(flatHeaders(req))) if (v !== undefined) headers[k] = v;
        sink.unshift({
          id: ++sinkSeq,
          name,
          received_at: Date.now(),
          method: req.method,
          headers,
          body: Buffer.isBuffer(req.body) ? req.body.toString("utf8").slice(0, 20_000) : "",
          responded,
          delay_ms: jitter,
        });
        if (sink.length > SINK_CAPACITY) sink.length = SINK_CAPACITY;
        return reply.code(responded).send(failed ? { ok: false, error: "Simulated failure" } : { ok: true, received: name });
      });
    }
  });

  // Users only see sink traffic for sink URLs that one of their own destinations points at.
  function sinkNamesFor(ownerId: string): Set<string> {
    const urls = db
      .prepare("SELECT ds.url FROM destinations ds JOIN sources s ON s.id = ds.source_id WHERE s.owner_id = ?")
      .all(ownerId) as Array<{ url: string }>;
    const names = new Set<string>();
    for (const { url } of urls) {
      try {
        const u = new URL(url);
        const m = u.pathname.match(/^\/sink\/([^/]+)/);
        if (m?.[1]) names.add(decodeURIComponent(m[1]));
      } catch {
        /* ignore malformed */
      }
    }
    return names;
  }

  app.get("/api/config", async (req) => {
    currentUser(req);
    return { public_url: config.publicUrl, sink_enabled: config.sinkEnabled, sink_base_url: `${config.publicUrl}/sink` };
  });

  app.get("/api/sink/requests", async (req) => {
    const user = currentUser(req);
    const names = sinkNamesFor(user.id);
    return { enabled: config.sinkEnabled, base_url: `${config.publicUrl}/sink`, requests: sink.filter((r) => names.has(r.name)).slice(0, 100) };
  });

  app.delete("/api/sink/requests", async (req) => {
    const user = currentUser(req);
    const names = sinkNamesFor(user.id);
    for (let i = sink.length - 1; i >= 0; i--) if (names.has(sink[i]!.name)) sink.splice(i, 1);
    return { ok: true };
  });
}
