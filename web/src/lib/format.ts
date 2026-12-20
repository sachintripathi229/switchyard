import type { DeliveryStatus, Verification } from "../api/types";

export function relTime(ts: number, now = Date.now()): string {
  const s = Math.round((now - ts) / 1000);
  if (s < -5) return `in ${duration(-s * 1000)}`;
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${Math.round(s % 60)}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export const clock = (ts: number) =>
  new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

export const dateTime = (ts: number) =>
  new Date(ts).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

export const pct = (v: number | null | undefined, digits = 1) => (v === null || v === undefined ? "—" : `${(v * 100).toFixed(digits)}%`);

export const num = (n: number) => n.toLocaleString("en-US");

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const shortId = (id: string) => `${id.slice(0, 4)}…${id.slice(-6)}`;

export const verificationLabel: Record<Verification, string> = {
  none: "No verification",
  hmac_sha256: "HMAC-SHA256",
  github: "GitHub",
  stripe: "Stripe",
  standard: "Standard Webhooks",
};

export const statusTone: Record<DeliveryStatus, "go" | "caution" | "stop" | "info" | "off"> = {
  succeeded: "go",
  pending: "caution",
  delivering: "info",
  dead: "stop",
  filtered: "off",
};

export const statusLabel: Record<DeliveryStatus, string> = {
  succeeded: "Delivered",
  pending: "Retrying",
  delivering: "In flight",
  dead: "Failed",
  filtered: "Filtered",
};
