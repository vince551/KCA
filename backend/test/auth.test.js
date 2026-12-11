import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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

test("login creates an opaque session and logout requires the session CSRF token", async () => {
  const passwordHash = await argon2.hash("correct horse battery staple", { type: argon2.argon2id });
  let csrfHash;
  let revoked = false;
  const user = {
    id: "9d6c4b7d-13d9-4e1f-8b1c-1f6e53a7a9a0",
    full_name: "Test Coordinator",
    role: "coordinator",
    status: "active",
    email_normalized: "coordinator@example.org",
    password_hash: passwordHash,
    passphrase_hash: null
  };
  const pool = {
    async query(sql, params = []) {
      if (sql.includes("AS account_attempts")) {
        return { rows: [{ account_attempts: 0, network_attempts: 0 }] };
      }
      if (sql.includes("FROM users") && sql.includes("child_login_id_hash")) {
        return { rows: [user] };
      }
      if (sql.includes("INSERT INTO auth_attempts")) return { rows: [] };
      if (sql.includes("INSERT INTO auth_sessions")) {
        csrfHash = params[2];
        return { rows: [] };
      }
      if (sql.includes("UPDATE users SET last_login_at")) return { rows: [] };
      if (sql.includes("FROM auth_sessions s")) {
        return {
          rows: [{
            session_id: "session-1",
            user_id: user.id,
            csrf_token_hash: csrfHash,
            expires_at: new Date(Date.now() + 60_000),
            role: user.role,
            status: "active",
            full_name: user.full_name
          }]
        };
      }
      if (sql.includes("UPDATE auth_sessions SET csrf_token_hash")) { csrfHash = params[0]; return { rows: [] }; }
      if (sql.includes("UPDATE auth_sessions SET last_seen_at")) return { rows: [] };
      if (sql.includes("UPDATE auth_sessions SET revoked_at")) {
        revoked = true;
        return { rows: [] };
      }
      throw new Error("Unexpected query in authentication test.");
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
      body: JSON.stringify({
        identifier: "Coordinator@Example.org",
        secret: "correct horse battery staple",
        accountType: "official"
      })
    });
    assert.equal(login.status, 200);
    const body = await login.json();
    assert.equal(body.user.role, "coordinator");
    assert.ok(body.user.permissions.includes("children:review"));
    assert.equal(body.user.permissions.includes("votes:cast"), false);
    assert.ok(body.csrfToken);
    const setCookie = login.headers.get("set-cookie");
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /Secure/i);
    assert.match(setCookie, /SameSite=None/i);
    const cookie = setCookie.split(";")[0];

    const me = await fetch(`${baseUrl}/auth/me`, { headers: { cookie } });
    assert.equal(me.status, 200);
    const restored = await me.json();
    assert.deepEqual(restored.user, { id: user.id, name: user.full_name, role: "coordinator", permissions: body.user.permissions });
    assert.ok(restored.csrfToken);

    const blockedLogout = await fetch(`${baseUrl}/auth/logout`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: "{}"
    });
    assert.equal(blockedLogout.status, 403);
    assert.equal(revoked, false);

    const logout = await fetch(`${baseUrl}/auth/logout`, {
      method: "POST",
      headers: { cookie, "x-csrf-token": restored.csrfToken }
    });
    assert.equal(logout.status, 200);
    assert.equal(revoked, true);
  });
});

test("authentication stays unavailable until the fingerprint secret is configured", async () => {
  const pool = { query: async () => ({ rows: [] }) };
  await withServer(createApp({ pool, fingerprintSecret: "too-short" }), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identifier: "person@example.org", secret: "some-long-secret" })
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "authentication_not_configured" });
  });
});
