/**
 * Creates a demo account with three realistic sources and 24 hours of traffic history
 * (diurnal pattern, one traffic spike, a flaky destination feeding the dead-letter queue).
 * History is generated through the real ingest path (signatures, filters, idempotency);
 * only the HTTP attempts are simulated so seeding is instant and offline.
 *
 *   npm run seed            # add demo data if the demo user doesn't exist
 *   npm run seed -- --reset # delete the demo user and recreate it
 */
import { loadConfig } from "./config.js";
import { openDatabase, type DB } from "./db/index.js";
import { newId, randomToken } from "./lib/ids.js";
import { hashPassword } from "./lib/passwords.js";
import { backoffDelay } from "./lib/retry.js";
import { generateStandardSecret, signForMethod, type VerificationMethod } from "./lib/signatures.js";
import { ingestEvent } from "./services/ingest.js";
import { sampleFor } from "./services/samples.js";
import type { DestinationRow, SourceRow } from "./types.js";

export const DEMO_EMAIL = "demo@switchyard.dev";
export const DEMO_PASSWORD = "switchyard-demo";

interface DestSpec {
  name: string;
  sink: string;
  failRate: number;
  failStatus: number;
  latency: number;
  filter?: unknown[];
  maxAttempts?: number;
}
interface SourceSpec {
  name: string;
  verification: VerificationMethod;
  idempotency: string | null;
  weight: number;
  destinations: DestSpec[];
}

const SPECS: SourceSpec[] = [
  {
    name: "GitHub · switchyard repo",
    verification: "github",
    idempotency: "x-github-delivery",
    weight: 0.35,
    destinations: [
      {
        name: "CI pipeline",
        sink: "ci-pipeline",
        failRate: 0.02,
        failStatus: 502,
        latency: 90,
        filter: [{ path: "headers.x-github-event", op: "in", value: ["push", "release"] }],
      },
      { name: "Discord notifier", sink: "discord", failRate: 0.04, failStatus: 429, latency: 140 },
    ],
  },
  {
    name: "Stripe billing",
    verification: "stripe",
    idempotency: null,
    weight: 0.25,
    destinations: [
      { name: "Ledger service", sink: "ledger", failRate: 0.01, failStatus: 500, latency: 60 },
      {
        name: "Receipt mailer",
        sink: "receipt-mailer",
        failRate: 0.45,
        failStatus: 503,
        latency: 220,
        maxAttempts: 4,
        filter: [{ path: "body.type", op: "in", value: ["invoice.paid", "payment_intent.succeeded"] }],
      },
    ],
  },
  {
    name: "Orders API",
    verification: "standard",
    idempotency: "idempotency-key",
    weight: 0.4,
    destinations: [
      { name: "Warehouse", sink: "warehouse", failRate: 0.03, failStatus: 504, latency: 120 },
      {
        name: "Analytics",
        sink: "analytics",
        failRate: 0.12,
        failStatus: 500,
        latency: 45,
        filter: [{ path: "body.type", op: "neq", value: "inventory.low" }],
      },
    ],
  },
];

function lognormal(median: number): number {
  const u = Math.random() || 1e-9;
  const v = Math.random() || 1e-9;
  const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  return Math.max(4, Math.round(median * Math.exp(0.45 * z)));
}

function trafficAt(hourOffset: number): number {
  // events per 15-minute bucket: diurnal curve peaking mid-afternoon IST, plus a spike 6h ago
  const hour = (new Date(Date.now() - hourOffset * 3_600_000).getUTCHours() + 5.5) % 24;
  const diurnal = 14 + 11 * Math.sin(((hour - 9) / 24) * 2 * Math.PI);
  const spike = Math.abs(hourOffset - 6) < 0.3 ? 85 : 0;
  return Math.max(2, Math.round(diurnal + spike + (Math.random() - 0.5) * 6));
}

