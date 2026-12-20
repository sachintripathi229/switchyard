import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { currentUser } from "../app.js";
import type { DB } from "../db/index.js";
import { badRequest, notFound } from "../lib/errors.js";
import { filterSchema } from "../lib/filter.js";
import { newId, randomToken } from "../lib/ids.js";
import { generateStandardSecret, signForMethod } from "../lib/signatures.js";
import { assertPublicDestination } from "../lib/ssrf.js";
import { sampleFor } from "../services/samples.js";
import type { DestinationRow, SourceRow } from "../types.js";

const headerName = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9-]{1,64}$/, "Header names may only contain letters, digits and dashes");

const sourceInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(60),
  verification: z.enum(["none", "hmac_sha256", "github", "stripe", "standard"]).default("none"),
  signing_secret: z.string().trim().min(8, "Secrets must be at least 8 characters").max(200).nullish(),
  signature_header: headerName.nullish(),
  idempotency_header: headerName.nullish(),
  rate_limit_per_min: z.number().int().min(1).max(100_000).default(600),
});

const destinationInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(60),
  url: z.url({ protocol: /^https?$/, message: "Enter a full http(s) URL" }).max(2000),
  filter: filterSchema.default([]),
  max_attempts: z.number().int().min(1).max(20).default(8),
  timeout_ms: z.number().int().min(500).max(30_000).default(10_000),
  enabled: z.boolean().default(true),
});

const idParam = z.object({ id: z.string().min(1).max(64) });

export function getOwnedSource(db: DB, id: string, ownerId: string): SourceRow {
  const s = db.prepare("SELECT * FROM sources WHERE id = ? AND owner_id = ?").get(id, ownerId) as SourceRow | undefined;
  if (!s) throw notFound("Source");
  return s;
}

function getOwnedDestination(db: DB, id: string, ownerId: string): DestinationRow {
  const d = db
    .prepare("SELECT ds.* FROM destinations ds JOIN sources s ON s.id = ds.source_id WHERE ds.id = ? AND s.owner_id = ?")
    .get(id, ownerId) as DestinationRow | undefined;
  if (!d) throw notFound("Destination");
  return d;
}

function defaultSecret(method: SourceRow["verification"]): string | null {
  if (method === "none") return null;
  return method === "standard" ? generateStandardSecret() : `sy_${randomToken(24)}`;
}

