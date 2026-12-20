import type { FastifyInstance } from "fastify";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase, type DB } from "../src/db/index.js";
import { generateStandardSecret, signForMethod, verifySignature } from "../src/lib/signatures.js";
import { DeliveryWorker } from "../src/services/delivery.js";

// ---------- a programmable receiver standing in for customer endpoints ----------
interface Received {
  path: string;
  headers: IncomingMessage["headers"];
  body: string;
}
let receiver: Server;
let receiverUrl = "";
const received: Received[] = [];
const behaviour = new Map<string, number[]>(); // path -> queue of status codes; empty = 200

beforeAll(async () => {
  receiver = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      received.push({ path: req.url ?? "", headers: req.headers, body });
      const queue = behaviour.get(req.url ?? "") ?? [];
      const status = queue.length ? queue.shift()! : 200;
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ status }));
    });
  });
  await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
  receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => receiver.close(() => r())));

// ---------- app + worker per test ----------
const config = loadConfig({
  env: "test",
  databasePath: ":memory:",
  publicUrl: "http://sy.test",
  webDist: "/nonexistent",
  backoffBaseMs: 4,
  backoffCapMs: 20,
  circuitThreshold: 3,
  circuitCooldownMs: 60_000,
  workerConcurrency: 4,
  allowPrivateDestinations: true,
});

let db: DB;
let app: FastifyInstance;
let worker: DeliveryWorker;

beforeEach(async () => {
  db = openDatabase(":memory:");
  app = await buildApp({ db, config });
  worker = new DeliveryWorker(db, config);
  received.length = 0;
  behaviour.clear();
  return async () => {
    await worker.stop();
    await app.close();
    db.close();
  };
});

async function settle(timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    worker.tick();
    await new Promise((r) => setTimeout(r, 5));
    const open = db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE status IN ('pending','delivering')").get() as { n: number };
    if (open.n === 0 && worker.activeCount === 0) return;
    if (Date.now() > deadline) return;
  }
}

const web = { "content-type": "application/json", "x-switchyard-client": "web" };

async function signUp(email = "ada@example.com") {
  const res = await app.inject({ method: "POST", url: "/api/auth/register", headers: web, payload: { email, name: "Ada", password: "correct-horse" } });
  expect(res.statusCode).toBe(201);
  const cookie = res.cookies.find((c) => c.name === "sy_session")!;
  return { cookie: `sy_session=${cookie.value}`, user: res.json().user };
}

async function api(cookie: string, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) {
  return app.inject({ method, url, headers: { ...web, cookie }, payload: payload as object | undefined });
}

async function createSource(cookie: string, body: Record<string, unknown> = { name: "Orders" }) {
  const res = await api(cookie, "POST", "/api/sources", body);
  expect(res.statusCode).toBe(201);
  return res.json().source as { id: string; slug: string; signing_secret: string | null; verification: string; ingest_url: string };
}

async function createDestination(cookie: string, sourceId: string, body: Record<string, unknown>) {
  const res = await api(cookie, "POST", `/api/sources/${sourceId}/destinations`, { name: "Target", max_attempts: 4, ...body });
  expect(res.statusCode).toBe(201);
  return res.json().destination as { id: string; signing_secret: string };
}

function ingest(slug: string, payload: unknown, headers: Record<string, string> = {}) {
  return app.inject({ method: "POST", url: `/in/${slug}`, headers: { "content-type": "application/json", ...headers }, payload: JSON.stringify(payload) });
}

// =====================================================================

