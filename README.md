<div align="center">

# Switchyard

**A self-hosted webhook gateway.** It verifies every inbound webhook, stores it durably, routes it to your services with retries,
a dead-letter queue and circuit breakers, and shows the whole pipeline live.

live site - https://switchyard-wlgk.onrender.com


`TypeScript` · `Fastify` · `SQLite (WAL)` · `React` · `Server-Sent Events` · zero paid services

![Overview dashboard](docs/screenshots/overview.png)

</div>

---

## Why this exists

Every product that integrates with GitHub, Stripe, Shopify or Slack ends up writing the same fragile code: a webhook endpoint
that checks a signature, does some work inline, and quietly loses events whenever a downstream service is slow or down.
Hosted tools such as Hookdeck and Svix solve this for a monthly fee. **Switchyard is a free, self-hostable version** of that
infrastructure. Point your providers at it, and it guarantees that every event is:

1. **Verified**: GitHub, Stripe, Standard Webhooks and generic HMAC signatures, checked against the raw bytes, with replay windows.
2. **Persisted** before Switchyard sends any response, so nothing is lost if a downstream service is down.
3. **Routed** to one or more destinations, with per-destination filter rules on body or header fields.
4. **Delivered at least once**, with exponential backoff and full jitter, `Retry-After` support, and a dead-letter queue.
5. **Observable**: a live dashboard, per-attempt timelines, replay, and anomaly detection on traffic volume.

It is designed to run on a laptop or a free-tier VM with **no external services, API keys or paid infrastructure**.

## Features