export async function seed(db: DB, opts: { reset?: boolean; publicUrl: string; quiet?: boolean }) {
  const log = (...a: unknown[]) => !opts.quiet && console.log(...a);
  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(DEMO_EMAIL) as { id: string } | undefined;
  if (existing && !opts.reset) {
    log(`Demo user already exists (${DEMO_EMAIL}). Use --reset to recreate it.`);
    return existing.id;
  }
  if (existing) {
    db.prepare("DELETE FROM users WHERE id = ?").run(existing.id);
    db.prepare("DELETE FROM feed WHERE owner_id = ?").run(existing.id);
  }

  const now = Date.now();
  const userId = newId("usr", now - 86_400_000 * 3);
  db.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)").run(
    userId,
    DEMO_EMAIL,
    "Demo Operator",
    await hashPassword(DEMO_PASSWORD),
    now - 86_400_000 * 3,
  );

  const sources: Array<{ row: SourceRow; spec: SourceSpec; dests: Array<{ row: DestinationRow; spec: DestSpec }> }> = [];
  for (const spec of SPECS) {
    const row: SourceRow = {
      id: newId("src", now - 86_400_000 * 2),
      owner_id: userId,
      name: spec.name,
      slug: randomToken(15),
      verification: spec.verification,
      signing_secret: spec.verification === "standard" ? generateStandardSecret() : `sy_${randomToken(24)}`,
      signature_header: null,
      idempotency_header: spec.idempotency,
      rate_limit_per_min: 600,
      created_at: now - 86_400_000 * 2,
    };
    db.prepare(
      `INSERT INTO sources (id, owner_id, name, slug, verification, signing_secret, signature_header, idempotency_header, rate_limit_per_min, created_at)
       VALUES (@id, @owner_id, @name, @slug, @verification, @signing_secret, @signature_header, @idempotency_header, @rate_limit_per_min, @created_at)`,
    ).run(row);
    const dests = spec.destinations.map((d) => {
      const params = new URLSearchParams();
      if (d.failRate) params.set("fail", String(d.failRate));
      if (d.failRate) params.set("status", String(d.failStatus));
      params.set("delay", String(d.latency));
      const drow: DestinationRow = {
        id: newId("dst", now - 86_400_000 * 2),
        source_id: row.id,
        name: d.name,
        url: `${opts.publicUrl}/sink/${d.sink}?${params}`,
        filter_json: JSON.stringify(d.filter ?? []),
        max_attempts: d.maxAttempts ?? 6,
        timeout_ms: 10_000,
        signing_secret: generateStandardSecret(),
        enabled: 1,
        consecutive_failures: 0,
        circuit_open_until: null,
        created_at: now - 86_400_000 * 2,
      };
      db.prepare(
        `INSERT INTO destinations (id, source_id, name, url, filter_json, max_attempts, timeout_ms, signing_secret, enabled, consecutive_failures, circuit_open_until, created_at)
         VALUES (@id, @source_id, @name, @url, @filter_json, @max_attempts, @timeout_ms, @signing_secret, @enabled, @consecutive_failures, @circuit_open_until, @created_at)`,
      ).run(drow);
      return { row: drow, spec: d };
    });
    sources.push({ row, spec, dests });
  }

  const insertAttempt = db.prepare(
    `INSERT INTO attempts (delivery_id, attempt_no, started_at, duration_ms, status_code, error, response_snippet) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const settle = db.prepare(
    `UPDATE deliveries SET status = ?, attempt_count = ?, next_attempt_at = NULL, last_status_code = ?, last_error = ?, updated_at = ?, completed_at = ? WHERE id = ?`,
  );
  const destById = new Map(sources.flatMap((s) => s.dests.map((d) => [d.row.id, d] as const)));

  let events = 0;
  db.transaction(() => {
    for (let b = 96; b >= 1; b--) {
      const hourOffset = (b * 15) / 60;
      const count = trafficAt(hourOffset);
      for (let i = 0; i < count; i++) {
        const t = now - b * 15 * 60_000 + Math.floor(Math.random() * 15 * 60_000);
        if (t > now - 60_000) continue;
        const r = Math.random();
        let acc = 0;
        const src = sources.find((s) => (acc += s.spec.weight) >= r) ?? sources[0]!;
        const sample = sampleFor(src.row.verification);
        const body = JSON.stringify(sample.body);
        const tampered = Math.random() < 0.012;
        const sig = signForMethod(src.row.verification, tampered ? "wrong-secret-xxxx" : src.row.signing_secret, body, {
          id: `msg_${randomToken(10)}`,
          now: t,
        });
        const result = ingestEvent(db, {
          source: src.row,
          method: "POST",
          headers: { "content-type": "application/json", "user-agent": `${src.row.name.split(" ")[0]}-Hookshot/1.0`, ...sample.headers, ...sig },
          rawBody: Buffer.from(body),
          ip: `203.0.113.${Math.floor(Math.random() * 250) + 1}`,
          now: t,
        });
        events++;
        if (result.status !== "accepted") continue;

        const pending = db
          .prepare("SELECT id, destination_id FROM deliveries WHERE event_id = ? AND status = 'pending'")
          .all(result.eventId) as Array<{ id: string; destination_id: string }>;
        for (const p of pending) {
          const d = destById.get(p.destination_id)!;
          let at = t + 30 + Math.floor(Math.random() * 200);
          let done = false;
          let n = 0;
          let lastCode: number | null = null;
          // The Receipt mailer was flat-out broken for 40 minutes, three hours ago.
          const outage = d.spec.sink === "receipt-mailer" && Math.abs(now - t - 3 * 3_600_000) < 20 * 60_000;
          while (!done && n < d.row.max_attempts) {
            n++;
            const fails = outage || Math.random() < d.spec.failRate;
            const ms = lognormal(d.spec.latency);
            lastCode = fails ? d.spec.failStatus : 200;
            insertAttempt.run(p.id, n, at, ms, lastCode, fails ? `HTTP ${lastCode}` : null, fails ? '{"ok":false,"error":"Simulated failure"}' : '{"ok":true}');
            if (!fails) done = true;
            else at += ms + backoffDelay(n, { baseMs: 2000, capMs: 600_000 });
          }
          const status = done ? "succeeded" : "dead";
          settle.run(status, n, lastCode, done ? null : `HTTP ${lastCode}`, Math.min(at, now), Math.min(at, now), p.id);
        }
      }
    }
  })();
  db.prepare("DELETE FROM feed WHERE owner_id = ?").run(userId);

  log(`Seeded ${events} events across ${sources.length} sources for ${DEMO_EMAIL} / ${DEMO_PASSWORD}`);
  return userId;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const config = loadConfig();
  const db = openDatabase(config.databasePath);
  await seed(db, { reset: process.argv.includes("--reset"), publicUrl: config.publicUrl });
  db.close();
}
