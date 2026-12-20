# Switchyard: portfolio kit

## GitHub repository description

> Self-hosted webhook gateway: verifies GitHub/Stripe/Standard Webhooks signatures, persists every event, and delivers with jittered retries, a dead-letter queue, circuit breakers and a live SSE dashboard. TypeScript · Fastify · SQLite · React.

## GitHub topics

`webhooks` · `typescript` · `fastify` · `event-driven` · `react`

(Good alternates: `sqlite`, `server-sent-events`, `developer-tools`.)

## Resume bullets

- Built **Switchyard**, a self-hosted webhook gateway (TypeScript, Fastify, SQLite, React). It verifies GitHub, Stripe and Standard Webhooks HMAC signatures on raw request bytes and stores each event and its fan-out jobs in a single transaction, so an accepted event is never lost.
- Designed a crash-safe, horizontally scalable delivery engine on a SQLite-backed queue using atomic lease-based claims (`UPDATE … RETURNING`), exponential backoff with full jitter, `Retry-After` handling, per-destination circuit breakers and a dead-letter queue with replay. Verified that multiple worker processes never double-deliver.
- Shipped a real-time operations dashboard with Server-Sent Events fed by a cross-process change feed, EWMA-based traffic anomaly detection and p95/p99 latency. Hardened the app with SSRF protection, CSRF defence, scrypt-hashed passwords, tenant isolation and rate limiting, covered by 53 unit and integration tests in CI.

## 60-second interview explanation

"Every app that integrates with Stripe or GitHub has to receive webhooks, and the naïve version loses events. You do the work
inside the request, your service is slow or down, the provider times out, and the event is gone. Switchyard sits in front of
your services and makes that reliable.

When a webhook arrives, I verify the signature against the raw bytes. Re-serialising the JSON would break the HMAC. Then, in
one SQLite transaction, I store the event and create one delivery row per destination whose filter rules match, and only then
return 202. That delivery table *is* the queue. Workers claim rows with a single atomic `UPDATE … RETURNING` that sets a lease,
so several worker processes can run at once, and if one crashes mid-request its lease expires and another worker picks the job
up. Failures retry with exponential backoff and full jitter. 4xx responses go straight to the dead-letter queue because
retrying won't help. A circuit breaker pauses an endpoint after five straight failures so it doesn't burn every event's retry
budget.

The dashboard is live over Server-Sent Events. The tricky part was that workers can be separate processes, so instead of an
in-memory event bus everything writes to a small change-feed table that the SSE hub tails with one query for all clients. I
also flag unusual traffic with an EWMA z-score.

The trade-off I'd raise is SQLite: one writer at a time. That's plenty for a single node, and the claim query maps directly to
Postgres `FOR UPDATE SKIP LOCKED` if it needed to scale further."

## Likely follow-up questions (and short answers)

- **Exactly-once?** No, and nobody offers it over HTTP. Delivery is at-least-once, and each request carries a stable `webhook-id` the receiver deduplicates on.
- **Why full jitter?** Without it, every delivery that failed during an outage retries at the same moment and knocks the recovering service over again.
- **What happens if the worker dies after the POST but before recording it?** The lease expires and the job is redelivered. That's the at-least-once case, and `webhook-id` dedupe handles it.
- **How do you stop SSRF?** Destination URLs are resolved and rejected if they point at private, loopback or link-local ranges (e.g. `169.254.169.254`). The check runs at save time *and* at send time because DNS can change, and redirects are never followed.
- **Why SSE over WebSockets?** The traffic is one-way. SSE is plain HTTP, reconnects automatically, and works through proxies with no extra library.
