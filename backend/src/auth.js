import { createCipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import argon2 from "argon2";
import express from "express";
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
    sameSite: production ? "none" : "lax",
    path: "/",
    maxAge
  };
}

export function createAuthRouter({ pool, production = false, fingerprintSecret = "" }) {
  const router = express.Router();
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


  const registrationSchema = z.object({
    childName: z.string().trim().min(2).max(160),
    age: z.coerce.number().int().min(5).max(17),
    school: z.string().trim().min(2).max(200),
    subCounty: z.string().trim().min(2).max(100),
    ward: z.string().trim().min(2).max(100),
    gender: z.string().trim().max(40).optional().default(""),
    guardianName: z.string().trim().min(2).max(160),
    guardianPhone: z.string().trim().min(9).max(20),
    passphrase: z.string().min(12).max(128),
    guardianAttestation: z.literal(true)
  });

  function normalizeKenyanPhone(value) {
    const digits = value.replace(/\D/g, "");
    if (/^0[17]\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
    if (/^254[17]\d{8}$/.test(digits)) return digits;
    return null;
  }

  function encryptPhone(value, secret) {
    const key = createHash("sha256").update(secret).digest();
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
  }

  router.post("/register/child", async (request, response) => {
    if (!configured) return response.status(503).json({ error: "registration_not_configured" });
    const parsed = registrationSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: "invalid_registration" });

    const input = parsed.data;
    const phone = normalizeKenyanPhone(input.guardianPhone);
    if (!phone) return response.status(400).json({ error: "invalid_guardian_phone" });

    const network = request.ip || request.socket.remoteAddress || "unknown";
    const phoneLookup = fingerprint(fingerprintSecret, phone);
    const networkLookup = fingerprint(fingerprintSecret, network);
    const accountLookup = fingerprint(fingerprintSecret, `${input.childName.toLowerCase()}|${input.school.toLowerCase()}|${phone}`);

    let client;
    try {
      const limits = await pool.query(
        `SELECT
          (SELECT count(*)::int FROM auth_attempts WHERE account_lookup_hash = $1 AND attempted_at > now() - interval '1 hour') AS account_attempts,
          (SELECT count(*)::int FROM auth_attempts WHERE network_fingerprint = $2 AND attempted_at > now() - interval '1 hour') AS network_attempts`,
        [accountLookup, networkLookup]
      );
      if (limits.rows[0].account_attempts >= 3 || limits.rows[0].network_attempts >= 10) {
        return response.status(429).json({ error: "registration_rate_limited" });
      }

      const duplicate = await pool.query(
        `SELECT 1 FROM users
         WHERE lower(full_name) = lower($1) AND school = $2
           AND guardian_phone_lookup_hash = $3
         LIMIT 1`,
        [input.childName, input.school, phoneLookup]
      );
      if (duplicate.rowCount) return response.status(409).json({ error: "application_already_exists" });

      const passphraseHash = await argon2.hash(input.passphrase, { type: argon2.argon2id });
      const loginId = `SY-${randomBytes(4).toString("hex").toUpperCase()}`;
      const loginIdHash = digest(loginId.toLowerCase());
      const encryptedPhone = encryptPhone(phone, fingerprintSecret);
      client = await pool.connect();
      await client.query("BEGIN");
      const created = await client.query(
        `INSERT INTO users
          (full_name, role, status, age, gender, school, county, sub_county, ward,
           guardian_phone_lookup_hash, guardian_phone_ciphertext, passphrase_hash, child_login_id_hash)
         VALUES ($1, 'public_child', 'pending', $2, NULLIF($3, ''), $4, 'Mombasa', $5, $6, $7, $8, $9, $10)
         RETURNING id`,
        [input.childName, input.age, input.gender, input.school, input.subCounty, input.ward,
         phoneLookup, encryptedPhone, passphraseHash, loginIdHash]
      );
      const userId = created.rows[0].id;
      const consent = await client.query(
        `INSERT INTO guardian_consents
          (child_user_id, guardian_name, guardian_phone_lookup_hash, consent_text_version, status)
         VALUES ($1, $2, $3, 'mcc eas-guardian-consent-v1', 'pending')
         RETURNING id`,
        [userId, input.guardianName, phoneLookup]
      );
      await client.query(
        "INSERT INTO auth_attempts (account_lookup_hash, network_fingerprint, succeeded) VALUES ($1, $2, true)",
        [accountLookup, networkLookup]
      );
      await client.query(
        `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata)
         VALUES (NULL, 'child_application_submitted', 'guardian_consent', $1, $2::jsonb)`,
        [consent.rows[0].id, JSON.stringify({ account_role: "public_child", consent_text_version: "mcc eas-guardian-consent-v1" })]
      );
      await client.query("COMMIT");
      return response.status(201).json({
        application: { id: consent.rows[0].id, status: "pending" },
        loginId,
        message: "Application received. The account remains inactive until a coordinator reviews the guardian consent."
      });
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({ error: "registration_unavailable" });
    } finally {
      client?.release();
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
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
        const supplied = request.get("x-csrf-token") || "";
        if (!supplied || !safeEqual(digest(supplied), request.auth.csrf_token_hash)) {
          return response.status(403).json({ error: "csrf_validation_failed" });
        }
      }
      await pool.query("UPDATE auth_sessions SET last_seen_at = now() WHERE id = $1", [request.auth.session_id]);
      return next();
    } catch {
      return response.status(503).json({ error: "authentication_unavailable" });
    }
  });

  const reviewSchema = z.object({
    decision: z.enum(["approved", "rejected"]),
    reason: z.string().trim().max(500).optional().default("")
  });

  function requireCoordinator(request, response) {
    if (!["coordinator", "admin"].includes(request.auth.role)) {
      response.status(403).json({ error: "coordinator_access_required" });
      return false;
    }
    return true;
  }

  router.get("/coordinator/guardian-consents", async (request, response) => {
    if (!requireCoordinator(request, response)) return;
    try {
      const result = await pool.query(
        `SELECT gc.id, gc.child_user_id, gc.guardian_name, gc.consent_text_version,
                gc.status, gc.created_at,
                u.full_name AS child_name, u.age, u.school, u.county, u.sub_county, u.ward,
                u.role AS account_role
         FROM guardian_consents gc
         JOIN users u ON u.id = gc.child_user_id
         WHERE gc.status = 'pending'
         ORDER BY gc.created_at ASC
         LIMIT 100`
      );
      return response.json({ applications: result.rows });
    } catch {
      return response.status(503).json({ error: "consent_review_unavailable" });
    }
  });

  router.post("/coordinator/guardian-consents/:consentId/review", async (request, response) => {
    if (!requireCoordinator(request, response)) return;
    const params = z.object({ consentId: z.string().uuid() }).safeParse(request.params);
    const parsed = reviewSchema.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return response.status(400).json({ error: "invalid_review_request" });
    }

    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const selected = await client.query(
        `SELECT gc.id, gc.child_user_id, gc.status AS consent_status,
                u.role AS account_role, u.status AS account_status
         FROM guardian_consents gc
         JOIN users u ON u.id = gc.child_user_id
         WHERE gc.id = $1
         FOR UPDATE OF gc, u`,
        [params.data.consentId]
      );
      const application = selected.rows[0];
      if (!application) {
        await client.query("ROLLBACK");
        return response.status(404).json({ error: "consent_application_not_found" });
      }
      if (application.consent_status !== "pending") {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "consent_application_already_reviewed" });
      }
      if (!["public_child", "delegate"].includes(application.account_role)) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "invalid_child_account_role" });
      }

      const approved = parsed.data.decision === "approved";
      const activateAccount = approved && application.account_role === "public_child";
      await client.query(
        `UPDATE guardian_consents
         SET status = $1, reviewed_by = $2, reviewed_at = now(),
             granted_at = CASE WHEN $1 = 'approved' THEN now() ELSE NULL END
         WHERE id = $3`,
        [parsed.data.decision, request.auth.user_id, application.id]
      );
      if (activateAccount) {
        await client.query(
          "UPDATE users SET status = 'active' WHERE id = $1 AND status = 'pending'",
          [application.child_user_id]
        );
      }
      await client.query(
        `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata)
         VALUES ($1, $2, 'guardian_consent', $3, $4::jsonb)`,
        [
          request.auth.user_id,
          approved ? "guardian_consent_approved" : "guardian_consent_rejected",
          application.id,
          JSON.stringify({
            account_role: application.account_role,
            account_activated: activateAccount,
            reason: parsed.data.reason || null
          })
        ]
      );
      await client.query("COMMIT");
      return response.status(200).json({
        consent: { id: application.id, status: parsed.data.decision },
        account: {
          id: application.child_user_id,
          activated: activateAccount
        }
      });
    } catch {
      if (client) {
        try { await client.query("ROLLBACK"); } catch {}
      }
      return response.status(503).json({ error: "consent_review_unavailable" });
    } finally {
      client?.release();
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

