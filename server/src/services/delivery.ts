import type { Config } from "../config.js";
import type { DB } from "../db/index.js";
import { backoffDelay, classifyResponse, parseRetryAfter } from "../lib/retry.js";
import { signStandard } from "../lib/signatures.js";
import { assertPublicDestination } from "../lib/ssrf.js";
import type { DeliveryRow, DeliveryStatus, DestinationRow } from "../types.js";
import { publish } from "./feed.js";

type WorkerConfig = Pick<
  Config,
  | "workerConcurrency"
  | "workerPollMs"
  | "leaseMs"
  | "backoffBaseMs"
  | "backoffCapMs"
  | "circuitThreshold"
  | "circuitCooldownMs"
  | "allowPrivateDestinations"
>;

interface Job {
  delivery: DeliveryRow;
  destination: DestinationRow;
  ownerId: string;
  event: { id: string; body: string; content_type: string | null };
}

export interface AttemptResult {
  status: DeliveryStatus;
  statusCode: number | null;
  error: string | null;
  durationMs: number;
}

const SNIPPET_BYTES = 2048;

export function deliverySummary(d: DeliveryRow, extra: Record<string, unknown> = {}) {
  return {
    id: d.id,
    event_id: d.event_id,
    destination_id: d.destination_id,
    status: d.status,
    attempt_count: d.attempt_count,
    next_attempt_at: d.next_attempt_at,
    last_status_code: d.last_status_code,
    last_error: d.last_error,
    updated_at: d.updated_at,
    ...extra,
  };
}

/**
 * Durable delivery worker. The `deliveries` table is the queue:
 *  - claim: atomically flip due rows to `delivering` with a lease (crashed workers' leases expire and are re-claimed)
 *  - send: POST with a Standard Webhooks signature and a hard timeout
 *  - settle: record the attempt, then succeed / schedule a jittered retry / dead-letter
 *  - circuit breaker: after N consecutive failures a destination is paused for a cooldown
 * Delivery is at-least-once; receivers deduplicate with the `webhook-id` header.
 */
export class DeliveryWorker {
  private timer: NodeJS.Timeout | null = null;
  private inFlight = new Set<Promise<void>>();
  private running = false;

  constructor(
    private readonly db: DB,
    private readonly config: WorkerConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly random: () => number = Math.random,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    const loop = async () => {
      if (!this.running) return;
      try {
        this.tick();
      } catch (err) {
        console.error("[worker] tick failed", err);
      }
      this.timer = setTimeout(loop, this.config.workerPollMs);
    };
    void loop();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    await Promise.allSettled([...this.inFlight]);
  }

  get activeCount(): number {
    return this.inFlight.size;
  }

  /** Claim as many jobs as there is free concurrency and start them. Returns the started promises (for tests). */
  tick(now = Date.now()): Promise<void>[] {
    const free = this.config.workerConcurrency - this.inFlight.size;
    if (free <= 0) return [];
    return this.claim(free, now).map((job) => {
      const p = this.process(job).finally(() => this.inFlight.delete(p));
      this.inFlight.add(p);
      return p;
    });
  }

  /** Run until the queue has nothing due. Used by tests and the CLI. */
  async drain(now = () => Date.now()): Promise<void> {
    for (;;) {
      const started = this.tick(now());
      if (started.length === 0 && this.inFlight.size === 0) return;
      await Promise.race([...this.inFlight]);
    }
  }

  claim(limit: number, now = Date.now()): Job[] {
    const ids = this.db
      .prepare(
        `UPDATE deliveries SET status = 'delivering', lease_until = @lease, updated_at = @now
         WHERE id IN (
           SELECT d.id FROM deliveries d
           JOIN destinations ds ON ds.id = d.destination_id
           WHERE ds.enabled = 1
             AND (ds.circuit_open_until IS NULL OR ds.circuit_open_until <= @now)
             AND ((d.status = 'pending' AND d.next_attempt_at <= @now)
               OR (d.status = 'delivering' AND d.lease_until < @now))
           ORDER BY d.next_attempt_at
           LIMIT @limit
         )
         RETURNING id`,
      )
      .all({ now, lease: now + this.config.leaseMs, limit }) as Array<{ id: string }>;
    if (ids.length === 0) return [];

    const load = this.db.prepare(
      `SELECT d.*, e.body AS e_body, e.content_type AS e_content_type, s.owner_id AS owner_id,
              ds.id AS ds_id, ds.source_id AS ds_source_id, ds.name AS ds_name, ds.url AS ds_url, ds.filter_json AS ds_filter_json,
              ds.max_attempts AS ds_max_attempts, ds.timeout_ms AS ds_timeout_ms, ds.signing_secret AS ds_signing_secret,
              ds.enabled AS ds_enabled, ds.consecutive_failures AS ds_consecutive_failures,
              ds.circuit_open_until AS ds_circuit_open_until, ds.created_at AS ds_created_at
       FROM deliveries d
       JOIN events e ON e.id = d.event_id
       JOIN destinations ds ON ds.id = d.destination_id
       JOIN sources s ON s.id = ds.source_id
       WHERE d.id = ?`,
    );
    return ids.map(({ id }) => {
      const r = load.get(id) as Record<string, unknown>;
      const delivery = {} as Record<string, unknown>;
      const destination = {} as Record<string, unknown>;
      for (const [k, v] of Object.entries(r)) {
        if (k.startsWith("ds_")) destination[k.slice(3)] = v;
        else if (!k.startsWith("e_") && k !== "owner_id") delivery[k] = v;
      }
      return {
        delivery: delivery as unknown as DeliveryRow,
        destination: destination as unknown as DestinationRow,
        ownerId: r.owner_id as string,
        event: { id: r.event_id as string, body: r.e_body as string, content_type: r.e_content_type as string | null },
      };
    });
  }