export async function sourceRoutes(app: FastifyInstance) {
  const { db, config } = app.ctx;
  const now = () => Date.now();

  const presentSource = (s: SourceRow) => ({
    id: s.id,
    name: s.name,
    slug: s.slug,
    ingest_url: `${config.publicUrl}/in/${s.slug}`,
    verification: s.verification,
    signing_secret: s.signing_secret,
    signature_header: s.signature_header,
    idempotency_header: s.idempotency_header,
    rate_limit_per_min: s.rate_limit_per_min,
    created_at: s.created_at,
  });

  const presentDestination = (d: DestinationRow) => ({
    id: d.id,
    source_id: d.source_id,
    name: d.name,
    url: d.url,
    filter: JSON.parse(d.filter_json),
    max_attempts: d.max_attempts,
    timeout_ms: d.timeout_ms,
    signing_secret: d.signing_secret,
    enabled: d.enabled === 1,
    consecutive_failures: d.consecutive_failures,
    circuit_open_until: d.circuit_open_until && d.circuit_open_until > now() ? d.circuit_open_until : null,
    created_at: d.created_at,
  });

  async function checkUrl(url: string) {
    try {
      await assertPublicDestination(url, config.allowPrivateDestinations);
    } catch (e) {
      throw badRequest((e as Error).message);
    }
  }

  app.get("/api/sources", async (req) => {
    const user = currentUser(req);
    const rows = db
      .prepare(
        `SELECT s.*,
           (SELECT COUNT(*) FROM destinations d WHERE d.source_id = s.id) AS destination_count,
           (SELECT COUNT(*) FROM events e WHERE e.source_id = s.id AND e.received_at >= @since) AS events_24h,
           (SELECT MAX(received_at) FROM events e WHERE e.source_id = s.id) AS last_event_at
         FROM sources s WHERE s.owner_id = @owner ORDER BY s.created_at`,
      )
      .all({ owner: user.id, since: now() - 86_400_000 }) as Array<
      SourceRow & { destination_count: number; events_24h: number; last_event_at: number | null }
    >;
    return {
      sources: rows.map((r) => ({
        ...presentSource(r),
        destination_count: r.destination_count,
        events_24h: r.events_24h,
        last_event_at: r.last_event_at,
      })),
    };
  });

  app.post("/api/sources", async (req, reply) => {
    const user = currentUser(req);
    const input = sourceInput.parse(req.body);
    const source: SourceRow = {
      id: newId("src"),
      owner_id: user.id,
      name: input.name,
      slug: randomToken(15),
      verification: input.verification,
      signing_secret: input.verification === "none" ? null : (input.signing_secret ?? defaultSecret(input.verification)),
      signature_header: input.verification === "hmac_sha256" ? (input.signature_header ?? "x-signature") : null,
      idempotency_header: input.idempotency_header ?? null,
      rate_limit_per_min: input.rate_limit_per_min,
      created_at: now(),
    };
    db.prepare(
      `INSERT INTO sources (id, owner_id, name, slug, verification, signing_secret, signature_header, idempotency_header, rate_limit_per_min, created_at)
       VALUES (@id, @owner_id, @name, @slug, @verification, @signing_secret, @signature_header, @idempotency_header, @rate_limit_per_min, @created_at)`,
    ).run(source);
    return reply.code(201).send({ source: presentSource(source) });
  });

  app.get("/api/sources/:id", async (req) => {
    const user = currentUser(req);
    const source = getOwnedSource(db, idParam.parse(req.params).id, user.id);
    const destinations = db
      .prepare("SELECT * FROM destinations WHERE source_id = ? ORDER BY created_at")
      .all(source.id) as DestinationRow[];
    const stats = db
      .prepare(
        `SELECT d.destination_id, SUM(d.status = 'succeeded') AS succeeded, SUM(d.status = 'dead') AS dead,
           SUM(d.status IN ('pending','delivering')) AS backlog, SUM(d.status = 'filtered') AS filtered
         FROM deliveries d JOIN destinations ds ON ds.id = d.destination_id
         WHERE ds.source_id = ? AND d.created_at >= ? GROUP BY d.destination_id`,
      )
      .all(source.id, now() - 86_400_000) as Array<{ destination_id: string; succeeded: number; dead: number; backlog: number; filtered: number }>;
    const byId = new Map(stats.map((s) => [s.destination_id, s]));
    return {
      source: presentSource(source),
      destinations: destinations.map((d) => ({
        ...presentDestination(d),
        stats: byId.get(d.id) ?? { succeeded: 0, dead: 0, backlog: 0, filtered: 0 },
      })),
    };
  });

  app.patch("/api/sources/:id", async (req) => {
    const user = currentUser(req);
    const source = getOwnedSource(db, idParam.parse(req.params).id, user.id);
    const input = sourceInput.partial().parse(req.body);
    const verification = input.verification ?? source.verification;
    const methodChanged = verification !== source.verification;
    const next: SourceRow = {
      ...source,
      name: input.name ?? source.name,
      verification,
      signing_secret:
        verification === "none"
          ? null
          : (input.signing_secret ?? (methodChanged || !source.signing_secret ? defaultSecret(verification) : source.signing_secret)),
      signature_header:
        verification === "hmac_sha256" ? (input.signature_header ?? source.signature_header ?? "x-signature") : null,
      idempotency_header: input.idempotency_header !== undefined ? input.idempotency_header : source.idempotency_header,
      rate_limit_per_min: input.rate_limit_per_min ?? source.rate_limit_per_min,
    };
    db.prepare(
      `UPDATE sources SET name = @name, verification = @verification, signing_secret = @signing_secret,
         signature_header = @signature_header, idempotency_header = @idempotency_header, rate_limit_per_min = @rate_limit_per_min
       WHERE id = @id`,
    ).run(next);
    return { source: presentSource(next) };
  });

  app.post("/api/sources/:id/rotate-secret", async (req) => {
    const user = currentUser(req);
    const source = getOwnedSource(db, idParam.parse(req.params).id, user.id);
    if (source.verification === "none") throw badRequest("This source does not verify signatures");
    const secret = defaultSecret(source.verification);
    db.prepare("UPDATE sources SET signing_secret = ? WHERE id = ?").run(secret, source.id);
    return { source: presentSource({ ...source, signing_secret: secret }) };
  });

  app.delete("/api/sources/:id", async (req) => {
    const user = currentUser(req);
    const source = getOwnedSource(db, idParam.parse(req.params).id, user.id);
    db.prepare("DELETE FROM sources WHERE id = ?").run(source.id);
    return { ok: true };
  });

  // Sends correctly signed sample payloads through the real public ingest endpoint,
  // so verification, idempotency, filtering and delivery are all exercised end to end.
  app.post("/api/sources/:id/test-event", async (req) => {
    const user = currentUser(req);
    const source = getOwnedSource(db, idParam.parse(req.params).id, user.id);
    const { count, unsigned } = z
      .object({ count: z.number().int().min(1).max(25).default(1), unsigned: z.boolean().default(false) })
      .parse(req.body ?? {});
    const results = [];
    for (let i = 0; i < count; i++) {
      const sample = sampleFor(source.verification);
      const body = JSON.stringify(sample.body);
      const signature = unsigned
        ? {}
        : signForMethod(source.verification, source.signing_secret, body, {
            id: `msg_${randomToken(10)}`,
            signatureHeader: source.signature_header,
          });
      const res = await app.inject({
        method: "POST",
        url: `/in/${source.slug}`,
        headers: { "content-type": "application/json", "user-agent": "Switchyard-TestEvent/1.0", ...sample.headers, ...signature },
        payload: body,
      });
      results.push({ status: res.statusCode, ...(res.json() as object) });
    }
    return { results };
  });

  app.post("/api/sources/:id/destinations", async (req, reply) => {
    const user = currentUser(req);
    const source = getOwnedSource(db, idParam.parse(req.params).id, user.id);
    const input = destinationInput.parse(req.body);
    await checkUrl(input.url);
    const d: DestinationRow = {
      id: newId("dst"),
      source_id: source.id,
      name: input.name,
      url: input.url,
      filter_json: JSON.stringify(input.filter),
      max_attempts: input.max_attempts,
      timeout_ms: input.timeout_ms,
      signing_secret: generateStandardSecret(),
      enabled: input.enabled ? 1 : 0,
      consecutive_failures: 0,
      circuit_open_until: null,
      created_at: now(),
    };
    db.prepare(
      `INSERT INTO destinations (id, source_id, name, url, filter_json, max_attempts, timeout_ms, signing_secret, enabled, consecutive_failures, circuit_open_until, created_at)
       VALUES (@id, @source_id, @name, @url, @filter_json, @max_attempts, @timeout_ms, @signing_secret, @enabled, @consecutive_failures, @circuit_open_until, @created_at)`,
    ).run(d);
    return reply.code(201).send({ destination: presentDestination(d) });
  });

  app.patch("/api/destinations/:id", async (req) => {
    const user = currentUser(req);
    const d = getOwnedDestination(db, idParam.parse(req.params).id, user.id);
    const input = destinationInput.partial().parse(req.body);
    if (input.url) await checkUrl(input.url);
    const next: DestinationRow = {
      ...d,
      name: input.name ?? d.name,
      url: input.url ?? d.url,
      filter_json: input.filter ? JSON.stringify(input.filter) : d.filter_json,
      max_attempts: input.max_attempts ?? d.max_attempts,
      timeout_ms: input.timeout_ms ?? d.timeout_ms,
      enabled: input.enabled === undefined ? d.enabled : input.enabled ? 1 : 0,
    };
    db.prepare(
      `UPDATE destinations SET name = @name, url = @url, filter_json = @filter_json, max_attempts = @max_attempts,
         timeout_ms = @timeout_ms, enabled = @enabled WHERE id = @id`,
    ).run(next);
    return { destination: presentDestination(next) };
  });

  app.post("/api/destinations/:id/reset-circuit", async (req) => {
    const user = currentUser(req);
    const d = getOwnedDestination(db, idParam.parse(req.params).id, user.id);
    db.prepare("UPDATE destinations SET consecutive_failures = 0, circuit_open_until = NULL WHERE id = ?").run(d.id);
    return { destination: presentDestination({ ...d, consecutive_failures: 0, circuit_open_until: null }) };
  });

  app.post("/api/destinations/:id/rotate-secret", async (req) => {
    const user = currentUser(req);
    const d = getOwnedDestination(db, idParam.parse(req.params).id, user.id);
    const secret = generateStandardSecret();
    db.prepare("UPDATE destinations SET signing_secret = ? WHERE id = ?").run(secret, d.id);
    return { destination: presentDestination({ ...d, signing_secret: secret }) };
  });

  app.delete("/api/destinations/:id", async (req) => {
    const user = currentUser(req);
    const d = getOwnedDestination(db, idParam.parse(req.params).id, user.id);
    db.prepare("DELETE FROM destinations WHERE id = ?").run(d.id);
    return { ok: true };
  });
}
