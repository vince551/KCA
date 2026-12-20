import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import argon2 from "argon2";
import express from "express";
import { z } from "zod";
import { getPermissions, hasPermission } from "./authorization.js";
import { createOperationsRouter } from "./operations.js";

const loginSchema = z.object({
  identifier: z.string().trim().min(3).max(200),
  secret: z.string().min(8).max(256),
  accountType: z.enum(["child", "official"]).optional()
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

export function createAuthRouter({ pool, production = false, fingerprintSecret = "", bootstrapToken = "", guardianConsentEnrollmentEnabled = false }) {
  const router = express.Router();
  const configured = Boolean(pool && fingerprintSecret.length >= 32);

  const guestVoiceSchema = z.object({
    theme: z.enum(["education", "health", "safety", "environment", "inclusion", "other"]),
    title: z.string().trim().min(5).max(200),
    description: z.string().trim().min(10).max(3000)
  }).strict();

  // Anonymous, low-risk participation: no account, profile, or location fields.
  // All submissions enter the restricted moderation queue and are never public by default.
  router.post("/guest/voices", async (request, response) => {
    if (!configured) return response.status(503).json({ error: "guest_participation_unavailable" });
    const parsed = guestVoiceSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: "invalid_guest_contribution" });
    const network = request.ip || request.socket.remoteAddress || "unknown";
    const networkFingerprint = fingerprint(fingerprintSecret, network);
    const accountLookup = fingerprint(fingerprintSecret, "guest-voice|" + network);
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      // Serialise submissions from the same pseudonymous network key so parallel
      // requests cannot bypass the per-hour rate limit.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [accountLookup.toString("hex")]);
      const limits = await client.query(
        `SELECT count(*)::int AS attempts FROM auth_attempts
         WHERE account_lookup_hash = $1 AND attempted_at > now() - interval '1 hour'`,
        [accountLookup]
      );
      if ((limits.rows[0]?.attempts || 0) >= 3) {
        await client.query("ROLLBACK");
        return response.status(429).json({ error: "guest_submission_rate_limited" });
      }
      const created = await client.query(
        `INSERT INTO concerns (submitted_by, theme, title, description, is_public)
         VALUES (NULL, $1, $2, $3, false)
         RETURNING id`,
        [parsed.data.theme, parsed.data.title, parsed.data.description]
      );
      await client.query(
        "INSERT INTO auth_attempts (account_lookup_hash, network_fingerprint, succeeded) VALUES ($1, $2, true)",
        [accountLookup, networkFingerprint]
      );
      await client.query(
        `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata)
         VALUES (NULL, 'guest_voice_submitted', 'concern', $1, $2::jsonb)`,
        [created.rows[0].id, JSON.stringify({ channel: "pseudonymous_guest", moderation: "required" })]
      );
      await client.query("COMMIT");
      return response.status(201).json({
        contribution: { id: created.rows[0].id, status: "submitted" },
        message: "Your contribution has been received for review. Do not include names, contact details, home addresses or sensitive personal information."
      });
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({ error: "guest_submission_unavailable" });
    } finally {
      client?.release();
    }
  });

  router.post("/login", async (request, response) => {
    if (!configured) return response.status(503).json({ error: "authentication_not_configured" });
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: "invalid_request" });

    const identifier = parsed.data.identifier.toLowerCase();
    const secret = parsed.data.secret;
    const network = request.ip || request.socket.remoteAddress || "unknown";
    const accountFingerprint = fingerprint(fingerprintSecret, identifier);
    const networkFingerprint = fingerprint(fingerprintSecret, network);

    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      // Acquire both keys in a stable order to avoid deadlocks. Holding these
      // transaction locks through verification and attempt insertion closes the
      // race where parallel requests all pass the same stale count.
      const lockKeys = [accountFingerprint.toString("hex"), networkFingerprint.toString("hex")].sort();
      for (const key of lockKeys) {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [key]);
      }

      const limits = await client.query(
        `SELECT
          (SELECT count(*)::int FROM auth_attempts WHERE account_lookup_hash = $1 AND attempted_at > now() - interval '15 minutes') AS account_attempts,
          (SELECT count(*)::int FROM auth_attempts WHERE network_fingerprint = $2 AND attempted_at > now() - interval '15 minutes') AS network_attempts`,
        [accountFingerprint, networkFingerprint]
      );
      if (limits.rows[0].account_attempts >= 8 || limits.rows[0].network_attempts >= 30) {
        await client.query("ROLLBACK");
        return response.status(429).json({ error: "too_many_attempts" });
      }

      const childHash = digest(identifier);
      const account = await client.query(
        `SELECT id, full_name, role, status, email_normalized, password_hash, passphrase_hash
         FROM users
         WHERE email_normalized = $1 OR username = $1 OR child_login_id_hash = $2
         LIMIT 1`,
        [identifier, childHash]
      );
      const user = account.rows[0];
      let valid = false;
      const roleMatches = !parsed.data.accountType || (parsed.data.accountType === "child"
        ? ["public_child", "delegate"].includes(user?.role)
        : ["speaker", "clerk", "coordinator", "stakeholder", "admin", "secretariat"].includes(user?.role));
      if (user && user.status === "active" && roleMatches) {
        const storedHash = ["public_child", "delegate"].includes(user.role)
          ? user.passphrase_hash
          : user.password_hash;
        if (storedHash) {
          try { valid = await argon2.verify(storedHash, secret); } catch { valid = false; }
        }
      }

      await client.query(
        "INSERT INTO auth_attempts (account_lookup_hash, network_fingerprint, succeeded) VALUES ($1, $2, $3)",
        [accountFingerprint, networkFingerprint, valid]
      );

      if (!valid) {
        await client.query("COMMIT");
        return response.status(401).json({ error: "invalid_credentials_or_pending_account" });
      }

      const sessionToken = randomBytes(32).toString("base64url");
      const csrfToken = randomBytes(32).toString("base64url");
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
      await client.query(
        `INSERT INTO auth_sessions (user_id, token_hash, csrf_token_hash, expires_at, ip_fingerprint)
         VALUES ($1, $2, $3, $4, $5)`,
        [user.id, digest(sessionToken), digest(csrfToken), expiresAt, networkFingerprint]
      );
      await client.query("UPDATE users SET last_login_at = now() WHERE id = $1", [user.id]);
      await client.query("COMMIT");

      response.cookie(SESSION_COOKIE, sessionToken, cookieOptions(production, SESSION_TTL_MS));
      return response.status(200).json({
        user: { id: user.id, name: user.full_name, role: user.role, permissions: getPermissions(user.role) },
        csrfToken,
        expiresAt: expiresAt.toISOString()
      });
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({ error: "authentication_unavailable" });
    } finally {
      client?.release();
    }
  });


  // Persistent child accounts remain closed until the guardian-consent
  // evidence and verification workflow is approved and connected end-to-end.
  router.post("/register/child", (_request, response) => {
    return response.status(410).json({
      error: "guardian_consent_required",
      message: "Persistent child registration is temporarily unavailable. Use pseudonymous guest participation or return when the guardian-consent process is available."
    });
  });

  const bootstrapSchema = z.object({
    fullName: z.string().trim().min(2).max(160),
    email: z.string().trim().email().max(200),
    password: z.string().min(12).max(128)
  });

  // One-time, server-secret-gated bootstrap. It is deliberately not linked to
  // a public email address and becomes unusable after the first active admin.
  router.post("/bootstrap/first-admin", async (request, response) => {
    const suppliedToken = request.get("x-admin-bootstrap-token") || "";
    if (bootstrapToken.length < 32 || !safeEqual(suppliedToken, bootstrapToken)) {
      return response.status(404).json({ error: "bootstrap_unavailable" });
    }
    const parsed = bootstrapSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: "invalid_bootstrap_request" });

    const email = parsed.data.email.toLowerCase();
    let client;
    try {
      const passwordHash = await argon2.hash(parsed.data.password, { type: argon2.argon2id });
      client = await pool.connect();
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('sauti_yetu_initial_admin_bootstrap'))");
      const existingAdmin = await client.query(
        "SELECT count(*)::int AS existing_admins FROM users WHERE role = 'admin'"
      );
      if (existingAdmin.rows[0].existing_admins > 0) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "initial_admin_already_provisioned" });
      }
      const existingEmail = await client.query(
        "SELECT id FROM users WHERE email_normalized = $1 LIMIT 1",
        [email]
      );
      if (existingEmail.rowCount) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "email_already_in_use" });
      }
      const created = await client.query(
        `INSERT INTO users (full_name, role, status, email_normalized, password_hash)
         VALUES ($1, 'admin', 'active', $2, $3)
         RETURNING id`,
        [parsed.data.fullName, email, passwordHash]
      );
      const userId = created.rows[0].id;
      await client.query(
        `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata)
         VALUES (NULL, 'initial_admin_provisioned', 'user', $1, $2::jsonb)`,
        [userId, JSON.stringify({ role: "admin", method: "one_time_server_bootstrap" })]
      );
      await client.query("COMMIT");
      return response.status(201).json({
        account: { id: userId, role: "admin", status: "active" },
        message: "Initial administrator created. Remove ADMIN_BOOTSTRAP_TOKEN from the API environment now."
      });
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({ error: "admin_bootstrap_unavailable" });
    } finally {
      client?.release();
    }
  });


  const credentialRecoverySchema = z.object({
    identifier: z.string().trim().min(3).max(200),
    token: z.string().min(32).max(128),
    newCredential: z.string().min(12).max(128)
  }).strict();

  // Recovery tokens are issued by an administrator and delivered out-of-band.
  // This endpoint deliberately returns one generic failure for unknown accounts
  // and invalid, expired, or already-used tokens.
  router.post("/credentials/recover", async (request,response) => {
    if (!configured) return response.status(503).json({error:"recovery_not_configured"});
    const parsed=credentialRecoverySchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({error:"invalid_recovery_request"});
    const identifier=parsed.data.identifier.toLowerCase();
    const accountLookup=fingerprint(fingerprintSecret,identifier);
    const network=request.ip||request.socket.remoteAddress||"unknown";
    const networkFingerprint=fingerprint(fingerprintSecret,network);
    let client;
    try {
      const limits=await pool.query(
        `SELECT
          (SELECT count(*)::int FROM auth_attempts WHERE account_lookup_hash=$1 AND attempted_at>now()-interval '15 minutes') AS account_attempts,
          (SELECT count(*)::int FROM auth_attempts WHERE network_fingerprint=$2 AND attempted_at>now()-interval '15 minutes') AS network_attempts`,
        [accountLookup,networkFingerprint]
      );
      if (limits.rows[0].account_attempts>=8||limits.rows[0].network_attempts>=30) {
        return response.status(429).json({error:"too_many_recovery_attempts"});
      }
      client=await pool.connect();
      await client.query("BEGIN");
      const matched=await client.query(
        `SELECT u.id,u.role,u.status,t.id AS recovery_id
         FROM users u JOIN credential_recovery_tokens t ON t.user_id=u.id
         WHERE (u.email_normalized=$1 OR u.username=$1 OR u.child_login_id_hash=$2)
           AND t.token_hash=$3 AND t.used_at IS NULL AND t.expires_at>now()
           AND u.status='active'
         FOR UPDATE OF u,t`,
        [identifier,digest(identifier),digest(parsed.data.token)]
      );
      if (!matched.rowCount) {
        await client.query("ROLLBACK");
        await pool.query("INSERT INTO auth_attempts (account_lookup_hash,network_fingerprint,succeeded) VALUES ($1,$2,false)",[accountLookup,networkFingerprint]);
        return response.status(400).json({error:"recovery_token_invalid"});
      }
      const target=matched.rows[0];
      const column=["public_child","delegate"].includes(target.role)?"passphrase_hash":"password_hash";
      const nextHash=await argon2.hash(parsed.data.newCredential,{type:argon2.argon2id});
      await client.query(`UPDATE users SET ${column}=$1,updated_at=now() WHERE id=$2`,[nextHash,target.id]);
      await client.query("UPDATE credential_recovery_tokens SET used_at=now() WHERE id=$1",[target.recovery_id]);
      await client.query("UPDATE credential_recovery_tokens SET used_at=now() WHERE user_id=$1 AND used_at IS NULL",[target.id]);
      await client.query("UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL",[target.id]);
      await client.query(
        "INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES (NULL,'account_credential_recovered','user',$1,$2::jsonb)",
        [target.id,JSON.stringify({method:"administrator_issued_one_time_token",credential_type:column==="passphrase_hash"?"passphrase":"password"})]
      );
      await client.query("INSERT INTO auth_attempts (account_lookup_hash,network_fingerprint,succeeded) VALUES ($1,$2,true)",[accountLookup,networkFingerprint]);
      await client.query("COMMIT");
      return response.json({status:"credential_recovered",message:"Your credential has been reset. Sign in with your new credential."});
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({error:"credential_recovery_unavailable"});
    } finally { client?.release(); }
  });

  router.use(async (request, response, next) => {
    const token = readCookie(request, SESSION_COOKIE);
    if (!token || !pool) return response.status(401).json({ error: "authentication_required" });
    try {
      const result = await pool.query(
        `SELECT s.id AS session_id, s.user_id, s.csrf_token_hash, s.expires_at,
                u.role, u.status, u.full_name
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
    if (!hasPermission(request.auth.role, "children:review")) {
      response.status(403).json({ error: "coordinator_access_required" });
      return false;
    }
    return true;
  }

  function requirePermissionForRoute(request, response, permission) {
    if (!hasPermission(request.auth.role, permission)) {
      response.status(403).json({ error: "permission_denied" });
      return false;
    }
    return true;
  }

  const childEnrollmentSchema = z.object({
    fullName: z.string().trim().min(2).max(160),
    age: z.number().int().min(5).max(17),
    guardianName: z.string().trim().min(2).max(160),
    paperConsentReference: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9/-]{3,79}$/),
    consentTextVersion: z.string().trim().min(3).max(80)
  }).strict();

  router.post("/coordinator/children", async (request, response) => {
    if (!requireCoordinator(request, response)) return;
    if (!guardianConsentEnrollmentEnabled) return response.status(503).json({ error: "child_enrollment_not_enabled" });
    const parsed = childEnrollmentSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: "invalid_child_enrollment" });
    let client;
    try {
      const username = "mcc" + randomBytes(6).toString("hex");
      const initialPassphrase = randomBytes(18).toString("base64url");
      const passphraseHash = await argon2.hash(initialPassphrase, { type: argon2.argon2id });
      client = await pool.connect();
      await client.query("BEGIN");
      const duplicate = await client.query(
        "SELECT id FROM guardian_consents WHERE paper_consent_reference = $1 LIMIT 1",
        [parsed.data.paperConsentReference]
      );
      if (duplicate.rowCount) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "paper_consent_reference_already_used" });
      }
      const created = await client.query(
        `INSERT INTO users (full_name, role, status, age, county, username, passphrase_hash)
         VALUES ($1, 'public_child', 'active', $2, 'Mombasa', $3, $4) RETURNING id`,
        [parsed.data.fullName, parsed.data.age, username, passphraseHash]
      );
      const childUserId = created.rows[0].id;
      const consent = await client.query(
        `INSERT INTO guardian_consents (
          child_user_id, guardian_name, guardian_phone_lookup_hash, consent_text_version,
          status, reviewed_by, reviewed_at, granted_at, paper_consent_reference,
          verification_method, verified_by, verified_at
        ) VALUES ($1, $2, NULL, $3, 'approved', $4, now(), now(), $5, 'in_person_paper', $4, now())
        RETURNING id, verified_at`,
        [childUserId, parsed.data.guardianName, parsed.data.consentTextVersion, request.auth.user_id, parsed.data.paperConsentReference]
      );
      await client.query(
        `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata)
         VALUES ($1, 'guardian_paper_consent_verified', 'guardian_consent', $2, $3::jsonb)`,
        [request.auth.user_id, consent.rows[0].id, JSON.stringify({
          verification_method: "in_person_paper",
          paper_consent_reference: parsed.data.paperConsentReference,
          consent_text_version: parsed.data.consentTextVersion,
          child_account_username: username
        })]
      );
      await client.query("COMMIT");
      return response.status(201).json({
        account: { id: childUserId, username, status: "active" },
        consent: { id: consent.rows[0].id, status: "approved", verificationMethod: "in_person_paper", verifiedAt: consent.rows[0].verified_at },
        initialPassphrase,
        message: "Account created after in-person paper consent verification. Share the initial passphrase privately."
      });
    } catch (error) {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      if (error?.code === "23505") return response.status(409).json({ error: "paper_consent_reference_or_account_conflict" });
      return response.status(503).json({ error: "child_enrollment_unavailable" });
    } finally {
      client?.release();
    }
  });

  const accountFiltersSchema = z.object({
    role: z.enum(["public_child", "delegate", "speaker", "clerk", "coordinator", "stakeholder", "admin", "secretariat"]).optional(),
    status: z.enum(["pending", "active", "suspended", "archived"]).optional(),
    q: z.string().trim().max(100).optional().default("")
  });

  router.get("/admin/summary", async (request, response) => {
    if (!requirePermissionForRoute(request, response, "accounts:manage")) return;
    try {
      const [totals, roleCounts, recent] = await Promise.all([
        pool.query(
          `SELECT count(*)::int AS total,
                  count(*) FILTER (WHERE status = 'active')::int AS active,
                  count(*) FILTER (WHERE status = 'suspended')::int AS suspended,
                  count(*) FILTER (WHERE status = 'pending')::int AS pending
           FROM users`
        ),
        pool.query(
          `SELECT role, count(*)::int AS count
           FROM users
           GROUP BY role
           ORDER BY role`
        ),
        pool.query(
          `SELECT a.id, a.action, a.entity_type, a.created_at,
                  u.full_name AS actor_name
           FROM audit_logs a
           LEFT JOIN users u ON u.id = a.actor_user_id
           ORDER BY a.created_at DESC
           LIMIT 8`
        )
      ]);
      return response.json({
        summary: totals.rows[0],
        roles: roleCounts.rows,
        recentEvents: recent.rows
      });
    } catch {
      return response.status(503).json({ error: "admin_summary_unavailable" });
    }
  });

  router.get("/admin/audit", async (request, response) => {
    if (!requirePermissionForRoute(request, response, "audit:read")) return;
    const filters = z.object({
      q: z.string().trim().max(100).optional().default(""),
      limit: z.coerce.number().int().min(1).max(100).optional().default(50)
    }).safeParse(request.query);
    if (!filters.success) return response.status(400).json({ error: "invalid_audit_filters" });
    try {
      const result = await pool.query(
        `SELECT a.id, a.action, a.entity_type, a.entity_id, a.metadata, a.created_at,
                u.full_name AS actor_name, u.email_normalized AS actor_email
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.actor_user_id
         WHERE ($1 = '' OR a.action ILIKE '%' || $1 || '%'
                OR COALESCE(u.full_name, '') ILIKE '%' || $1 || '%'
                OR COALESCE(u.email_normalized, '') ILIKE '%' || $1 || '%')
         ORDER BY a.created_at DESC
         LIMIT $2`,
        [filters.data.q, filters.data.limit]
      );
      return response.json({ events: result.rows });
    } catch {
      return response.status(503).json({ error: "audit_log_unavailable" });
    }
  });

  router.get("/admin/accounts", async (request, response) => {
    if (!requirePermissionForRoute(request, response, "accounts:manage")) return;
    const filters = accountFiltersSchema.safeParse(request.query);
    if (!filters.success) return response.status(400).json({ error: "invalid_account_filters" });
    try {
      const result = await pool.query(
        `SELECT id, full_name, role, status, email_normalized, organisation,
                county, sub_county, ward, created_at, last_login_at
         FROM users
         WHERE ($1::account_role IS NULL OR role = $1::account_role)
           AND ($2::account_status IS NULL OR status = $2::account_status)
           AND ($3 = '' OR full_name ILIKE '%' || $3 || '%'
                OR COALESCE(email_normalized, '') ILIKE '%' || $3 || '%')
         ORDER BY created_at DESC
         LIMIT 100`,
        [filters.data.role || null, filters.data.status || null, filters.data.q]
      );
      await pool.query(
        "INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'admin_account_directory_accessed','account_directory',NULL,$2::jsonb)",
        [request.auth.user_id,JSON.stringify({role_filter:filters.data.role||null,status_filter:filters.data.status||null,returned_count:result.rows.length})]
      );
      return response.json({ accounts: result.rows });
    } catch {
      return response.status(503).json({ error: "account_list_unavailable" });
    }
  });


  const officialAccountSchema = z.object({
    fullName:z.string().trim().min(2).max(160),
    email:z.string().trim().email().max(200),
    role:z.enum(["clerk","coordinator","stakeholder","secretariat"]),
    organisation:z.string().trim().max(200).optional().default(""),
    reason:z.string().trim().min(10).max(500)
  }).strict();

  router.post("/admin/accounts", async (request,response) => {
    if (!requirePermissionForRoute(request,response,"accounts:manage")) return;
    const parsed=officialAccountSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({error:"invalid_official_account"});
    let client;
    try {
      const input=parsed.data;
      const email=input.email.toLowerCase();
      const initialPassword=randomBytes(48).toString("base64url");
      const passwordHash=await argon2.hash(initialPassword,{type:argon2.argon2id});
      const recoveryToken=randomBytes(32).toString("base64url");
      const expiresAt=new Date(Date.now()+30*60*1000);
      client=await pool.connect();
      await client.query("BEGIN");
      const created=await client.query(
        `INSERT INTO users (full_name,role,status,email_normalized,password_hash,organisation)
         VALUES ($1,$2,'active',$3,$4,NULLIF($5,''))
         RETURNING id,full_name,role,status,email_normalized,organisation,created_at`,
        [input.fullName,input.role,email,passwordHash,input.organisation]
      );
      const account=created.rows[0];
      await client.query(
        "INSERT INTO credential_recovery_tokens (user_id,token_hash,issued_by,reason,expires_at) VALUES ($1,$2,$3,$4,$5)",
        [account.id,digest(recoveryToken),request.auth.user_id,input.reason,expiresAt]
      );
      await client.query(
        "INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'official_account_created','user',$2,$3::jsonb)",
        [request.auth.user_id,account.id,JSON.stringify({role:input.role,reason:input.reason,credential_delivery:"one_time_recovery_token"})]
      );
      await client.query("COMMIT");
      return response.status(201).json({account,recoveryToken,expiresAt:expiresAt.toISOString(),delivery:"out_of_band"});
    } catch(error) {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      if (error?.code==="23505") return response.status(409).json({error:"email_already_in_use"});
      return response.status(503).json({error:"official_account_creation_unavailable"});
    } finally { client?.release(); }
  });

  const accountIdSchema = z.object({ userId: z.string().uuid() });

  router.post("/admin/accounts/:userId/recovery-token", async (request,response) => {
    if (!requirePermissionForRoute(request,response,"accounts:manage")) return;
    const params=accountIdSchema.safeParse(request.params);
    const body=z.object({reason:z.string().trim().min(10).max(500)}).strict().safeParse(request.body);
    if (!params.success||!body.success) return response.status(400).json({error:"invalid_recovery_issue_request"});
    if (params.data.userId===request.auth.user_id) return response.status(409).json({error:"cannot_issue_recovery_token_for_own_account"});
    let client;
    try {
      client=await pool.connect();
      await client.query("BEGIN");
      const selected=await client.query("SELECT id,role,status FROM users WHERE id=$1 FOR UPDATE",[params.data.userId]);
      const target=selected.rows[0];
      if (!target) {await client.query("ROLLBACK");return response.status(404).json({error:"account_not_found"});}
      if (target.status!=="active") {await client.query("ROLLBACK");return response.status(409).json({error:"account_must_be_active_for_recovery"});}
      const token=randomBytes(32).toString("base64url");
      const expiresAt=new Date(Date.now()+30*60*1000);
      await client.query("UPDATE credential_recovery_tokens SET used_at=now() WHERE user_id=$1 AND used_at IS NULL",[target.id]);
      await client.query(
        "INSERT INTO credential_recovery_tokens (user_id,token_hash,issued_by,reason,expires_at) VALUES ($1,$2,$3,$4,$5)",
        [target.id,digest(token),request.auth.user_id,body.data.reason,expiresAt]
      );
      await client.query(
        "INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'account_recovery_token_issued','user',$2,$3::jsonb)",
        [request.auth.user_id,target.id,JSON.stringify({reason:body.data.reason,expires_in_minutes:30,target_role:target.role})]
      );
      await client.query("COMMIT");
      return response.status(201).json({recoveryToken:token,expiresAt:expiresAt.toISOString(),delivery:"out_of_band"});
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({error:"recovery_token_issue_unavailable"});
    } finally { client?.release(); }
  });

  const accountStatusSchema = z.object({ status: z.enum(["active", "suspended"]) });
  const accountRoleSchema = z.object({
    role: z.enum(["public_child", "delegate", "speaker", "clerk", "coordinator", "stakeholder", "admin", "secretariat"]),
    reason: z.string().trim().min(3).max(500)
  });

  router.patch("/admin/accounts/:userId/status", async (request, response) => {
    if (!requirePermissionForRoute(request, response, "accounts:manage")) return;
    const params = accountIdSchema.safeParse(request.params);
    const body = accountStatusSchema.safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_account_status_request" });
    if (params.data.userId === request.auth.user_id && body.data.status !== "active") {
      return response.status(409).json({ error: "cannot_suspend_own_account" });
    }
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const selected = await client.query(
        "SELECT id, role, status FROM users WHERE id = $1 FOR UPDATE",
        [params.data.userId]
      );
      const target = selected.rows[0];
      if (!target) {
        await client.query("ROLLBACK");
        return response.status(404).json({ error: "account_not_found" });
      }
      if (!["active", "suspended"].includes(target.status)) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "account_requires_provisioning" });
      }
      if (target.role === "admin" && target.status === "active" && body.data.status === "suspended") {
        const count = await client.query(
          "SELECT count(*)::int AS active_admins FROM users WHERE role = 'admin' AND status = 'active'"
        );
        if (count.rows[0].active_admins <= 1) {
          await client.query("ROLLBACK");
          return response.status(409).json({ error: "cannot_suspend_last_active_admin" });
        }
      }
      await client.query("UPDATE users SET status = $1, updated_at = now() WHERE id = $2", [body.data.status, target.id]);
      await client.query(
        `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata)
         VALUES ($1, $2, 'user', $3, $4::jsonb)`,
        [request.auth.user_id, body.data.status === "suspended" ? "account_suspended" : "account_reactivated",
         target.id, JSON.stringify({ previous_status: target.status, new_status: body.data.status })]
      );
      await client.query("COMMIT");
      return response.json({ account: { id: target.id, status: body.data.status } });
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({ error: "account_status_update_unavailable" });
    } finally {
      client?.release();
    }
  });

  router.patch("/admin/accounts/:userId/role", async (request, response) => {
    if (!requirePermissionForRoute(request, response, "roles:manage")) return;
    const params = accountIdSchema.safeParse(request.params);
    const body = accountRoleSchema.safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_account_role_request" });
    if (params.data.userId === request.auth.user_id) {
      return response.status(409).json({ error: "cannot_change_own_role" });
    }
    if (body.data.role === "admin" && request.auth.role !== "admin") {
      return response.status(403).json({ error: "administrator_authority_required" });
    }
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const selected = await client.query(
        "SELECT id, role, status, password_hash, passphrase_hash FROM users WHERE id = $1 FOR UPDATE",
        [params.data.userId]
      );
      const target = selected.rows[0];
      if (!target) {
        await client.query("ROLLBACK");
        return response.status(404).json({ error: "account_not_found" });
      }
      if (target.status !== "active") {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "account_requires_provisioning" });
      }
      if ((target.role === "admin" && body.data.role !== "admin") || (target.role !== "admin" && body.data.role === "admin")) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "administrator_role_requires_formal_succession" });
      }
      if (target.role === "admin" && target.status === "active" && body.data.role !== "admin") {
        const count = await client.query(
          "SELECT count(*)::int AS active_admins FROM users WHERE role = 'admin' AND status = 'active'"
        );
        if (count.rows[0].active_admins <= 1) {
          await client.query("ROLLBACK");
          return response.status(409).json({ error: "cannot_demote_last_active_admin" });
        }
      }
      const childAccountRoles = ["public_child", "delegate"];
      const targetUsesChildCredential = childAccountRoles.includes(target.role);
      const requestedUsesChildCredential = childAccountRoles.includes(body.data.role);
      const roleChanged = target.role !== body.data.role;
      if (roleChanged && targetUsesChildCredential !== requestedUsesChildCredential) {
        const existingCredential = targetUsesChildCredential ? target.passphrase_hash : target.password_hash;
        if (!existingCredential) {
          await client.query("ROLLBACK");
          return response.status(409).json({ error: "account_credential_missing_reset_required" });
        }
        if (requestedUsesChildCredential) {
          await client.query(
            "UPDATE users SET role = $1, passphrase_hash = password_hash, password_hash = NULL, updated_at = now() WHERE id = $2",
            [body.data.role, target.id]
          );
        } else {
          await client.query(
            "UPDATE users SET role = $1, password_hash = passphrase_hash, passphrase_hash = NULL, updated_at = now() WHERE id = $2",
            [body.data.role, target.id]
          );
        }
      } else if (roleChanged) {
        await client.query("UPDATE users SET role = $1, updated_at = now() WHERE id = $2", [body.data.role, target.id]);
      }
      if (roleChanged) {
        await client.query("UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [target.id]);
      }
      await client.query(
        `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata)
         VALUES ($1, 'account_role_changed', 'user', $2, $3::jsonb)`,
        [request.auth.user_id, target.id, JSON.stringify({
          previous_role: target.role,
          new_role: body.data.role,
          reason: body.data.reason,
          credential_type_changed: roleChanged && targetUsesChildCredential !== requestedUsesChildCredential,
          sessions_revoked: roleChanged
        })]
      );
      await client.query("COMMIT");
      return response.json({ account: { id: target.id, role: body.data.role }, sessionsRevoked: roleChanged });
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({ error: "account_role_update_unavailable" });
    } finally {
      client?.release();
    }
  });

  const successionReasonSchema = z.string().trim().min(10).max(500);
  const successionOutgoingRoles = ["clerk", "coordinator", "secretariat", "stakeholder"];

  // Succession is a two-party, two-stage handover. Acceptance grants the
  // successor administrator access but does not demote the outgoing admin.
  // Completion is only possible from the successor's fresh administrator session.
  router.get("/admin/succession", async (request, response) => {
    if (!request.auth) return response.status(401).json({ error: "authentication_required" });
    try {
      const result = await pool.query(
        `SELECT s.id, s.outgoing_admin_id, s.successor_id, s.outgoing_next_role,
                s.reason, s.status, s.created_at, s.accepted_at, s.completed_at,
                outgoing.full_name AS outgoing_name, outgoing.email_normalized AS outgoing_email,
                successor.full_name AS successor_name, successor.email_normalized AS successor_email
         FROM administrator_succession s
         JOIN users outgoing ON outgoing.id = s.outgoing_admin_id
         JOIN users successor ON successor.id = s.successor_id
         WHERE s.status IN ('pending','accepted')
           AND (s.outgoing_admin_id = $1 OR s.successor_id = $1)
         ORDER BY s.created_at DESC LIMIT 1`,
        [request.auth.user_id]
      );
      return response.json({ succession: result.rows[0] ? { ...result.rows[0], isSuccessor: result.rows[0].successor_id === request.auth.user_id, isOutgoing: result.rows[0].outgoing_admin_id === request.auth.user_id } : null, currentRole: request.auth.role, currentUserId: request.auth.user_id });
    } catch {
      return response.status(503).json({ error: "administrator_succession_unavailable" });
    }
  });

  router.post("/admin/succession", async (request, response) => {
    if (!requirePermissionForRoute(request, response, "accounts:manage")) return;
    const parsed = z.object({
      successorId: z.string().uuid(),
      outgoingNextRole: z.enum(successionOutgoingRoles),
      reason: successionReasonSchema
    }).strict().safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: "invalid_succession_request" });
    if (parsed.data.successorId === request.auth.user_id) return response.status(409).json({ error: "cannot_transfer_to_self" });
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const current = await client.query("SELECT id, role, status FROM users WHERE id=$1 FOR UPDATE", [request.auth.user_id]);
      if (current.rows[0]?.role !== "admin" || current.rows[0]?.status !== "active") {
        await client.query("ROLLBACK");
        return response.status(403).json({ error: "administrator_authority_required" });
      }
      const selected = await client.query("SELECT id, role, status FROM users WHERE id=$1 FOR UPDATE", [parsed.data.successorId]);
      const successor = selected.rows[0];
      if (!successor) { await client.query("ROLLBACK"); return response.status(404).json({ error: "successor_account_not_found" }); }
      if (successor.status !== "active" || ["public_child", "delegate"].includes(successor.role)) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "successor_must_be_another_active_official" });
      }
      const open = await client.query("SELECT id FROM administrator_succession WHERE status IN ('pending','accepted') LIMIT 1 FOR UPDATE");
      if (open.rows[0]) { await client.query("ROLLBACK"); return response.status(409).json({ error: "administrator_handover_already_in_progress" }); }
      const created = await client.query(
        `INSERT INTO administrator_succession
           (outgoing_admin_id, successor_id, outgoing_next_role, reason)
         VALUES ($1,$2,$3,$4) RETURNING id,status,created_at`,
        [request.auth.user_id, successor.id, parsed.data.outgoingNextRole, parsed.data.reason]
      );
      await client.query(
        "INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'administrator_succession_proposed','administrator_succession',$2,$3::jsonb)",
        [request.auth.user_id, created.rows[0].id, JSON.stringify({ successor_id: successor.id, successor_name: successor.full_name, outgoing_next_role: parsed.data.outgoingNextRole, reason: parsed.data.reason })]
      );
      await client.query("COMMIT");
      return response.status(201).json({ succession: created.rows[0] });
    } catch (error) {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      if (error?.code === "23505") return response.status(409).json({ error: "administrator_handover_already_in_progress" });
      return response.status(503).json({ error: "administrator_succession_unavailable" });
    } finally { client?.release(); }
  });

  router.post("/admin/succession/:successionId/accept", async (request, response) => {
    const params = z.object({ successionId: z.string().uuid() }).safeParse(request.params);
    if (!params.success) return response.status(400).json({ error: "invalid_succession_id" });
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const selected = await client.query(
        "SELECT * FROM administrator_succession WHERE id=$1 FOR UPDATE",
        [params.data.successionId]
      );
      const succession = selected.rows[0];
      if (!succession) { await client.query("ROLLBACK"); return response.status(404).json({ error: "succession_not_found" }); }
      if (succession.successor_id !== request.auth.user_id) { await client.query("ROLLBACK"); return response.status(403).json({ error: "succession_invitation_not_for_this_account" }); }
      if (succession.status !== "pending") { await client.query("ROLLBACK"); return response.status(409).json({ error: "succession_invitation_not_pending" }); }
      const target = await client.query("SELECT id,role,status FROM users WHERE id=$1 FOR UPDATE", [request.auth.user_id]);
      if (!target.rows[0] || target.rows[0].status !== "active" || ["public_child","delegate"].includes(target.rows[0].role)) {
        await client.query("ROLLBACK"); return response.status(409).json({ error: "successor_account_not_eligible" });
      }
      await client.query("UPDATE users SET role='admin',updated_at=now() WHERE id=$1", [request.auth.user_id]);
      await client.query("UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", [request.auth.user_id]);
      await client.query("UPDATE administrator_succession SET status='accepted',accepted_at=now() WHERE id=$1", [succession.id]);
      await client.query(
        "INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'administrator_succession_accepted','administrator_succession',$2,$3::jsonb)",
        [request.auth.user_id, succession.id, JSON.stringify({ outgoing_admin_id: succession.outgoing_admin_id, previous_role: target.rows[0].role, new_role: "admin", outgoing_admin_retains_access: true })]
      );
      await client.query("COMMIT");
      response.clearCookie(SESSION_COOKIE, cookieOptions(production, 0));
      return response.json({ status: "accepted", requiresFreshSignIn: true, outgoingAdministratorRetainsAccess: true });
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({ error: "administrator_succession_acceptance_unavailable" });
    } finally { client?.release(); }
  });

  router.post("/admin/succession/:successionId/complete", async (request, response) => {
    if (!requirePermissionForRoute(request, response, "accounts:manage")) return;
    const params = z.object({ successionId: z.string().uuid() }).safeParse(request.params);
    if (!params.success) return response.status(400).json({ error: "invalid_succession_id" });
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const selected = await client.query("SELECT * FROM administrator_succession WHERE id=$1 FOR UPDATE", [params.data.successionId]);
      const succession = selected.rows[0];
      if (!succession) { await client.query("ROLLBACK"); return response.status(404).json({ error: "succession_not_found" }); }
      if (succession.successor_id !== request.auth.user_id || succession.status !== "accepted" || request.auth.role !== "admin") {
        await client.query("ROLLBACK"); return response.status(409).json({ error: "successor_administrator_access_required" });
      }
      const people = await client.query(
        "SELECT id,role,status FROM users WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE",
        [[succession.outgoing_admin_id, succession.successor_id]]
      );
      const outgoing = people.rows.find(person => person.id === succession.outgoing_admin_id);
      const successor = people.rows.find(person => person.id === succession.successor_id);
      if (!outgoing || outgoing.role !== "admin" || outgoing.status !== "active" || !successor || successor.role !== "admin" || successor.status !== "active") {
        await client.query("ROLLBACK"); return response.status(409).json({ error: "administrator_handover_state_changed" });
      }
      await client.query("UPDATE users SET role=$1,updated_at=now() WHERE id=$2", [succession.outgoing_next_role, succession.outgoing_admin_id]);
      await client.query("UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", [succession.outgoing_admin_id]);
      await client.query("UPDATE administrator_succession SET status='completed',completed_at=now() WHERE id=$1", [succession.id]);
      await client.query(
        "INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'administrator_succession_completed','administrator_succession',$2,$3::jsonb)",
        [request.auth.user_id, succession.id, JSON.stringify({ outgoing_admin_id: succession.outgoing_admin_id, outgoing_previous_role: "admin", outgoing_new_role: succession.outgoing_next_role, successor_id: succession.successor_id, successor_role: "admin", successor_access_verified: true })]
      );
      await client.query("COMMIT");
      return response.json({ status: "completed", outgoingAdministratorRole: succession.outgoing_next_role, successorRole: "admin", outgoingSessionsRevoked: true });
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({ error: "administrator_succession_completion_unavailable" });
    } finally { client?.release(); }
  });

  router.post("/admin/succession/:successionId/cancel", async (request, response) => {
    if (!requirePermissionForRoute(request, response, "accounts:manage")) return;
    const params = z.object({ successionId: z.string().uuid() }).safeParse(request.params);
    if (!params.success) return response.status(400).json({ error: "invalid_succession_id" });
    try {
      const result = await pool.query(
        "UPDATE administrator_succession SET status='cancelled',cancelled_at=now() WHERE id=$1 AND outgoing_admin_id=$2 AND status='pending' RETURNING id",
        [params.data.successionId, request.auth.user_id]
      );
      if (!result.rows[0]) return response.status(409).json({ error: "pending_succession_cannot_be_cancelled" });
      await pool.query(
        "INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'administrator_succession_cancelled','administrator_succession',$2,'{}'::jsonb)",
        [request.auth.user_id, params.data.successionId]
      );
      return response.json({ status: "cancelled" });
    } catch {
      return response.status(503).json({ error: "administrator_succession_cancellation_unavailable" });
    }
  });

  const delegateVerificationSchema = z.object({
    verificationReference: z.string().trim().min(3).max(120),
    notes: z.string().trim().max(500).optional().default("")
  });

  router.get("/coordinator/delegates/candidates", async (request, response) => {
    if (!requirePermissionForRoute(request, response, "delegates:verify")) return;
    try {
      const result = await pool.query(
        `SELECT id, full_name, age, school, county, sub_county, ward, created_at
         FROM users
         WHERE role = 'public_child' AND status = 'active'
         ORDER BY created_at ASC
         LIMIT 100`
      );
      await pool.query(
        "INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'delegate_candidate_list_accessed','account_directory',NULL,$2::jsonb)",
        [request.auth.user_id,JSON.stringify({returned_count:result.rows.length})]
      );
      return response.json({ candidates: result.rows });
    } catch {
      return response.status(503).json({ error: "delegate_candidates_unavailable" });
    }
  });

  router.post("/coordinator/delegates/:userId/verify", async (request, response) => {
    if (!requirePermissionForRoute(request, response, "delegates:verify")) return;
    const params = accountIdSchema.safeParse(request.params);
    const body = delegateVerificationSchema.safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_delegate_verification" });
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const selected = await client.query(
        "SELECT id, role, status FROM users WHERE id = $1 FOR UPDATE",
        [params.data.userId]
      );
      const candidate = selected.rows[0];
      if (!candidate) {
        await client.query("ROLLBACK");
        return response.status(404).json({ error: "account_not_found" });
      }
      if (candidate.role !== "public_child" || candidate.status !== "active") {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "account_not_eligible_for_delegate_verification" });
      }
      await client.query("UPDATE users SET role = 'delegate', updated_at = now() WHERE id = $1", [candidate.id]);
      await client.query(
        `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata)
         VALUES ($1, 'delegate_verified', 'user', $2, $3::jsonb)`,
        [request.auth.user_id, candidate.id, JSON.stringify({
          verification_reference: body.data.verificationReference,
          notes: body.data.notes || null
        })]
      );
      await client.query("COMMIT");
      return response.json({ account: { id: candidate.id, role: "delegate", status: "active" } });
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({ error: "delegate_verification_unavailable" });
    } finally {
      client?.release();
    }
  });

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
                gc.paper_consent_reference, gc.verification_method, gc.verified_by, gc.verified_at,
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
      if (approved && (!application.paper_consent_reference || application.verification_method !== "in_person_paper" || !application.verified_by || !application.verified_at)) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "paper_consent_verification_required" });
      }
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

  router.get("/me", async (request, response) => {
    try {
      // Rotate the CSRF token on session restoration so a page refresh never
      // requires storing the previous token in browser storage.
      const csrfToken = randomBytes(32).toString("base64url");
      await pool.query(
        "UPDATE auth_sessions SET csrf_token_hash = $1 WHERE id = $2",
        [digest(csrfToken), request.auth.session_id]
      );
      return response.json({
        user: { id: request.auth.user_id, name: request.auth.full_name, role: request.auth.role, permissions: getPermissions(request.auth.role) },
        csrfToken,
        expiresAt: request.auth.expires_at
      });
    } catch {
      return response.status(503).json({ error: "authentication_unavailable" });
    }
  });


  router.get("/profile", async (request, response) => {
    if (!requirePermissionForRoute(request, response, "profile:read_own")) return;
    try {
      const result = await pool.query(
        `SELECT id,full_name,role,email_normalized,age,gender,school,county,sub_county,ward,organisation,created_at
         FROM users WHERE id=$1 LIMIT 1`,
        [request.auth.user_id]
      );
      if (!result.rows[0]) return response.status(404).json({ error: "profile_not_found" });
      return response.json({ profile: result.rows[0] });
    } catch {
      return response.status(503).json({ error: "profile_unavailable" });
    }
  });

  router.patch("/profile", async (request, response) => {
    if (!requirePermissionForRoute(request, response, "profile:read_own")) return;
    const child = ["public_child","delegate"].includes(request.auth.role);
    const schema = z.object({
      fullName: z.string().trim().min(2).max(160).optional(),
      school: z.string().trim().max(200).refine(value => value === "" || value.length >= 2).optional(),
      subCounty: z.string().trim().max(100).refine(value => value === "" || value.length >= 2).optional(),
      ward: z.string().trim().max(100).refine(value => value === "" || value.length >= 2).optional(),
      gender: z.string().trim().max(40).optional(),
      organisation: z.string().trim().max(200).refine(value => value === "" || value.length >= 2).optional()
    }).strict().refine(value => Object.keys(value).length > 0);
    const parsed = schema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: "invalid_profile_update" });
    if (child && ("organisation" in parsed.data)) return response.status(403).json({ error: "profile_field_not_allowed" });
    if (!child && ["school","subCounty","ward","gender"].some(key => key in parsed.data)) {
      return response.status(403).json({ error: "profile_field_not_allowed" });
    }
    try {
      const input = parsed.data;
      const result = await pool.query(
        `UPDATE users SET
           full_name=COALESCE($2,full_name),
           school=COALESCE($3,school),
           sub_county=COALESCE($4,sub_county),
           ward=COALESCE($5,ward),
           gender=COALESCE($6,gender),
           organisation=COALESCE($7,organisation),
           updated_at=now()
         WHERE id=$1
         RETURNING id,full_name,role,email_normalized,age,gender,school,county,sub_county,ward,organisation,created_at`,
        [request.auth.user_id,input.fullName??null,input.school??null,input.subCounty??null,
         input.ward??null,input.gender??null,input.organisation??null]
      );
      if (!result.rows[0]) return response.status(404).json({ error: "profile_not_found" });
      await pool.query(
        "INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'own_profile_updated','user',$2,$3::jsonb)",
        [request.auth.user_id,request.auth.user_id,JSON.stringify({ fields: Object.keys(input) })]
      );
      return response.json({ profile: result.rows[0] });
    } catch {
      return response.status(503).json({ error: "profile_update_unavailable" });
    }
  });

  router.post("/credentials/change", async (request, response) => {
    if (!requirePermissionForRoute(request, response, "profile:read_own")) return;
    const parsed = z.object({
      currentCredential: z.string().min(8).max(256),
      newCredential: z.string().min(12).max(128)
    }).strict().safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: "invalid_credential_change" });
    const child = ["public_child","delegate"].includes(request.auth.role);
    const column = child ? "passphrase_hash" : "password_hash";
    let client;
    try {
      const current = await pool.query(`SELECT ${column} AS credential_hash FROM users WHERE id=$1`,[request.auth.user_id]);
      const stored = current.rows[0]?.credential_hash;
      if (!stored || !(await argon2.verify(stored,parsed.data.currentCredential))) {
        return response.status(400).json({ error: "current_credential_incorrect" });
      }
      const nextHash = await argon2.hash(parsed.data.newCredential,{type:argon2.argon2id});
      client = await pool.connect();
      await client.query("BEGIN");
      await client.query(`UPDATE users SET ${column}=$1,updated_at=now() WHERE id=$2`,[nextHash,request.auth.user_id]);
      await client.query("UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND id<>$2 AND revoked_at IS NULL",[request.auth.user_id,request.auth.session_id]);
      await client.query(
        "INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'own_credential_changed','user',$2,$3::jsonb)",
        [request.auth.user_id,request.auth.user_id,JSON.stringify({ credential_type: child ? "passphrase" : "password", other_sessions_revoked: true })]
      );
      await client.query("COMMIT");
      return response.json({ status: "credential_changed", otherSessionsRevoked: true });
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({ error: "credential_change_unavailable" });
    } finally {
      client?.release();
    }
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

  router.use("/operations", createOperationsRouter({ pool }));

  return router;
}