describe("auth", () => {
  it("registers, reads the session, logs out", async () => {
    const { cookie } = await signUp();
    expect((await api(cookie, "GET", "/api/auth/me")).json().user.email).toBe("ada@example.com");
    await api(cookie, "POST", "/api/auth/logout");
    expect((await api(cookie, "GET", "/api/auth/me")).statusCode).toBe(401);
  });

  it("rejects duplicate emails, bad passwords and weak input", async () => {
    await signUp();
    const dup = await app.inject({ method: "POST", url: "/api/auth/register", headers: web, payload: { email: "ADA@example.com", name: "x", password: "whatever123" } });
    expect(dup.statusCode).toBe(409);
    const bad = await app.inject({ method: "POST", url: "/api/auth/login", headers: web, payload: { email: "ada@example.com", password: "wrong-password" } });
    expect(bad.statusCode).toBe(401);
    const weak = await app.inject({ method: "POST", url: "/api/auth/register", headers: web, payload: { email: "nope", name: "", password: "x" } });
    expect(weak.statusCode).toBe(400);
    expect(weak.json().issues.length).toBeGreaterThan(0);
    const good = await app.inject({ method: "POST", url: "/api/auth/login", headers: web, payload: { email: "Ada@Example.com", password: "correct-horse" } });
    expect(good.statusCode).toBe(200);
  });

  it("stores only a hash of the session token", async () => {
    const { cookie } = await signUp();
    const token = cookie.split("=")[1]!;
    const row = db.prepare("SELECT token_hash FROM sessions").get() as { token_hash: string };
    expect(row.token_hash).not.toBe(token);
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("requires the CSRF header on state-changing requests", async () => {
    const { cookie } = await signUp();
    const res = await app.inject({ method: "POST", url: "/api/sources", headers: { "content-type": "application/json", cookie }, payload: { name: "x" } });
    expect(res.statusCode).toBe(403);
  });

  it("isolates tenants: one user cannot see or touch another's resources", async () => {
    const alice = await signUp("alice@example.com");
    const bob = await signUp("bob@example.com");
    const src = await createSource(alice.cookie);
    expect((await api(bob.cookie, "GET", `/api/sources/${src.id}`)).statusCode).toBe(404);
    expect((await api(bob.cookie, "DELETE", `/api/sources/${src.id}`)).statusCode).toBe(404);
    expect((await api(bob.cookie, "GET", "/api/sources")).json().sources).toHaveLength(0);
    const evt = (await ingest(src.slug, { type: "x" })).json().id;
    expect((await api(bob.cookie, "GET", `/api/events/${evt}`)).statusCode).toBe(404);
    expect((await api(bob.cookie, "POST", `/api/events/${evt}/replay`, {})).statusCode).toBe(404);
  });
});

describe("ingest", () => {
  it("verifies GitHub signatures and quarantines bad ones", async () => {
    const { cookie } = await signUp();
    const src = await createSource(cookie, { name: "GH", verification: "github" });
    expect(src.signing_secret).toMatch(/^sy_/);
    const body = { action: "opened" };
    const good = await ingest(src.slug, body, signForMethod("github", src.signing_secret, JSON.stringify(body), { id: "1" }));
    expect(good.statusCode).toBe(202);
    const bad = await ingest(src.slug, body, { "x-hub-signature-256": "sha256=deadbeef" });
    expect(bad.statusCode).toBe(401);
    const events = (await api(cookie, "GET", "/api/events?status=rejected")).json().events;
    expect(events).toHaveLength(1);
    expect(events[0].verification_error).toBe("Signature mismatch");
    // rejected events are never routed
    expect((db.prepare("SELECT COUNT(*) AS n FROM deliveries").get() as { n: number }).n).toBe(0);
  });

  it("verifies signatures against the exact raw bytes", async () => {
    const { cookie } = await signUp();
    const src = await createSource(cookie, { name: "Raw", verification: "hmac_sha256" });
    const raw = '{ "spaced" :  true }'; // re-serialising would change these bytes
    const res = await app.inject({
      method: "POST",
      url: `/in/${src.slug}`,
      headers: { "content-type": "application/json", ...signForMethod("hmac_sha256", src.signing_secret, raw, { id: "1" }) },
      payload: raw,
    });
    expect(res.statusCode).toBe(202);
  });

  it("accepts non-JSON content types", async () => {
    const { cookie } = await signUp();
    const src = await createSource(cookie);
    const res = await app.inject({ method: "POST", url: `/in/${src.slug}`, headers: { "content-type": "application/x-www-form-urlencoded" }, payload: "a=1&b=2" });
    expect(res.statusCode).toBe(202);
  });

  it("deduplicates on the idempotency header", async () => {
    const { cookie } = await signUp();
    const src = await createSource(cookie, { name: "Idem", idempotency_header: "Idempotency-Key" });
    const first = await ingest(src.slug, { n: 1 }, { "idempotency-key": "abc" });
    const second = await ingest(src.slug, { n: 1 }, { "idempotency-key": "abc" });
    expect(first.statusCode).toBe(202);
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({ id: first.json().id, duplicate: true });
  });

  it("redacts credentials from stored headers", async () => {
    const { cookie } = await signUp();
    const src = await createSource(cookie);
    const id = (await ingest(src.slug, {}, { authorization: "Bearer secret-token" })).json().id;
    const evt = (await api(cookie, "GET", `/api/events/${id}`)).json().event;
    expect(evt.headers.authorization).toBe("[redacted]");
  });

  it("rate limits per source", async () => {
    const { cookie } = await signUp();
    const src = await createSource(cookie, { name: "Tiny", rate_limit_per_min: 2 });
    expect((await ingest(src.slug, {})).statusCode).toBe(202);
    expect((await ingest(src.slug, {})).statusCode).toBe(202);
    const limited = await ingest(src.slug, {});
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("404s unknown endpoints", async () => {
    expect((await ingest("nope", {})).statusCode).toBe(404);
  });
});

describe("delivery engine", () => {
  it("delivers with a valid Standard Webhooks signature", async () => {
    const { cookie } = await signUp();
    const src = await createSource(cookie);
    const dst = await createDestination(cookie, src.id, { url: `${receiverUrl}/ok` });
    const { id } = (await ingest(src.slug, { type: "order.created" })).json();
    await settle();
    expect(received).toHaveLength(1);
    const r = received[0]!;
    const verified = verifySignature({
      method: "standard",
      secret: dst.signing_secret,
      headers: r.headers as Record<string, string>,
      rawBody: Buffer.from(r.body),
    });
    expect(verified.ok).toBe(true);
    expect(r.headers["webhook-id"]).toBe(id);
    const detail = (await api(cookie, "GET", `/api/events/${id}`)).json();
    expect(detail.deliveries[0].status).toBe("succeeded");
    expect(detail.deliveries[0].attempts).toHaveLength(1);
  });

  it("retries transient failures with backoff, then succeeds", async () => {
    const { cookie } = await signUp();
    const src = await createSource(cookie);
    await createDestination(cookie, src.id, { url: `${receiverUrl}/flaky` });
    behaviour.set("/flaky", [503, 500]);
    const { id } = (await ingest(src.slug, {})).json();
    await settle();
    const d = (await api(cookie, "GET", `/api/events/${id}`)).json().deliveries[0];
    expect(d.status).toBe("succeeded");
    expect(d.attempts.map((a: { status_code: number }) => a.status_code)).toEqual([503, 500, 200]);
    expect(received.map((r) => r.headers["x-switchyard-attempt"])).toEqual(["1", "2", "3"]);
  });

  it("dead-letters after max attempts, and a manual retry requeues it", async () => {
    const { cookie } = await signUp();
    const src = await createSource(cookie);
    await createDestination(cookie, src.id, { url: `${receiverUrl}/down`, max_attempts: 3 });
    behaviour.set("/down", [500, 500, 500]);
    const { id } = (await ingest(src.slug, {})).json();
    await settle();
    let dead = (await api(cookie, "GET", "/api/deliveries?status=dead")).json().deliveries;
    expect(dead).toHaveLength(1);
    expect(dead[0].attempt_count).toBe(3);

    // Three straight failures also tripped the circuit breaker (threshold 3); the operator closes it before retrying.
    expect((await api(cookie, "GET", "/api/metrics/overview")).json().destinations[0].circuit).toBe("open");
    await api(cookie, "POST", `/api/destinations/${dead[0].destination_id}/reset-circuit`);
    expect((await api(cookie, "POST", "/api/deliveries/retry", { ids: [dead[0].id] })).json().requeued).toBe(1);
    await settle();
    dead = (await api(cookie, "GET", "/api/deliveries?status=dead")).json().deliveries;
    expect(dead).toHaveLength(0);
    const d = (await api(cookie, "GET", `/api/events/${id}`)).json().deliveries[0];
    expect(d.status).toBe("succeeded");
    expect(d.attempts.map((a: { attempt_no: number }) => a.attempt_no)).toEqual([1, 2, 3, 4]);
  });

  it("treats most 4xx responses as permanent", async () => {
    const { cookie } = await signUp();
    const src = await createSource(cookie);
    await createDestination(cookie, src.id, { url: `${receiverUrl}/gone` });
    behaviour.set("/gone", [410]);
    const { id } = (await ingest(src.slug, {})).json();
    await settle();
    const d = (await api(cookie, "GET", `/api/events/${id}`)).json().deliveries[0];
    expect(d.status).toBe("dead");
    expect(d.attempts).toHaveLength(1);
    expect(d.last_error).toMatch(/not retryable/);
  });

  it("routes by filter and records filtered deliveries", async () => {
    const { cookie } = await signUp();
    const src = await createSource(cookie);
    await createDestination(cookie, src.id, { name: "Paid only", url: `${receiverUrl}/paid`, filter: [{ path: "body.type", op: "eq", value: "invoice.paid" }] });
    await createDestination(cookie, src.id, { name: "All", url: `${receiverUrl}/all` });
    const res = (await ingest(src.slug, { type: "invoice.created" })).json();
    expect(res).toMatchObject({ deliveries: 1, filtered: 1 });
    await ingest(src.slug, { type: "invoice.paid" });
    await settle();
    expect(received.filter((r) => r.path === "/paid")).toHaveLength(1);
    expect(received.filter((r) => r.path === "/all")).toHaveLength(2);
  });

  it("opens the circuit after consecutive failures and pauses deliveries", async () => {
    const { cookie } = await signUp();
    const src = await createSource(cookie);
    const dst = await createDestination(cookie, src.id, { url: `${receiverUrl}/broken`, max_attempts: 1 });
    behaviour.set("/broken", Array(10).fill(503));
    for (let i = 0; i < 5; i++) await ingest(src.slug, { i });
    for (let i = 0; i < 20 && received.length < 3; i++) await settle(200);
    await settle(200);
    const row = db.prepare("SELECT consecutive_failures, circuit_open_until FROM destinations WHERE id = ?").get(dst.id) as {
      consecutive_failures: number;
      circuit_open_until: number | null;
    };
    expect(row.consecutive_failures).toBeGreaterThanOrEqual(3);
    expect(row.circuit_open_until).toBeGreaterThan(Date.now());
    const before = received.length;
    await settle(100);
    expect(received.length).toBe(before); // nothing sent while open
    const pending = db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE status = 'pending'").get() as { n: number };
    expect(pending.n).toBeGreaterThan(0);

    // operator resets the circuit -> queued deliveries flow again
    behaviour.set("/broken", []);
    await api(cookie, "POST", `/api/destinations/${dst.id}/reset-circuit`);
    await settle();
    expect(db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE status = 'succeeded'").get()).toEqual({ n: pending.n });
  });

  it("holds deliveries while a destination is paused", async () => {
    const { cookie } = await signUp();
    const src = await createSource(cookie);
    const dst = await createDestination(cookie, src.id, { url: `${receiverUrl}/paused`, enabled: false });
    await ingest(src.slug, {});
    await settle(100);
    expect(received).toHaveLength(0);
    await api(cookie, "PATCH", `/api/destinations/${dst.id}`, { enabled: true });
    await settle();
    expect(received).toHaveLength(1);
  });

  it("recovers jobs whose worker lease expired (crash safety)", async () => {
    const { cookie } = await signUp();
    const src = await createSource(cookie);
    await createDestination(cookie, src.id, { url: `${receiverUrl}/lease` });
    await ingest(src.slug, {});
    // Simulate a worker that claimed the job and died.
    const claimed = worker.claim(10, Date.now());
    expect(claimed).toHaveLength(1);
    expect(worker.claim(10, Date.now())).toHaveLength(0); // leased: nobody else can take it
    const later = Date.now() + config.leaseMs + 1;
    const reclaimed = worker.claim(10, later);
    expect(reclaimed).toHaveLength(1);
    await worker.process(reclaimed[0]!);
    expect(received).toHaveLength(1);
  });

  it("replays an event to chosen destinations, bypassing filters", async () => {
    const { cookie } = await signUp();
    const src = await createSource(cookie);
    const dst = await createDestination(cookie, src.id, { url: `${receiverUrl}/replay`, filter: [{ path: "body.type", op: "eq", value: "never" }] });
    const { id } = (await ingest(src.slug, { type: "x" })).json();
    await settle();
    expect(received).toHaveLength(0);
    expect((await api(cookie, "POST", `/api/events/${id}/replay`, {})).statusCode).toBe(400); // filters still apply
    const res = await api(cookie, "POST", `/api/events/${id}/replay`, { destination_ids: [dst.id] });
    expect(res.json().created).toBe(1);
    await settle();
    expect(received).toHaveLength(1);
  });

  it("refuses private destinations when the SSRF guard is on", async () => {
    const strictApp = await buildApp({ db, config: { ...config, allowPrivateDestinations: false } });
    const res = await strictApp.inject({ method: "POST", url: "/api/auth/register", headers: web, payload: { email: "s@example.com", name: "S", password: "correct-horse" } });
    const cookie = `sy_session=${res.cookies[0]!.value}`;
    const src = (await strictApp.inject({ method: "POST", url: "/api/sources", headers: { ...web, cookie }, payload: { name: "x" } })).json().source;
    const dst = await strictApp.inject({
      method: "POST",
      url: `/api/sources/${src.id}/destinations`,
      headers: { ...web, cookie },
      payload: { name: "meta", url: "http://169.254.169.254/latest/meta-data" },
    });
    expect(dst.statusCode).toBe(400);
    await strictApp.close();
  });
});

describe("dashboard APIs", () => {
  it("paginates events with a keyset cursor", async () => {
    const { cookie } = await signUp();
    const src = await createSource(cookie);
    for (let i = 0; i < 7; i++) await ingest(src.slug, { i });
    const p1 = (await api(cookie, "GET", "/api/events?limit=3")).json();
    const p2 = (await api(cookie, "GET", `/api/events?limit=3&cursor=${encodeURIComponent(p1.next_cursor)}`)).json();
    const p3 = (await api(cookie, "GET", `/api/events?limit=3&cursor=${encodeURIComponent(p2.next_cursor)}`)).json();
    const ids = [...p1.events, ...p2.events, ...p3.events].map((e: { id: string }) => e.id);
    expect(ids).toHaveLength(7);
    expect(new Set(ids).size).toBe(7);
    expect(p3.next_cursor).toBeNull();
  });

  it("sends signed test events through the real ingest path", async () => {
    const { cookie } = await signUp();
    for (const verification of ["github", "stripe", "standard", "hmac_sha256"]) {
      const src = await createSource(cookie, { name: verification, verification });
      const res = (await api(cookie, "POST", `/api/sources/${src.id}/test-event`, { count: 2 })).json();
      expect(res.results.map((r: { status: number }) => r.status)).toEqual([202, 202]);
      const unsigned = (await api(cookie, "POST", `/api/sources/${src.id}/test-event`, { unsigned: true })).json();
      expect(unsigned.results[0].status).toBe(401);
    }
  });

  it("reports overview metrics", async () => {
    const { cookie } = await signUp();
    const src = await createSource(cookie);
    await createDestination(cookie, src.id, { url: `${receiverUrl}/m` });
    for (let i = 0; i < 4; i++) await ingest(src.slug, {});
    await settle();
    const m = (await api(cookie, "GET", "/api/metrics/overview")).json();
    expect(m.events.total).toBe(4);
    expect(m.series).toHaveLength(96);
    expect(m.deliveries.succeeded).toBe(4);
    expect(m.deliveries.success_rate).toBe(1);
    expect(m.latency_ms.p50).toBeTypeOf("number");
    expect(m.destinations[0].circuit).toBe("closed");
  });

  it("keeps generated secrets in the right format", async () => {
    const { cookie } = await signUp();
    const src = await createSource(cookie, { name: "std", verification: "standard" });
    expect(src.signing_secret).toMatch(/^whsec_/);
    expect(generateStandardSecret()).toMatch(/^whsec_/);
    const rotated = (await api(cookie, "POST", `/api/sources/${src.id}/rotate-secret`)).json().source;
    expect(rotated.signing_secret).not.toBe(src.signing_secret);
  });
});
