import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export type VerificationMethod = "none" | "hmac_sha256" | "github" | "stripe" | "standard";

export type Headers = Record<string, string | undefined>;

export interface VerifyInput {
  method: VerificationMethod;
  secret: string | null;
  headers: Headers; // lower-cased keys
  rawBody: Buffer;
  signatureHeader?: string | null;
  now?: number;
  toleranceSec?: number;
}

export type VerifyResult = { ok: true } | { ok: false; reason: string };

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function hmacHex(secret: string | Buffer, payload: string | Buffer): string {
  return createHmac("sha256", secret).update(payload).digest("hex");
}

export function hmacBase64(secret: string | Buffer, payload: string | Buffer): string {
  return createHmac("sha256", secret).update(payload).digest("base64");
}

/** Standard Webhooks secrets look like `whsec_<base64>`; the HMAC key is the decoded bytes. */
export function standardSecretKey(secret: string): Buffer {
  return Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
}

export function generateStandardSecret(): string {
  return `whsec_${randomBytes(24).toString("base64")}`;
}

export function verifySignature(input: VerifyInput): VerifyResult {
  const { method, secret, headers, rawBody } = input;
  const now = input.now ?? Date.now();
  const tolerance = input.toleranceSec ?? 300;
  if (method === "none") return { ok: true };
  if (!secret) return { ok: false, reason: "Source has verification enabled but no signing secret" };

  switch (method) {
    case "hmac_sha256": {
      const name = (input.signatureHeader ?? "x-signature").toLowerCase();
      const given = headers[name];
      if (!given) return { ok: false, reason: `Missing ${name} header` };
      const sig = given.replace(/^sha256=/i, "").trim();
      return safeEqual(sig, hmacHex(secret, rawBody)) ? { ok: true } : { ok: false, reason: "Signature mismatch" };
    }
    case "github": {
      const given = headers["x-hub-signature-256"];
      if (!given) return { ok: false, reason: "Missing X-Hub-Signature-256 header" };
      return safeEqual(given.trim(), `sha256=${hmacHex(secret, rawBody)}`)
        ? { ok: true }
        : { ok: false, reason: "Signature mismatch" };
    }
    case "stripe": {
      const given = headers["stripe-signature"];
      if (!given) return { ok: false, reason: "Missing Stripe-Signature header" };
      const parts = given.split(",").map((p) => p.trim().split("=") as [string, string]);
      const t = parts.find(([k]) => k === "t")?.[1];
      const v1s = parts.filter(([k]) => k === "v1").map(([, v]) => v);
      if (!t || v1s.length === 0) return { ok: false, reason: "Malformed Stripe-Signature header" };
      if (Math.abs(now / 1000 - Number(t)) > tolerance) return { ok: false, reason: "Timestamp outside tolerance (possible replay)" };
      const expected = hmacHex(secret, `${t}.${rawBody.toString("utf8")}`);
      return v1s.some((v) => safeEqual(v, expected)) ? { ok: true } : { ok: false, reason: "Signature mismatch" };
    }
    case "standard": {
      const id = headers["webhook-id"];
      const ts = headers["webhook-timestamp"];
      const sigs = headers["webhook-signature"];
      if (!id || !ts || !sigs) return { ok: false, reason: "Missing webhook-id, webhook-timestamp or webhook-signature header" };
      if (Math.abs(now / 1000 - Number(ts)) > tolerance) return { ok: false, reason: "Timestamp outside tolerance (possible replay)" };
      const expected = hmacBase64(standardSecretKey(secret), `${id}.${ts}.${rawBody.toString("utf8")}`);
      const ok = sigs.split(" ").some((s) => {
        const [version, value] = s.split(",");
        return version === "v1" && value !== undefined && safeEqual(value, expected);
      });
      return ok ? { ok: true } : { ok: false, reason: "Signature mismatch" };
    }
  }
}

/** Produce headers that would pass `verifySignature` — used by the "send test event" feature and tests. */
export function signForMethod(
  method: VerificationMethod,
  secret: string | null,
  body: string,
  opts: { id: string; now?: number; signatureHeader?: string | null },
): Record<string, string> {
  const ts = Math.floor((opts.now ?? Date.now()) / 1000);
  if (method === "none" || !secret) return {};
  switch (method) {
    case "hmac_sha256":
      return { [(opts.signatureHeader ?? "x-signature").toLowerCase()]: `sha256=${hmacHex(secret, body)}` };
    case "github":
      return { "x-hub-signature-256": `sha256=${hmacHex(secret, body)}` };
    case "stripe":
      return { "stripe-signature": `t=${ts},v1=${hmacHex(secret, `${ts}.${body}`)}` };
    case "standard":
      return signStandard(secret, opts.id, body, opts.now);
  }
}

/** Outbound signing follows the Standard Webhooks spec (https://www.standardwebhooks.com). */
export function signStandard(secret: string, id: string, body: string, now = Date.now()): Record<string, string> {
  const ts = Math.floor(now / 1000).toString();
  const sig = hmacBase64(standardSecretKey(secret), `${id}.${ts}.${body}`);
  return { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,${sig}` };
}