  async process(job: Job): Promise<void> {
    const { delivery, destination, event } = job;
    const attemptNo =
      (this.db.prepare("SELECT COUNT(*) AS n FROM attempts WHERE delivery_id = ?").get(delivery.id) as { n: number }).n + 1;
    const startedAt = Date.now();
    let statusCode: number | null = null;
    let error: string | null = null;
    let snippet: string | null = null;
    let retryAfterMs: number | null = null;
    let permanent: string | null = null;

    try {
      await assertPublicDestination(destination.url, this.config.allowPrivateDestinations);
    } catch (e) {
      permanent = (e as Error).message;
    }

    if (!permanent) {
      try {
        const res = await this.fetchImpl(destination.url, {
          method: "POST",
          redirect: "manual", // never follow redirects: they could point at internal addresses
          signal: AbortSignal.timeout(destination.timeout_ms),
          headers: {
            "content-type": event.content_type ?? "application/json",
            "user-agent": "Switchyard/1.0 (+https://github.com/sachintripathi229/switchyard)",
            "x-switchyard-delivery": delivery.id,
            "x-switchyard-attempt": String(attemptNo),
            ...signStandard(destination.signing_secret, event.id, event.body),
          },
          body: event.body,
        });
        statusCode = res.status;
        retryAfterMs = parseRetryAfter(res.headers.get("retry-after"));
        const text = await res.text().catch(() => "");
        snippet = text.slice(0, SNIPPET_BYTES) || null;
      } catch (e) {
        const err = e as Error;
        error = err.name === "TimeoutError" ? `Timed out after ${destination.timeout_ms} ms` : err.message || "Network error";
        if ((err as { cause?: { code?: string } }).cause?.code) error += ` (${(err as { cause: { code: string } }).cause.code})`;
      }
    }

    const durationMs = Date.now() - startedAt;
    this.settle(job, { attemptNo, startedAt, durationMs, statusCode, error, snippet, retryAfterMs, permanent });
  }

  private settle(
    job: Job,
    r: {
      attemptNo: number;
      startedAt: number;
      durationMs: number;
      statusCode: number | null;
      error: string | null;
      snippet: string | null;
      retryAfterMs: number | null;
      permanent: string | null;
    },
  ): void {
    const { delivery, destination } = job;
    const now = Date.now();
    const outcome = r.permanent
      ? ({ kind: "permanent", reason: r.permanent } as const)
      : classifyResponse(r.statusCode, r.error ?? undefined);
    const attemptCount = delivery.attempt_count + 1;

    let status: DeliveryStatus;
    let nextAttemptAt: number | null = null;
    if (outcome.kind === "success") status = "succeeded";
    else if (outcome.kind === "retry" && attemptCount < destination.max_attempts) {
      status = "pending";
      const backoff = backoffDelay(attemptCount, {
        baseMs: this.config.backoffBaseMs,
        capMs: this.config.backoffCapMs,
        random: this.random,
      });
      const honored = r.retryAfterMs !== null ? Math.min(r.retryAfterMs, this.config.backoffCapMs) : 0;
      nextAttemptAt = now + Math.max(backoff, honored);
    } else status = "dead";

    const lastError = outcome.kind === "success" ? null : (r.error ?? r.permanent ?? outcome.reason);

    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO attempts (delivery_id, attempt_no, started_at, duration_ms, status_code, error, response_snippet)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(delivery.id, r.attemptNo, r.startedAt, r.durationMs, r.statusCode, outcome.kind === "success" ? null : lastError, r.snippet);

      const updated = this.db
        .prepare(
          `UPDATE deliveries
           SET status = ?, attempt_count = ?, next_attempt_at = ?, lease_until = NULL,
               last_status_code = ?, last_error = ?, updated_at = ?, completed_at = ?
           WHERE id = ? AND status = 'delivering'
           RETURNING *`,
        )
        .get(
          status,
          attemptCount,
          nextAttemptAt,
          r.statusCode,
          lastError,
          now,
          status === "succeeded" || status === "dead" ? now : null,
          delivery.id,
        ) as DeliveryRow | undefined;

      // Circuit breaker bookkeeping. 4xx responses mean the endpoint is up, so they do not trip it.
      if (outcome.kind === "success") {
        this.db
          .prepare("UPDATE destinations SET consecutive_failures = 0, circuit_open_until = NULL WHERE id = ?")
          .run(destination.id);
      } else if (outcome.kind === "retry") {
        const row = this.db
          .prepare("UPDATE destinations SET consecutive_failures = consecutive_failures + 1 WHERE id = ? RETURNING consecutive_failures")
          .get(destination.id) as { consecutive_failures: number } | undefined;
        if (row && row.consecutive_failures >= this.config.circuitThreshold) {
          this.db
            .prepare("UPDATE destinations SET circuit_open_until = ? WHERE id = ?")
            .run(now + this.config.circuitCooldownMs, destination.id);
        }
      }

      if (updated) {
        publish(
          this.db,
          job.ownerId,
          "delivery.updated",
          deliverySummary(updated, { destination_name: destination.name, duration_ms: r.durationMs }),
          now,
        );
      }
    })();
  }
}
