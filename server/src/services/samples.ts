import { randomBytes } from "node:crypto";
import type { VerificationMethod } from "../lib/signatures.js";

const pick = <T>(xs: readonly T[]): T => xs[Math.floor(Math.random() * xs.length)] as T;
const hex = (n: number) => randomBytes(n).toString("hex");

const repos = ["switchyard", "merge512", "splitmint", "codequest"] as const;
const users = ["octocat", "sachin", "riya-dev", "arjun-k"] as const;

export function githubSample() {
  const event = pick(["push", "pull_request", "issues", "release"] as const);
  const repo = pick(repos);
  const sender = pick(users);
  const base = { repository: { full_name: `${sender}/${repo}`, private: false }, sender: { login: sender } };
  const body =
    event === "push"
      ? { ref: "refs/heads/main", after: hex(20), commits: [{ id: hex(20), message: "Tighten retry jitter" }], ...base }
      : event === "pull_request"
        ? { action: pick(["opened", "closed", "synchronize"]), number: 100 + Math.floor(Math.random() * 400), pull_request: { title: "Add circuit breaker" }, ...base }
        : event === "issues"
          ? { action: pick(["opened", "labeled"]), issue: { number: Math.floor(Math.random() * 300), title: "Webhook retries stuck" }, ...base }
          : { action: "published", release: { tag_name: `v1.${Math.floor(Math.random() * 9)}.0` }, ...base };
  return { body, headers: { "x-github-event": event, "x-github-delivery": crypto.randomUUID() } };
}

export function stripeSample() {
  const type = pick(["invoice.paid", "payment_intent.succeeded", "customer.subscription.updated", "charge.refunded"] as const);
  const amount = pick([499, 1299, 2999, 9900]);
  return {
    body: {
      id: `evt_${hex(12)}`,
      object: "event",
      type,
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      data: { object: { id: `${type.split(".")[0]}_${hex(8)}`, amount, currency: "inr", customer: `cus_${hex(7)}` } },
    },
    headers: {},
  };
}

export function genericSample() {
  const type = pick(["order.created", "order.shipped", "order.cancelled", "inventory.low"] as const);
  return {
    body: {
      type,
      id: `ord_${hex(6)}`,
      occurred_at: new Date().toISOString(),
      data: {
        total: Math.round(Math.random() * 500000) / 100,
        items: 1 + Math.floor(Math.random() * 5),
        region: pick(["ap-south-1", "eu-west-1", "us-east-1"]),
        priority: pick(["standard", "express"]),
      },
    },
    headers: { "idempotency-key": crypto.randomUUID() },
  };
}

export function sampleFor(method: VerificationMethod) {
  if (method === "github") return githubSample();
  if (method === "stripe") return stripeSample();
  return genericSample();
}
