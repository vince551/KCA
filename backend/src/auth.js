import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import argon2 from "argon2";
import { z } from "zod";

const loginSchema = z.object({
  identifier: z.string().trim().min(3).max(200),
  secret: z.string().min(8).max(256)
});

const SESSION_COOKIE = "sauti_yetu_session";
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const IDLE_TTL_MINUTES = 30;

function digest(value) {
  return createHash("sha256").update(value).digest();
}

function fingerprint(secret, value) {
  return createHmac("sha256", secret).update(value).digest();
}

function readCookie(request, name) {
  const header = request.headers.cookie || "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) {
      try { return decodeURIComponent(part.slice(index + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

function safeEqual(left, right) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function cookieOptions(production, maxAge) {
  return {
    httpOnly: true,
    secure: production,
    sameSite: "strict",
    path: "/",
    maxAge
  };
}

export function createAuthRouter({ pool, production = false, fingerprintSecret = "" }) {
  const router = (awaitImportExpressRouter());
  const configured = Boolean(pool && fingerprintSecret.length >= 32);

  router.post("/login", async (request, response) => {
    if (!configured) return response.status(503).json({ error: "authentication_not_configured" });
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: "invalid_request" });

    const identifier = parsed.data.identifier.toLowerCase();
    const secret = parsed.data.secret;
    const network = request.ip || request.socket.remoteAddress || "unknown";
    const accountFingerprint = fingerprint(fingerprintSecret, identifier);
    const networkFingerprint = fingerprint(fingerprintSecret, network);

    try {
      const limits = await pool.query(
        `SELECT
          (SELECT count(*)::int FROM auth_attempts WHERE account_lookup_hash = $1 AND attempted_at > now() - interval '15 minutes') AS account_attempts,
          (SELECT count(*)::int FROM auth_attempts WHERE network_fingerprint = $2 AND attempted_at > now() - interval '15 minutes') AS network_attempts`,
        [accountFingerprint, networkFingerprint]
      );
      if (limits.rows[0].account_attempts >= 8 || limits.rows[0].network_attempts >= 30) {
        return response.status(429).json({ error: "too_many_attempts" });
      }

      const childHash = digest(identifier);
      const account = await pool.query(
        `SELECT id, role, status, email_normalized, password_hash, passphrase_hash
         FROM users
         WHERE email_normalized = $1 OR child_login_id_hash = $2
         LIMIT 1`,
        [identifier, childHash]
      );
      const user = account.rows[0];
      let valid = false;
      if (user && user.status === "active") {
        const storedHash = ["public_child", "delegate"].includes(user.role)
          ? user.passphrase_hash
          : user.password_hash;
        if (storedHash) {
          try { valid = await argon2.verify(storedHash, secret); } catch { valid = false; }
        }
      }

      await pool.query(
        "INSERT INTO auth_attempts (account_lookup_hash, network_fingerprint, succeeded) VALUES ($1, $2, $3)",
        [accountFingerprint, networkFingerprint, valid]
      );

      if (!valid) return response.status(401).json({ error: "invalid_credentials_or_pending_account" });

      const sessionToken = randomBytes(32).toString("base64url");
      const csrfToken = randomBytes(32).toString("base64url");
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
      await pool.query(
        `INSERT INTO auth_sessions (user_id, token_hash, csrf_token_hash, expires_at, ip_fingerprint)
         VALUES ($1, $2, $3, $4, $5)`,
        [user.id, digest(sessionToken), digest(csrfToken), expiresAt, networkFingerprint]
      );
      await pool.query("UPDATE users SET last_login_at = now() WHERE id = $1", [user.id]);

      response.cookie(SESSION_COOKIE, sessionToken, cookieOptions(production, SESSION_TTL_MS));
      return response.status(200).json({
        user: { id: user.id, role: user.role },
        csrfToken,
        expiresAt: expiresAt.toISOString()
      });
    } catch {
      return response.status(503).json({ error: "authentication_unavailable" });
    }
  });

  router.use(async (request, response, next) => {
    const token = readCookie(request, SESSION_COOKIE);
    if (!token || !pool) return response.status(401).json({ error: "authentication_required" });
    try {
      const result = await pool.query(
        `SELECT s.id AS session_id, s.user_id, s.csrf_token_hash, s.expires_at,
                u.role, u.status
         FROM auth_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.revoked_at IS NULL
           AND s.expires_at > now()
           AND s.last_seen_at > now() - interval '${IDLE_TTL_MINUTES} minutes'
           AND u.status = 'active'
         LIMIT 1`,
        [digest(token)]
      );
      if (!result.rows[0]) {
        response.clearCookie(SESSION_COOKIE, cookieOptions(production, 0));
        return response.status(401).json({ error: "authentication_required" });
      }
      request.auth = result.rows[0];
      await pool.query("UPDATE auth_sessions SET last_seen_at = now() WHERE id = $1", [request.auth.session_id]);
      return next();
    } catch {
      return response.status(503).json({ error: "authentication_unavailable" });
    }
  });

  router.get("/me", (request, response) => {
    response.json({ user: { id: request.auth.user_id, role: request.auth.role } });
  });

  router.post("/logout", async (request, response) => {
    const supplied = request.get("x-csrf-token") || "";
    if (!supplied || !safeEqual(digest(supplied), request.auth.csrf_token_hash)) {
      return response.status(403).json({ error: "csrf_validation_failed" });
    }
    try {
      await pool.query("UPDATE auth_sessions SET revoked_at = now() WHERE id = $1", [request.auth.session_id]);
      response.clearCookie(SESSION_COOKIE, cookieOptions(production, 0));
      return response.status(200).json({ status: "signed_out" });
    } catch {
      return response.status(503).json({ error: "authentication_unavailable" });
    }
  });

  return router;
}

function awaitImportExpressRouter() {
  // Express is injected through this tiny lazy import-free factory to keep the
  // router's dependencies explicit in tests and in the application entrypoint.
  return createRouter();
}

import express from "express";
const createRouter = () => express.Router();
