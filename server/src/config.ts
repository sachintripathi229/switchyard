import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Load the repo-root .env (if present) without a dotenv dependency. Real environment variables win.
const rootEnv = fileURLToPath(new URL("../../.env", import.meta.url));
if (existsSync(rootEnv) && process.env.NODE_ENV !== "test") process.loadEnvFile(rootEnv);

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Environment variable ${name} must be a number, got "${raw}"`);
  return n;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return ["1", "true", "yes", "on"].includes(raw.toLowerCase());
}

export interface Config {
  env: "development" | "production" | "test";
  port: number;
  host: string;
  publicUrl: string;
  databasePath: string;
  webDist: string;
  workerEnabled: boolean;
  workerConcurrency: number;
  workerPollMs: number;
  leaseMs: number;
  backoffBaseMs: number;
  backoffCapMs: number;
  circuitThreshold: number;
  circuitCooldownMs: number;
  allowPrivateDestinations: boolean;
  sessionTtlMs: number;
  maxBodyBytes: number;
  sinkEnabled: boolean;
  seedOnStart: boolean;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const env = (process.env.NODE_ENV ?? "development") as Config["env"];
  const port = int("PORT", 4000);
  const base: Config = {
    env,
    port,
    host: process.env.HOST ?? "0.0.0.0",
    // RENDER_EXTERNAL_URL is set automatically on Render, so the public link works with zero config there.
    publicUrl: (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${port}`).replace(/\/$/, ""),
    databasePath: process.env.DATABASE_PATH === ":memory:" ? ":memory:" : resolve(process.env.DATABASE_PATH ?? fileURLToPath(new URL("../data/switchyard.db", import.meta.url))),
    webDist: resolve(process.env.WEB_DIST ?? fileURLToPath(new URL("../../web/dist", import.meta.url))),
    workerEnabled: bool("WORKER_ENABLED", true),
    workerConcurrency: int("WORKER_CONCURRENCY", 8),
    workerPollMs: int("WORKER_POLL_MS", 500),
    leaseMs: int("WORKER_LEASE_MS", 30_000),
    backoffBaseMs: int("BACKOFF_BASE_MS", 2_000),
    backoffCapMs: int("BACKOFF_CAP_MS", 10 * 60_000),
    circuitThreshold: int("CIRCUIT_THRESHOLD", 5),
    circuitCooldownMs: int("CIRCUIT_COOLDOWN_MS", 30_000),
    allowPrivateDestinations: bool("ALLOW_PRIVATE_DESTINATIONS", env !== "production"),
    sessionTtlMs: int("SESSION_TTL_HOURS", 24 * 14) * 3_600_000,
    maxBodyBytes: int("MAX_BODY_BYTES", 1_048_576),
    sinkEnabled: bool("SINK_ENABLED", env !== "production"),
    seedOnStart: bool("SEED_ON_START", false),
  };
  return { ...base, ...overrides };
}
