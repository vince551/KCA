import test from "node:test";
import assert from "node:assert/strict";
import argon2 from "argon2";
import { createServer } from "node:http";
import { createApp } from "../src/server.js";

async function withServer(app, run) {
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("coordinator can approve guardian consent and activate a public child atomically", async () => {
  const coordinatorId = "9d6c4b7d-13d9-4e1f-8b1c-1f6e53a7a9a0";
  const consentId = "3f1e2d4c-5b6a-4789-8abc-1234567890ab";
  const childId = "4f1e2d4c-5b6a-4789-8abc-1234567890ab";
  const passwordHash = await argon2.hash("coordinator secure password", { type: argon2.argon2id });
  let csrfHash;
  const statements = [];
  const coordinator = {
    id: coordinatorId,
    role: "coordinator",
    status: "active",
    email_normalized: "coordinator@example.org",
    password_hash: passwordHash,
    passphrase_hash: null
  };
  const application = {
    id: consentId,
    child_user_id: childId,
    consent_status: "pending",
    account_role: "public_child",
    account_status: "pending",
    paper_consent_reference: "KCA-MSA-2026-0099",
    verification_method: "in_person_paper",
    verified_by: coordinatorId,
    verified_at: new Date().toISOString()
  };
  const pool = {
    async query(sql, params = []) {
      if (sql.includes("AS account_attempts")) return { rows: [{ account_attempts: 0, network_attempts: 0 }] };
      if (sql.includes("FROM users") && sql.includes("child_login_id_hash")) return { rows: [coordinator] };
      if (sql.includes("INSERT INTO auth_attempts")) return { rows: [] };
      if (sql.includes("INSERT INTO auth_sessions")) { csrfHash = params[2]; return { rows: [] }; }
      if (sql.includes("UPDATE users SET last_login_at")) return { rows: [] };
      if (sql.includes("FROM auth_sessions s")) {
        return { rows: [{
          session_id: "session-1",
          user_id: coordinatorId,
          csrf_token_hash: csrfHash,
          expires_at: new Date(Date.now() + 60_000),
          role: "coordinator",
          status: "active"
        }] };
      }
      if (sql.includes("UPDATE auth_sessions SET last_seen_at")) return { rows: [] };
      if (sql.includes("FROM guardian_consents gc")) {
        return { rows: [{
          id: consentId,
          child_user_id: childId,
          guardian_name: "Guardian Example",
          consent_text_version: "v1",
          status: "pending",
          child_name: "Child Example",
          age: 13,
          school: "Mombasa School",
          county: "Mombasa",
          sub_county: "Nyali",
          ward: "Frere Town",
          account_role: "public_child"
        }] };
      }
      throw new Error("Unexpected pool query");
    },
    async connect() {
      return {
        async query(sql, params = []) {
          statements.push({ sql, params });
          if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql) || sql.includes("pg_advisory_xact_lock")) return { rows: [] };
          if (sql.includes("AS account_attempts")) return { rows: [{ account_attempts: 0, network_attempts: 0 }] };
          if (sql.includes("FROM users") && sql.includes("child_login_id_hash")) return pool.query(sql, params);
          if (sql.includes("INSERT INTO auth_attempts") || sql.includes("INSERT INTO auth_sessions") || sql.includes("UPDATE users SET last_login_at")) return pool.query(sql, params);
          if (sql.includes("SELECT gc.id, gc.child_user_id")) return { rows: [application] };
          return { rows: [] };
        },
        release() {}
      };
    }
  };

  await withServer(createApp({
    pool,
    production: true,
    fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough"
  }), async (baseUrl) => {
    const login = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identifier: "coordinator@example.org", secret: "coordinator secure password" })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";")[0];

    const queue = await fetch(`${baseUrl}/auth/coordinator/guardian-consents`, { headers: { cookie } });
    assert.equal(queue.status, 200);
    assert.equal((await queue.json()).applications.length, 1);

    const review = await fetch(`${baseUrl}/auth/coordinator/guardian-consents/${consentId}/review`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", "x-csrf-token": (await login.clone().json()).csrfToken },
      body: JSON.stringify({ decision: "approved", reason: "Guardian consent verified" })
    });
    assert.equal(review.status, 200);
    assert.deepEqual(await review.json(), {
      consent: { id: consentId, status: "approved" },
      account: { id: childId, activated: true }
    });
    assert.ok(statements.some(({ sql }) => sql === "BEGIN"));
    assert.ok(statements.some(({ sql }) => sql.includes("UPDATE guardian_consents")));
    assert.ok(statements.some(({ sql }) => sql.includes("UPDATE users SET status = 'active'")));
    assert.ok(statements.some(({ sql }) => sql.includes("INSERT INTO audit_logs")));
    assert.ok(statements.some(({ sql }) => sql === "COMMIT"));
  });
});

test("non-coordinator accounts cannot access the guardian consent queue", async () => {
  const passwordHash = await argon2.hash("public child passphrase", { type: argon2.argon2id });
  let csrfHash;
  const pool = {
    async query(sql) {
      if (sql.includes("AS account_attempts")) return { rows: [{ account_attempts: 0, network_attempts: 0 }] };
      if (sql.includes("FROM users") && sql.includes("child_login_id_hash")) {
        return { rows: [{
          id: "9d6c4b7d-13d9-4e1f-8b1c-1f6e53a7a9a0",
          role: "public_child",
          status: "active",
          email_normalized: null,
          password_hash: null,
          passphrase_hash: passwordHash
        }] };
      }
      if (sql.includes("INSERT INTO auth_attempts")) return { rows: [] };
      if (sql.includes("INSERT INTO auth_sessions")) { csrfHash = Buffer.from("unused"); return { rows: [] }; }
      if (sql.includes("UPDATE users SET last_login_at")) return { rows: [] };
      if (sql.includes("FROM auth_sessions s")) return { rows: [{
        session_id: "session-1",
        user_id: "9d6c4b7d-13d9-4e1f-8b1c-1f6e53a7a9a0",
        csrf_token_hash: csrfHash,
        expires_at: new Date(Date.now() + 60_000),
        role: "public_child",
        status: "active"
      }] };
      if (sql.includes("UPDATE auth_sessions SET last_seen_at")) return { rows: [] };
      throw new Error("Unexpected query");
    },
    async connect() {
      return {
        async query(sql, params = []) {
          if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql) || sql.includes("pg_advisory_xact_lock")) return { rows: [] };
          if (sql.includes("AS account_attempts")) return { rows: [{ account_attempts: 0, network_attempts: 0 }] };
          return pool.query(sql, params);
        },
        release() {}
      };
    }
  };
  await withServer(createApp({
    pool,
    production: true,
    fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough"
  }), async (baseUrl) => {
    const login = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identifier: "child-login-id", secret: "public child passphrase" })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const queue = await fetch(`${baseUrl}/auth/coordinator/guardian-consents`, { headers: { cookie } });
    assert.equal(queue.status, 403);
    assert.deepEqual(await queue.json(), { error: "coordinator_access_required" });
  });
});
