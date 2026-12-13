import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { createApp } from "../src/server.js";

const userId = "4f1e2d4c-5b6a-4789-8abc-1234567890ab";
const cookie = "sauti_yetu_session=consent-session-token";
const csrf = "consent-csrf-token";
const csrfHash = createHash("sha256").update(csrf).digest();
const secret = "a-test-fingerprint-secret-that-is-long-enough";

function makePool(role) {
  const statements = [];
  return {
    statements,
    async query(sql) {
      if (sql.includes("FROM auth_sessions s")) return { rows: [{
        session_id: "session-1", user_id: userId, csrf_token_hash: csrfHash,
        expires_at: new Date(Date.now() + 60000), role, status: "active", full_name: "Test coordinator"
      }] };
      if (sql.includes("UPDATE auth_sessions SET last_seen_at")) return { rows: [] };
      throw new Error("Unexpected pool query: " + sql);
    },
    async connect() {
      return {
        async query(sql, params = []) {
          statements.push({ sql, params });
          if (sql.includes("SELECT id FROM guardian_consents")) return { rows: [], rowCount: 0 };
          if (sql.includes("INSERT INTO users")) return { rows: [{ id: "9b9d7e0a-8f1e-4c2d-9a31-2aef8e8b6f20" }], rowCount: 1 };
          if (sql.includes("INSERT INTO guardian_consents")) return { rows: [{ id: "1b9d7e0a-8f1e-4c2d-9a31-2aef8e8b6f20", verified_at: new Date().toISOString() }], rowCount: 1 };
          return { rows: [], rowCount: 1 };
        },
        release() {}
      };
    }
  };
}

async function serve(app, run) {
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}

const payload = {
  fullName: "Sample Child", age: 13, guardianName: "Sample Guardian",
  paperConsentReference: "KCA-MSA-2026-0001",
  consentTextVersion: "sauti-yetu-guardian-consent-v1"
};

test("coordinator creates a child account only after recording in-person paper consent", async () => {
  const pool = makePool("coordinator");
  await serve(createApp({ pool, fingerprintSecret: secret, guardianConsentEnrollmentEnabled: true }), async base => {
    const response = await fetch(base + "/auth/coordinator/children", {
      method: "POST",
      headers: { cookie, "x-csrf-token": csrf, "content-type": "application/json" },
      body: JSON.stringify(payload)
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.account.status, "active");
    assert.match(body.account.username, /^mcc[a-f0-9]{12}$/);
    assert.ok(body.initialPassphrase.length >= 20);
    assert.equal(body.consent.verificationMethod, "in_person_paper");
    assert.ok(pool.statements.some(item => item.sql.includes("INSERT INTO guardian_consents") && item.params.includes(payload.paperConsentReference)));
    assert.ok(pool.statements.some(item => item.sql.includes("guardian_paper_consent_verified")));
    assert.ok(pool.statements.some(item => item.sql === "COMMIT"));
  });
});

test("persistent child enrollment stays disabled until the consent form and procedure are approved", async () => {
  const pool = makePool("coordinator");
  await serve(createApp({ pool, fingerprintSecret: secret }), async base => {
    const response = await fetch(base + "/auth/coordinator/children", {
      method: "POST",
      headers: { cookie, "x-csrf-token": csrf, "content-type": "application/json" },
      body: JSON.stringify(payload)
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "child_enrollment_not_enabled" });
  });
});

test("administrator cannot use the coordinator-only child enrollment route", async () => {
  const pool = makePool("admin");
  await serve(createApp({ pool, fingerprintSecret: secret, guardianConsentEnrollmentEnabled: true }), async base => {
    const response = await fetch(base + "/auth/coordinator/children", {
      method: "POST",
      headers: { cookie, "x-csrf-token": csrf, "content-type": "application/json" },
      body: JSON.stringify(payload)
    });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "coordinator_access_required" });
  });
});

test("child enrollment rejects extra personal-data fields", async () => {
  const pool = makePool("coordinator");
  await serve(createApp({ pool, fingerprintSecret: secret, guardianConsentEnrollmentEnabled: true }), async base => {
    const response = await fetch(base + "/auth/coordinator/children", {
      method: "POST",
      headers: { cookie, "x-csrf-token": csrf, "content-type": "application/json" },
      body: JSON.stringify({ ...payload, guardianPhone: "+254700000000" })
    });
    assert.equal(response.status, 400);
  });
});
