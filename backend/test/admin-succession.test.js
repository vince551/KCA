import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { createApp } from "../src/server.js";

const actorId = "4f1e2d4c-5b6a-4789-8abc-1234567890ab";
const otherId = "5f1e2d4c-5b6a-4789-8abc-1234567890ab";
const cookie = "sauti_yetu_session=test-session-token";
const csrfToken = "test-csrf-token";
const csrfHash = createHash("sha256").update(csrfToken).digest();

async function withServer(app, run) {
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}

function poolFor(role, transactionQuery = async () => ({ rows: [] })) {
  const statements = [];
  return {
    statements,
    async query(sql) {
      if (sql.includes("FROM auth_sessions s")) return { rows: [{
        session_id: "session-1", user_id: actorId, csrf_token_hash: csrfHash,
        expires_at: new Date(Date.now() + 60000), role, status: "active", full_name: "Test User"
      }] };
      if (sql.includes("UPDATE auth_sessions SET last_seen_at")) return { rows: [] };
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql, params = []) { statements.push({ sql, params }); return transactionQuery(sql, params); },
        release() {}
      };
    }
  };
}

const app = pool => createApp({ pool, fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" });

test("administrator can propose a successor without immediately losing authority", async () => {
  const successionId = "6f1e2d4c-5b6a-4789-8abc-1234567890ab";
  const pool = poolFor("admin", async (sql, params) => {
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) return { rows: [] };
    if (sql.includes("SELECT id, role, status FROM users WHERE id=$1 FOR UPDATE")) {
      return { rows: [{ id: params[0], role: params[0] === actorId ? "admin" : "coordinator", status: "active" }] };
    }
    if (sql.includes("SELECT id FROM administrator_succession")) return { rows: [] };
    if (sql.includes("INSERT INTO administrator_succession")) return { rows: [{ id: successionId, status: "pending", created_at: new Date() }] };
    if (sql.includes("INSERT INTO audit_logs")) return { rows: [] };
    throw new Error("Unexpected query: " + sql);
  });
  await withServer(app(pool), async baseUrl => {
    const response = await fetch(baseUrl + "/auth/admin/succession", {
      method: "POST", headers: { cookie, "x-csrf-token": csrfToken, "content-type": "application/json" },
      body: JSON.stringify({ successorId: otherId, outgoingNextRole: "coordinator", reason: "Formal transfer following the end of the current administrator's term." })
    });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).succession.status, "pending");
    assert.equal(pool.statements.some(item => item.sql.includes("UPDATE users SET role")), false);
    assert.ok(pool.statements.some(item => item.sql.includes("administrator_succession_proposed")));
  });
});

test("only the nominated successor can accept and their old sessions are revoked", async () => {
  const successionId = "7f1e2d4c-5b6a-4789-8abc-1234567890ab";
  const pool = poolFor("coordinator", async (sql, params) => {
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) return { rows: [] };
    if (sql.includes("SELECT * FROM administrator_succession")) return { rows: [{
      id: successionId, outgoing_admin_id: otherId, successor_id: actorId, status: "pending"
    }] };
    if (sql.includes("SELECT id,role,status FROM users")) return { rows: [{ id: actorId, role: "coordinator", status: "active" }] };
    if (sql.includes("UPDATE users SET role='admin'")) return { rows: [] };
    if (sql.includes("UPDATE auth_sessions SET revoked_at")) return { rows: [] };
    if (sql.includes("UPDATE administrator_succession")) return { rows: [] };
    if (sql.includes("INSERT INTO audit_logs")) return { rows: [] };
    throw new Error("Unexpected query: " + sql);
  });
  await withServer(app(pool), async baseUrl => {
    const response = await fetch(baseUrl + "/auth/admin/succession/" + successionId + "/accept", {
      method: "POST", headers: { cookie, "x-csrf-token": csrfToken }
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "accepted", requiresFreshSignIn: true, outgoingAdministratorRetainsAccess: true });
    assert.ok(pool.statements.some(item => item.sql.includes("UPDATE users SET role='admin'")));
    assert.ok(pool.statements.some(item => item.sql.includes("UPDATE auth_sessions SET revoked_at")));
  });
});

test("non-administrators cannot initiate administrator succession", async () => {
  const pool = poolFor("coordinator");
  await withServer(app(pool), async baseUrl => {
    const response = await fetch(baseUrl + "/auth/admin/succession", {
      method: "POST", headers: { cookie, "x-csrf-token": csrfToken, "content-type": "application/json" },
      body: JSON.stringify({ successorId: otherId, outgoingNextRole: "coordinator", reason: "A sufficiently detailed reason for this transfer." })
    });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "permission_denied" });
  });
});
