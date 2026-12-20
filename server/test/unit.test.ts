import { describe, expect, it } from "vitest";
import { detectAnomalies, percentile } from "../src/lib/anomaly.js";
import { matchesFilter, filterSchema } from "../src/lib/filter.js";
import { newId } from "../src/lib/ids.js";
import { TokenBuckets } from "../src/lib/rateLimit.js";
import { backoffDelay, classifyResponse, parseRetryAfter } from "../src/lib/retry.js";
import { generateStandardSecret, signForMethod, signStandard, verifySignature, type VerificationMethod } from "../src/lib/signatures.js";
import { assertPublicDestination, isPrivateAddress } from "../src/lib/ssrf.js";

const body = JSON.stringify({ type: "order.created", id: "ord_1" });
const lower = (h: Record<string, string>) => Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));

describe("signature verification", () => {
  const methods: VerificationMethod[] = ["hmac_sha256", "github", "stripe", "standard"];
  for (const method of methods) {
    const secret = method === "standard" ? generateStandardSecret() : "s3cret-value";
    it(`${method}: accepts a valid signature`, () => {
      const headers = lower(signForMethod(method, secret, body, { id: "msg_1" }));
      expect(verifySignature({ method, secret, headers, rawBody: Buffer.from(body) })).toEqual({ ok: true });
    });
    it(`${method}: rejects a tampered body`, () => {
      const headers = lower(signForMethod(method, secret, body, { id: "msg_1" }));
      const res = verifySignature({ method, secret, headers, rawBody: Buffer.from(body + " ") });
      expect(res.ok).toBe(false);
    });
    it(`${method}: rejects a missing signature`, () => {
      const res = verifySignature({ method, secret, headers: {}, rawBody: Buffer.from(body) });
      expect(res).toMatchObject({ ok: false });
    });
  }

  it("stripe and standard reject stale timestamps (replay protection)", () => {
    const old = Date.now() - 10 * 60_000;
    for (const method of ["stripe", "standard"] as const) {
      const secret = method === "standard" ? generateStandardSecret() : "s3cret-value";
      const headers = lower(signForMethod(method, secret, body, { id: "msg_1", now: old }));
      const res = verifySignature({ method, secret, headers, rawBody: Buffer.from(body) });
      expect(res).toEqual({ ok: false, reason: "Timestamp outside tolerance (possible replay)" });
    }
  });

  it("standard webhooks accepts any of several space-separated signatures (secret rotation)", () => {
    const oldSecret = generateStandardSecret();
    const newSecret = generateStandardSecret();
    const a = signStandard(oldSecret, "msg_1", body);
    const b = signStandard(newSecret, "msg_1", body);
    const headers = { ...a, "webhook-signature": `${a["webhook-signature"]} ${b["webhook-signature"]}` };
    expect(verifySignature({ method: "standard", secret: newSecret, headers, rawBody: Buffer.from(body) }).ok).toBe(true);
  });

  it("'none' always passes", () => {
    expect(verifySignature({ method: "none", secret: null, headers: {}, rawBody: Buffer.alloc(0) }).ok).toBe(true);
  });
});

describe("retry policy", () => {
  it("full jitter stays within the exponential envelope and respects the cap", () => {
    const opts = { baseMs: 1000, capMs: 60_000 };
    expect(backoffDelay(1, { ...opts, random: () => 1 })).toBe(1000);
    expect(backoffDelay(4, { ...opts, random: () => 1 })).toBe(8000);
    expect(backoffDelay(20, { ...opts, random: () => 1 })).toBe(60_000);
    expect(backoffDelay(5, { ...opts, random: () => 0 })).toBe(250); // floor
    for (let i = 0; i < 200; i++) {
      const d = backoffDelay(6, opts);
      expect(d).toBeGreaterThanOrEqual(250);
      expect(d).toBeLessThanOrEqual(32_000);
    }
  });

  it("classifies responses", () => {
    expect(classifyResponse(204).kind).toBe("success");
    expect(classifyResponse(503).kind).toBe("retry");
    expect(classifyResponse(429).kind).toBe("retry");
    expect(classifyResponse(null, "ECONNREFUSED").kind).toBe("retry");
    expect(classifyResponse(404).kind).toBe("permanent");
    expect(classifyResponse(301).kind).toBe("permanent");
  });

  it("parses Retry-After in seconds and HTTP-date form", () => {
    expect(parseRetryAfter("7")).toBe(7000);
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(parseRetryAfter("Thu, 01 Jan 2026 00:00:30 GMT", now)).toBe(30_000);
    expect(parseRetryAfter("soon")).toBeNull();
    expect(parseRetryAfter(null)).toBeNull();
  });
});

