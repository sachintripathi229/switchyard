export interface Migration {
  version: number;
  name: string;
  sql: string;
}

// All timestamps are integer milliseconds since the Unix epoch.
export const migrations: Migration[] = [
  {
    version: 1,
    name: "initial",
    sql: `
CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

-- Only the SHA-256 of the session token is stored, so a leaked DB cannot be replayed as cookies.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

CREATE TABLE sources (
  id                 TEXT PRIMARY KEY,
  owner_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name               TEXT NOT NULL,
  slug               TEXT NOT NULL UNIQUE,
  verification       TEXT NOT NULL DEFAULT 'none'
                     CHECK (verification IN ('none','hmac_sha256','github','stripe','standard')),
  signing_secret     TEXT,
  signature_header   TEXT,
  idempotency_header TEXT,
  rate_limit_per_min INTEGER NOT NULL DEFAULT 600,
  created_at         INTEGER NOT NULL
);
CREATE INDEX idx_sources_owner ON sources(owner_id, created_at);

CREATE TABLE destinations (
  id                   TEXT PRIMARY KEY,
  source_id            TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  name                 TEXT NOT NULL,
  url                  TEXT NOT NULL,
  filter_json          TEXT NOT NULL DEFAULT '[]',
  max_attempts         INTEGER NOT NULL DEFAULT 8,
  timeout_ms           INTEGER NOT NULL DEFAULT 10000,
  signing_secret       TEXT NOT NULL,
  enabled              INTEGER NOT NULL DEFAULT 1,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  circuit_open_until   INTEGER,
  created_at           INTEGER NOT NULL
);
CREATE INDEX idx_destinations_source ON destinations(source_id);

CREATE TABLE events (
  id                 TEXT PRIMARY KEY,
  source_id          TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  received_at        INTEGER NOT NULL,
  method             TEXT NOT NULL,
  headers_json       TEXT NOT NULL,
  body               TEXT NOT NULL,
  content_type       TEXT,
  size_bytes         INTEGER NOT NULL,
  source_ip          TEXT,
  verified           INTEGER NOT NULL,          -- 1 = passed or not required, 0 = rejected
  verification_error TEXT,
  idempotency_key    TEXT
);
CREATE INDEX idx_events_source_time ON events(source_id, received_at DESC, id DESC);
CREATE INDEX idx_events_time ON events(received_at DESC, id DESC);
CREATE UNIQUE INDEX idx_events_idempotency ON events(source_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- One row per (event, destination). This table is also the durable work queue:
-- workers claim rows by moving them to 'delivering' with a lease that expires if the worker dies.
CREATE TABLE deliveries (
  id               TEXT PRIMARY KEY,
  event_id         TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  destination_id   TEXT NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
  status           TEXT NOT NULL CHECK (status IN ('pending','delivering','succeeded','dead','filtered')),
  attempt_count    INTEGER NOT NULL DEFAULT 0,
  next_attempt_at  INTEGER,
  lease_until      INTEGER,
  last_status_code INTEGER,
  last_error       TEXT,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  completed_at     INTEGER
);
CREATE INDEX idx_deliveries_queue ON deliveries(status, next_attempt_at);
CREATE INDEX idx_deliveries_event ON deliveries(event_id);
CREATE INDEX idx_deliveries_destination ON deliveries(destination_id, status);

CREATE TABLE attempts (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  delivery_id      TEXT NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
  attempt_no       INTEGER NOT NULL,
  started_at       INTEGER NOT NULL,
  duration_ms      INTEGER NOT NULL,
  status_code      INTEGER,
  error            TEXT,
  response_snippet TEXT
);
CREATE INDEX idx_attempts_delivery ON attempts(delivery_id, attempt_no);
CREATE INDEX idx_attempts_time ON attempts(started_at);

-- Append-only change feed. Both the API and any number of worker processes write here;
-- the SSE hub tails it by sequence number, so live updates work across processes.
CREATE TABLE feed (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id   TEXT NOT NULL,
  kind       TEXT NOT NULL,
  payload    TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_feed_time ON feed(created_at);
`,
  },
];
