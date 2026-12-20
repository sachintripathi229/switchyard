export type Verification = "none" | "hmac_sha256" | "github" | "stripe" | "standard";
export type DeliveryStatus = "pending" | "delivering" | "succeeded" | "dead" | "filtered";

export interface User {
  id: string;
  email: string;
  name: string;
}

export interface Source {
  id: string;
  name: string;
  slug: string;
  ingest_url: string;
  verification: Verification;
  signing_secret: string | null;
  signature_header: string | null;
  idempotency_header: string | null;
  rate_limit_per_min: number;
  created_at: number;
  destination_count?: number;
  events_24h?: number;
  last_event_at?: number | null;
}

export interface FilterRule {
  path: string;
  op: "eq" | "neq" | "exists" | "contains" | "in";
  value?: string | number | boolean | Array<string | number>;
}

export interface Destination {
  id: string;
  source_id: string;
  name: string;
  url: string;
  filter: FilterRule[];
  max_attempts: number;
  timeout_ms: number;
  signing_secret: string;
  enabled: boolean;
  consecutive_failures: number;
  circuit_open_until: number | null;
  created_at: number;
  stats?: { succeeded: number; dead: number; backlog: number; filtered: number };
}

export interface EventSummary {
  id: string;
  source_id: string;
  source_name?: string;
  received_at: number;
  verified: boolean;
  verification_error: string | null;
  size_bytes: number;
  content_type: string | null;
  event_type: string | null;
  deliveries?: { succeeded: number; dead: number; pending: number; filtered: number };
}

export interface Attempt {
  id: number;
  delivery_id: string;
  attempt_no: number;
  started_at: number;
  duration_ms: number;
  status_code: number | null;
  error: string | null;
  response_snippet: string | null;
}

export interface Delivery {
  id: string;
  event_id: string;
  destination_id: string;
  status: DeliveryStatus;
  attempt_count: number;
  next_attempt_at: number | null;
  last_status_code: number | null;
  last_error: string | null;
  created_at: number;
  updated_at: number;
  completed_at: number | null;
  destination_name: string;
  destination_url: string;
  attempts?: Attempt[];
  source_id?: string;
  source_name?: string;
  received_at?: number;
  event_type?: string | null;
}

export interface EventDetail extends EventSummary {
  method: string;
  source_ip: string | null;
  idempotency_key: string | null;
  headers: Record<string, string>;
  body: string;
}

export interface SeriesPoint {
  t: number;
  total: number;
  rejected: number;
  expected: number;
  anomaly: boolean;
}

export interface DestinationHealth {
  id: string;
  name: string;
  url: string;
  source_id: string;
  source_name: string;
  enabled: boolean;
  circuit: "open" | "degraded" | "closed";
  circuit_open_until: number | null;
  consecutive_failures: number;
  success_rate: number | null;
  backlog: number;
}

export interface Overview {
  window: { start: number; end: number; bucket_ms: number };
  events: { total: number; rejected: number; anomalies: number };
  deliveries: Record<DeliveryStatus, number> & { success_rate: number | null; dead_total: number; backlog: number; attempts: number };
  latency_ms: { p50: number | null; p95: number | null; p99: number | null };
  series: SeriesPoint[];
  destinations: DestinationHealth[];
}

export interface SinkRequest {
  id: number;
  name: string;
  received_at: number;
  method: string;
  headers: Record<string, string>;
  body: string;
  responded: number;
  delay_ms: number;
}

export type FeedItem =
  | { kind: "event.received"; at: number; data: EventSummary }
  | {
      kind: "delivery.updated";
      at: number;
      data: Delivery & { duration_ms?: number };
    };