| | |
|---|---|
| **Signature verification** | GitHub (`X-Hub-Signature-256`), Stripe (`Stripe-Signature` + 5 min tolerance), [Standard Webhooks](https://www.standardwebhooks.com) (with multi-signature secret rotation), generic HMAC-SHA256 with a configurable header. Timing-safe comparisons. Failed events are quarantined for inspection, never forwarded. |
| **Durable queue** | The `deliveries` table *is* the queue. Workers atomically claim jobs with a lease (`UPDATE … RETURNING`). If a worker crashes, its lease expires and the job is re-claimed. Run any number of worker processes. |
| **Retry policy** | Exponential backoff with full jitter, a cap, honouring `Retry-After`. 5xx, 408, 429 and network errors are retried; other 4xx responses are treated as permanent and dead-lettered immediately. |
| **Circuit breaker** | After N consecutive failures a destination is paused for a cooldown, so a dead endpoint doesn't burn every event's retry budget. You can close the circuit manually from the dashboard. |
| **Dead-letter queue** | Inspect, select and requeue failed deliveries with a fresh retry budget. The full attempt history is kept. |
| **Routing filters** | `eq / neq / in / contains / exists` rules on `body.*` and `headers.*` paths, combined with AND. Filtered deliveries are recorded so you can see *why* something wasn't sent. |
| **Replay** | Re-send any event to all matching destinations, or force it to specific ones. |
| **Idempotency** | Optional per-source dedupe header (e.g. `X-GitHub-Delivery`) backed by a partial unique index, which is safe under concurrent requests. |
| **Outbound signing** | Every delivery is signed with Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature`) so receivers can verify it and deduplicate on retries. |
| **Live dashboard** | Server-Sent Events stream. Throughput chart with EWMA anomaly detection, p50/p95/p99 latency, destination health, a live activity feed, and an animated routing map per source. |
| **Test receiver** | A built-in `/sink/:name` endpoint with configurable failure rate, status and latency, so you can demo the whole pipeline (retries, DLQ, circuit breaker) offline. |
| **Security** | scrypt password hashing, httpOnly SameSite session cookies storing only a token hash, a CSRF header check, tenant isolation on every query, an SSRF guard for destination URLs (blocks private, loopback and cloud-metadata ranges; redirects are never followed), header redaction, per-source and auth rate limits. |

<table>
<tr>
<td><img src="docs/screenshots/source-routing.png" alt="Source routing map"/></td>
<td><img src="docs/screenshots/event-detail.png" alt="Event detail with deliveries"/></td>
</tr>
<tr>
<td><img src="docs/screenshots/dead-letters.png" alt="Dead-letter queue"/></td>
<td><img src="docs/screenshots/test-receiver.png" alt="Built-in test receiver"/></td>
</tr>
</table>

## Quick start

Requires **Node.js 20.12+** (22 recommended). No database server, Docker or API keys needed.

```bash
git clone https://github.com/sachintripathi229/switchyard.git
cd switchyard
npm install
npm run seed        # demo account + 24h of realistic traffic history
npm run dev         # API on :4000, dashboard on http://localhost:5173
```

Sign in with **`demo@switchyard.dev` / `switchyard-demo`** (the sign-in page has a "Fill in" button), or create your own account.

Then open any source and press **Send test event** or **Burst ×10**. The events go through the real public endpoint with valid
signatures. You'll see them verified, routed, retried against the flaky test receiver and dead-lettered, all live.

### Production build

```bash
npm run build       # type-checks and bundles the dashboard, compiles the server
npm start           # one process serves the API, the dashboard and the in-process worker on :4000
```

### Scaling out workers

```bash
WORKER_ENABLED=false npm start   # API only
npm run worker                   # start as many of these as you like
```

Workers coordinate only through the database: leases prevent double-claiming, and the live dashboard still updates because
every process writes to a shared change feed that the SSE hub tails.

### Sending real webhooks

Copy a source's ingest URL into your provider (GitHub → Settings → Webhooks, Stripe → Developers → Webhooks, …) along with its
signing secret. To reach a local machine from the internet, use any free tunnel (for example `cloudflared tunnel --url
http://localhost:4000`) and set `PUBLIC_URL` to the tunnel address.

## Architecture

```mermaid
flowchart LR
    P[Providers<br/>GitHub · Stripe · any HTTP] -->|POST /in/:slug| I

    subgraph API[Fastify API process]
      I[Ingest<br/>raw-body parser · rate limit<br/>signature verify · idempotency]
      R[REST API<br/>auth · sources · events · DLQ]
      H[SSE hub<br/>tails change feed]
    end

    I -->|1 transaction| DB[(SQLite · WAL<br/>events · deliveries queue<br/>attempts · feed)]
    R <--> DB
    DB --> H -->|text/event-stream| UI[React dashboard]
    UI -->|JSON + CSRF header| R

    subgraph Workers[Delivery workers · 1..N processes]
      W[claim with lease → POST signed request<br/>→ settle: success · retry w/ jitter · dead<br/>→ circuit breaker]
    end
    DB <-->|UPDATE … RETURNING| W
    W -->|Standard Webhooks signature| D[Your services]
```

**Request path.** `/in/:slug` uses a raw-buffer content parser so HMACs are computed over the exact bytes the provider signed.
In one SQLite transaction, Switchyard stores the event, evaluates each destination's filters, inserts one delivery row per
destination (`pending` or `filtered`), and appends to the change feed. Only then does the provider get `202`.

**Delivery path.** A worker claims due rows:

```sql
UPDATE deliveries SET status = 'delivering', lease_until = :now + :lease
WHERE id IN (SELECT … WHERE destination enabled AND circuit closed
               AND ((status = 'pending' AND next_attempt_at <= :now)
                 OR (status = 'delivering' AND lease_until < :now))   -- crash recovery
             ORDER BY next_attempt_at LIMIT :free_slots)
RETURNING id
```

It then sends the request with a hard timeout and settles the result in a transaction: it records the attempt, moves the row to
`succeeded`, back to `pending` with a jittered `next_attempt_at`, or to `dead`, and updates the destination's circuit breaker.
Delivery is **at-least-once**, and receivers deduplicate on `webhook-id`.

**Live updates.** The API and workers can be separate processes, so an in-memory event bus isn't enough. Every state change is
appended to a `feed` table. The SSE hub runs one cursor query per tick for all connected clients and fans the results out
per tenant. Feed rows are pruned after an hour.

**Anomaly detection.** Inbound volume is bucketed into 15-minute intervals. Each bucket is scored against an exponentially
weighted moving mean and variance of the buckets *before* it (with a Poisson-style variance floor so quiet traffic doesn't
flag every blip). Buckets with |z| ≥ 3 after warm-up are flagged on the chart.

### Design decisions

| Decision | Why |
|---|---|
| **SQLite instead of Postgres + Redis** | Zero setup and zero cost. WAL mode allows concurrent readers alongside one writer, and the queue claim is a single atomic statement. For far more traffic, the same schema and claim query port directly to Postgres with `FOR UPDATE SKIP LOCKED`. |
| **Database-backed queue** | Events and their delivery jobs are committed in the same transaction, so a job can never exist without its event and an accepted event can never lack its jobs. |
| **SSE instead of WebSockets** | The dashboard only needs server-to-client updates. SSE is plain HTTP, reconnects automatically and needs no extra library. |
| **Full jitter backoff** | Spreads retries from many failed deliveries so a recovering endpoint isn't hit by a synchronized wave. |
| **Custom-header CSRF defence** | Cookies are `SameSite=Lax`, and every mutating request must carry `X-Switchyard-Client`. Cross-site forms cannot set it, and a cross-origin `fetch` would need a CORS preflight that the server never approves. |
| **Colour means state only** | The UI is graphite and paper. Green, amber, red and blue appear *only* as signal states (delivered, retrying, failed, informational), the way lamps work on a real rail yard. Any colour on screen is information. |

## Project structure

```
server/
  src/
    app.ts                 Fastify app: auth hook, CSRF check, error handling, static hosting
    config.ts              typed env config (loads .env without dependencies)
    db/                    connection pragmas + versioned migrations
    lib/                   pure, unit-tested logic
      signatures.ts          GitHub / Stripe / Standard Webhooks / HMAC verify + sign
      retry.ts               full-jitter backoff, response classification, Retry-After
      filter.ts              routing rule schema + matcher
      anomaly.ts             EWMA anomaly detection, percentiles
      rateLimit.ts           token buckets
      ssrf.ts                private-address guard
      passwords.ts           scrypt hashing
    services/
      ingest.ts              verify → persist → fan out (one transaction)
      delivery.ts            leased worker, settle logic, circuit breaker
      feed.ts                change feed + SSE hub
      metrics.ts             overview aggregation
      ops.ts                 replay, DLQ requeue
    routes/                auth · sources/destinations · events/deliveries/metrics/stream · public ingest + sink
    server.ts / worker.ts  entry points with graceful shutdown (drain in-flight deliveries)
    seed.ts                demo data generated through the real ingest path
  test/                    unit + integration tests (Vitest, real HTTP receiver)
web/
  src/
    api/                   typed fetch client + API types
    hooks/                 auth context, SSE live provider
    components/            design-system primitives, chart, yard map, forms
    pages/                 overview · sources · source detail · events · event detail · dead letters · test receiver
    styles/app.css         design tokens + components (no CSS framework)
```

## API

Every `/api/*` route except `/api/auth/register`, `/api/auth/login`, `/api/auth/logout` and `/api/auth/me` requires a session
cookie. Every mutating `/api/*` request must also send `X-Switchyard-Client: web`.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/in/:slug` | **Public ingest endpoint.** `202` accepted · `200` duplicate · `401` bad signature · `429` rate limited |
| `POST` | `/api/auth/register` · `/login` · `/logout` | Session auth |
| `GET` | `/api/auth/me` | Current user |
| `GET/POST` | `/api/sources` | List / create sources |
| `GET/PATCH/DELETE` | `/api/sources/:id` | Source detail with destinations and 24h stats |
| `POST` | `/api/sources/:id/rotate-secret` · `/test-event` | Rotate the secret · send signed sample events through `/in` |
| `POST` | `/api/sources/:id/destinations` | Add a destination |
| `PATCH/DELETE` | `/api/destinations/:id` | Edit, pause or resume, delete |
| `POST` | `/api/destinations/:id/reset-circuit` · `/rotate-secret` | Operations |
| `GET` | `/api/events?status=&source_id=&search=&cursor=` | Keyset-paginated event log |
| `GET` | `/api/events/:id` | Event with headers, body, deliveries and attempts |
| `POST` | `/api/events/:id/replay` | Replay to matching or chosen destinations |
| `GET` | `/api/deliveries?status=dead` | Dead letters (or any status) |
| `POST` | `/api/deliveries/retry` | `{ids:[…]}` or `{all:true}` |
| `GET` | `/api/metrics/overview` | KPIs, 24h series with anomalies, destination health |
| `GET` | `/api/stream` | SSE: `event.received`, `delivery.updated` |
| `ANY` | `/sink/:name?fail=&status=&delay=` | Built-in test receiver (disabled in production by default) |

## Configuration

All settings are optional. See [`.env.example`](.env.example). The ones you're most likely to change:

| Variable | Default | |
|---|---|---|
| `PUBLIC_URL` | `http://localhost:4000` | Base for ingest and test-receiver URLs |
| `DATABASE_PATH` | `server/data/switchyard.db` | SQLite file |
| `WORKER_ENABLED` / `WORKER_CONCURRENCY` | `true` / `8` | In-process worker |
| `BACKOFF_BASE_MS` / `BACKOFF_CAP_MS` | `2000` / `600000` | Retry curve |
| `CIRCUIT_THRESHOLD` / `CIRCUIT_COOLDOWN_MS` | `5` / `30000` | Circuit breaker |
| `ALLOW_PRIVATE_DESTINATIONS` | `true` in dev, `false` in prod | SSRF guard |
| `SINK_ENABLED` | `true` in dev, `false` in prod | Test receiver |

## Testing

```bash
npm test            # 53 Vitest tests: unit + integration
npm run typecheck   # server + web
npm run lint        # ESLint (typescript-eslint, react-hooks)
```

The integration suite starts the real Fastify app against an in-memory SQLite database and a real local HTTP receiver whose
responses are scripted per test. It covers:

- auth, session hashing, CSRF, and **tenant isolation** (one user cannot read, replay or delete another's resources)
- signature verification for every scheme, raw-byte fidelity, replay windows, and quarantining of bad signatures
- idempotent ingest, header redaction, and per-source rate limiting
- delivery with a **verifiable outbound signature**, retry-then-success, dead-lettering then manual requeue, permanent 4xx
- routing filters, pausing a destination, opening and resetting the **circuit breaker**, and **lease expiry recovery** after a simulated worker crash
- replay, keyset pagination, metrics, and the SSRF guard (e.g. blocking `169.254.169.254`)

GitHub Actions runs type-checking, lint, tests and the production build on every push (`.github/workflows/ci.yml`).

## Deployment

**One click, free:** [![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/sachintripathi229/switchyard)

`render.yaml` sets up a free Render web service that builds the app and serves it over HTTPS at `https://<name>.onrender.com`.
The public URL is detected automatically. Free instances sleep after 15 idle minutes (the first visit after that takes about a
minute to wake), and their disk is wiped on restart, so `SEED_ON_START=true` recreates the demo account on every boot.


The app is a single Node process plus a SQLite file, so any free host with a persistent disk works. A multi-stage `Dockerfile`
and a `docker-compose.yml` (one API and two workers sharing a volume) are included. Behind HTTPS, set `NODE_ENV=production` so
session cookies are `Secure`, the SSRF guard is on, and the test receiver is off.

## Roadmap

- [ ] Payload transformations (JSONata) per destination
- [ ] Per-destination ordered delivery (FIFO by key)
- [ ] Teams and roles, API keys for programmatic access
- [ ] Postgres adapter (`FOR UPDATE SKIP LOCKED`) for multi-node deployments
- [ ] OpenTelemetry traces across ingest → attempt
- [ ] Event retention policies and archive export
- [ ] Playwright end-to-end suite in CI

## License

[MIT](LICENSE) © Sachin Tripathi