describe("routing filters", () => {
  const ctx = {
    body: { type: "invoice.paid", data: { amount: 4999, tags: ["vip", "in"] } },
    headers: { "x-github-event": "push" },
  };
  it("matches eq / neq / exists / contains / in, combined with AND", () => {
    expect(matchesFilter([], ctx)).toBe(true);
    expect(matchesFilter([{ path: "body.type", op: "eq", value: "invoice.paid" }], ctx)).toBe(true);
    expect(matchesFilter([{ path: "body.data.amount", op: "eq", value: "4999" }], ctx)).toBe(true);
    expect(matchesFilter([{ path: "body.type", op: "neq", value: "invoice.paid" }], ctx)).toBe(false);
    expect(matchesFilter([{ path: "body.data.missing", op: "exists" }], ctx)).toBe(false);
    expect(matchesFilter([{ path: "body.data.tags", op: "contains", value: "vip" }], ctx)).toBe(true);
    expect(matchesFilter([{ path: "headers.x-github-event", op: "in", value: ["push", "release"] }], ctx)).toBe(true);
    expect(
      matchesFilter(
        [
          { path: "body.type", op: "eq", value: "invoice.paid" },
          { path: "headers.x-github-event", op: "eq", value: "release" },
        ],
        ctx,
      ),
    ).toBe(false);
  });
  it("validates rule paths", () => {
    expect(filterSchema.safeParse([{ path: "body.type", op: "eq", value: "x" }]).success).toBe(true);
    expect(filterSchema.safeParse([{ path: "process.env", op: "eq", value: "x" }]).success).toBe(false);
  });
});

describe("anomaly detection", () => {
  it("flags a spike against a steady baseline but not normal noise", () => {
    const series = [20, 22, 19, 21, 23, 20, 18, 22, 21, 20, 19, 95, 21, 20];
    const flagged = detectAnomalies(series).map((p, i) => (p.anomaly ? i : -1)).filter((i) => i >= 0);
    expect(flagged).toEqual([11]);
  });
  it("does not flag anything during warm-up", () => {
    expect(detectAnomalies([1, 50, 1, 50]).some((p) => p.anomaly)).toBe(false);
  });
  it("percentile uses nearest-rank", () => {
    const xs = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(xs, 50)).toBe(50);
    expect(percentile(xs, 95)).toBe(95);
    expect(percentile([], 50)).toBeNull();
  });
});

describe("token bucket", () => {
  it("allows a burst up to capacity, then refills over time", () => {
    const tb = new TokenBuckets();
    const t0 = 1_000_000;
    for (let i = 0; i < 60; i++) expect(tb.take("k", 60, t0).allowed).toBe(true);
    const denied = tb.take("k", 60, t0);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterMs).toBeGreaterThan(0);
    expect(tb.take("k", 60, t0 + 1000).allowed).toBe(true);
  });
});

describe("ids and SSRF guard", () => {
  it("ids are prefixed and sort by creation time", () => {
    const a = newId("evt", 1_700_000_000_000);
    const b = newId("evt", 1_700_000_000_001);
    expect(a.startsWith("evt_")).toBe(true);
    expect(a < b).toBe(true);
  });
  it("detects private addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.5", "172.20.1.1", "169.254.169.254", "::1", "fd00::1", "::ffff:10.0.0.1"])
      expect(isPrivateAddress(ip)).toBe(true);
    for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700::1111"]) expect(isPrivateAddress(ip)).toBe(false);
  });
  it("blocks private destinations unless allowed", async () => {
    await expect(assertPublicDestination("http://127.0.0.1:9000/x", false)).rejects.toThrow(/private/);
    await expect(assertPublicDestination("http://169.254.169.254/latest", false)).rejects.toThrow(/private/);
    await expect(assertPublicDestination("ftp://example.com", true)).rejects.toThrow(/http/);
    await expect(assertPublicDestination("http://127.0.0.1:9000/x", true)).resolves.toBeUndefined();
  });
});
