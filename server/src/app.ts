import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ZodError } from "zod";
import type { Config } from "./config.js";
import type { DB } from "./db/index.js";
import { HttpError, unauthorized } from "./lib/errors.js";
import { sha256 } from "./lib/passwords.js";
import { TokenBuckets } from "./lib/rateLimit.js";
import { authRoutes } from "./routes/auth.js";
import { eventRoutes } from "./routes/events.js";
import { publicRoutes } from "./routes/public.js";
import { sourceRoutes } from "./routes/sources.js";
import { FeedHub } from "./services/feed.js";

export interface PublicUser {
  id: string;
  email: string;
  name: string;
}

export interface AppContext {
  db: DB;
  config: Config;
  hub: FeedHub;
  buckets: TokenBuckets;
}

declare module "fastify" {
  interface FastifyInstance {
    ctx: AppContext;
  }
  interface FastifyRequest {
    user: PublicUser | null;
  }
}

export const SESSION_COOKIE = "sy_session";
export const CLIENT_HEADER = "x-switchyard-client";

export function currentUser(req: FastifyRequest): PublicUser {
  if (!req.user) throw unauthorized();
  return req.user;
}

export async function buildApp(opts: { db: DB; config: Config; logger?: boolean }): Promise<FastifyInstance> {
  const { db, config } = opts;
  const app = Fastify({
    logger: opts.logger ? { level: "info" } : false,
    bodyLimit: config.maxBodyBytes,
    trustProxy: true,
  });
  const hub = new FeedHub(db);
  app.decorate("ctx", { db, config, hub, buckets: new TokenBuckets() });
  app.decorateRequest("user", null);

  await app.register(cookie);

  // JSON parser that tolerates an empty body (e.g. POST /logout or DELETE sent with a JSON content type).
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
    const text = (body as string).trim();
    if (text === "") return done(null, undefined);
    try {
      done(null, JSON.parse(text));
    } catch {
      done(Object.assign(new Error("Request body is not valid JSON"), { statusCode: 400, code: "invalid_json" }), undefined);
    }
  });

  // Resolve the session (if any) for API routes.
  app.addHook("onRequest", async (req) => {
    if (!req.url.startsWith("/api/")) return;
    const token = req.cookies[SESSION_COOKIE];
    if (!token) return;
    const row = db
      .prepare(
        `SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .get(sha256(token), Date.now()) as PublicUser | undefined;
    req.user = row ?? null;
  });

  // CSRF defence: state-changing API calls must carry a custom header. Browsers cannot add custom
  // headers to cross-site form posts, and a cross-origin fetch with one triggers a CORS preflight we never approve.
  app.addHook("onRequest", async (req, reply) => {
    if (!req.url.startsWith("/api/") || ["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
    if (req.headers[CLIENT_HEADER] !== "web") {
      return reply.code(403).send({ error: "Missing client header", code: "csrf" });
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: err.issues[0]?.message ?? "Validation failed",
        code: "validation",
        issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }
    if (err instanceof HttpError) {
      return reply.code(err.statusCode).send({ error: err.message, code: err.code, details: err.details });
    }
    const e = err as { statusCode?: number; message?: string; code?: string };
    if (e.statusCode && e.statusCode < 500) {
      return reply.code(e.statusCode).send({ error: e.message, code: e.code ?? "error" });
    }
    req.log.error(err);
    return reply.code(500).send({ error: "Something went wrong on our side", code: "internal" });
  });

  app.get("/healthz", async () => ({ ok: true, sse_connections: hub.connectionCount }));

  await app.register(authRoutes);
  await app.register(sourceRoutes);
  await app.register(eventRoutes);
  await app.register(publicRoutes);

  if (existsSync(join(config.webDist, "index.html"))) {
    await app.register(fastifyStatic, { root: config.webDist });
    app.setNotFoundHandler((req, reply) => {
      const path = req.url.split("?")[0] ?? "";
      if (req.method === "GET" && !path.startsWith("/api/") && !path.startsWith("/in/") && !/\.[a-z0-9]+$/i.test(path)) {
        return reply.type("text/html").sendFile("index.html");
      }
      return reply.code(404).send({ error: "Not found", code: "not_found" });
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: "Not found", code: "not_found" }));
  }

  app.addHook("onReady", async () => hub.start());
  app.addHook("onClose", async () => hub.stop());
  return app;
}
