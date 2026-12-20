import type { DB } from "../db/index.js";

export type FeedKind = "event.received" | "delivery.updated";

export interface FeedMessage {
  seq: number;
  kind: FeedKind;
  payload: unknown;
  created_at: number;
}

export function publish(db: DB, ownerId: string, kind: FeedKind, payload: unknown, now = Date.now()): void {
  db.prepare("INSERT INTO feed (owner_id, kind, payload, created_at) VALUES (?, ?, ?, ?)").run(
    ownerId,
    kind,
    JSON.stringify(payload),
    now,
  );
}

type Listener = (msg: FeedMessage) => void;

/**
 * Tails the `feed` table and fans messages out to subscribed SSE connections.
 * One query per tick serves every connected client, and because the feed lives in the
 * database, updates written by a separate worker process reach the dashboard too.
 */
export class FeedHub {
  private listeners = new Map<string, Set<Listener>>();
  private lastSeq = 0;
  private timer: NodeJS.Timeout | null = null;
  private pruneTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: DB,
    private readonly pollMs = 400,
    private readonly retentionMs = 60 * 60_000,
  ) {}

  start(): void {
    this.lastSeq = this.currentSeq();
    this.timer = setInterval(() => this.poll(), this.pollMs);
    this.pruneTimer = setInterval(() => this.prune(), 60_000);
    this.timer.unref();
    this.pruneTimer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    this.timer = this.pruneTimer = null;
  }

  subscribe(ownerId: string, listener: Listener): () => void {
    let set = this.listeners.get(ownerId);
    if (!set) this.listeners.set(ownerId, (set = new Set()));
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(ownerId);
    };
  }

  get connectionCount(): number {
    let n = 0;
    for (const s of this.listeners.values()) n += s.size;
    return n;
  }

  poll(): void {
    if (this.listeners.size === 0) {
      this.lastSeq = this.currentSeq();
      return;
    }
    const rows = this.db
      .prepare("SELECT seq, owner_id, kind, payload, created_at FROM feed WHERE seq > ? ORDER BY seq LIMIT 1000")
      .all(this.lastSeq) as Array<{ seq: number; owner_id: string; kind: FeedKind; payload: string; created_at: number }>;
    for (const row of rows) {
      this.lastSeq = row.seq;
      const set = this.listeners.get(row.owner_id);
      if (!set) continue;
      const msg: FeedMessage = { seq: row.seq, kind: row.kind, payload: JSON.parse(row.payload), created_at: row.created_at };
      for (const l of set) l(msg);
    }
  }

  prune(now = Date.now()): void {
    this.db.prepare("DELETE FROM feed WHERE created_at < ?").run(now - this.retentionMs);
  }

  private currentSeq(): number {
    return (this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS s FROM feed").get() as { s: number }).s;
  }
}
