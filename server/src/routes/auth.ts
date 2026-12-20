import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { currentUser, SESSION_COOKIE } from "../app.js";
import { HttpError } from "../lib/errors.js";
import { newId, randomToken } from "../lib/ids.js";
import { hashPassword, sha256, verifyPassword } from "../lib/passwords.js";
import type { UserRow } from "../types.js";

const credentials = z.object({
  email: z.email("Enter a valid email address").max(254).transform((s) => s.trim().toLowerCase()),
  password: z.string().min(8, "Password must be at least 8 characters").max(200),
});
const registration = credentials.extend({ name: z.string().trim().min(1, "Name is required").max(80) });

// A real hash, computed once, so a login for an unknown email costs the same as a wrong password.
const dummyHash = hashPassword("timing-equaliser-not-a-real-password");

export async function authRoutes(app: FastifyInstance) {
  const { db, config, buckets } = app.ctx;

  function startSession(reply: FastifyReply, userId: string) {
    const token = randomToken(32);
    const now = Date.now();
    db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)").run(
      sha256(token),
      userId,
      now + config.sessionTtlMs,
      now,
    );
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND expires_at < ?").run(userId, now);
    reply.setCookie(SESSION_COOKIE, token, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: config.env === "production",
      maxAge: Math.floor(config.sessionTtlMs / 1000),
    });
  }

  function limit(ip: string) {
    const r = buckets.take(`auth:${ip}`, 20);
    if (!r.allowed) throw new HttpError(429, "Too many attempts. Try again in a minute.", "rate_limited");
  }

  app.post("/api/auth/register", async (req, reply) => {
    limit(req.ip);
    const input = registration.parse(req.body);
    const exists = db.prepare("SELECT 1 FROM users WHERE email = ?").get(input.email);
    if (exists) throw new HttpError(409, "An account with this email already exists", "email_taken");
    const user = { id: newId("usr"), email: input.email, name: input.name };
    db.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)").run(
      user.id,
      user.email,
      user.name,
      await hashPassword(input.password),
      Date.now(),
    );
    startSession(reply, user.id);
    return reply.code(201).send({ user });
  });

  app.post("/api/auth/login", async (req, reply) => {
    limit(req.ip);
    const input = credentials.parse(req.body);
    const row = db.prepare("SELECT * FROM users WHERE email = ?").get(input.email) as UserRow | undefined;
    const ok = await verifyPassword(input.password, row?.password_hash ?? (await dummyHash));
    if (!row || !ok) throw new HttpError(401, "Email or password is incorrect", "invalid_credentials");
    startSession(reply, row.id);
    return { user: { id: row.id, email: row.email, name: row.name } };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  app.get("/api/auth/me", async (req) => ({ user: currentUser(req) }));
}
