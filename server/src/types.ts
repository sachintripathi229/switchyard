import type { VerificationMethod } from "./lib/signatures.js";

export interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  created_at: number;
}

export interface SourceRow {
  id: string;
  owner_id: string;
  name: string;
  slug: string;
  verification: VerificationMethod;
  signing_secret: string | null;
  signature_header: string | null;
  idempotency_header: string | null;
  rate_limit_per_min: number;
  created_at: number;
}

export interface DestinationRow {
  id: string;
  source_id: string;
  name: string;
  url: string;
  filter_json: string;
  max_attempts: number;
  timeout_ms: number;
  signing_secret: string;
  enabled: number;
  consecutive_failures: number;
  circuit_open_until: number | null;
  created_at: number;
}

export interface EventRow {
  id: string;
  source_id: string;
  received_at: number;
  method: string;
  headers_json: string;
  body: string;
  content_type: string | null;
  size_bytes: number;
  source_ip: string | null;
  verified: number;
  verification_error: string | null;
  idempotency_key: string | null;
}

export type DeliveryStatus = "pending" | "delivering" | "succeeded" | "dead" | "filtered";

export interface DeliveryRow {
  id: string;
  event_id: string;
  destination_id: string;
  status: DeliveryStatus;
  attempt_count: number;
  next_attempt_at: number | null;
  lease_until: number | null;
  last_status_code: number | null;
  last_error: string | null;
  created_at: number;
  updated_at: number;
  completed_at: number | null;
}

export interface AttemptRow {
  id: number;
  delivery_id: string;
  attempt_no: number;
  started_at: number;
  duration_ms: number;
  status_code: number | null;
  error: string | null;
  response_snippet: string | null;
}
