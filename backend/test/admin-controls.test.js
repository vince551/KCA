import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { createApp } from "../src/server.js";

const userId = "4f1e2d4c-5b6a-4789-8abc-1234567890ab";
const sessionToken = "test-session-token";
const csrfToken = "test-csrf-token";
const cookie = `sauti_yetu_session=${sessionToken}`;
const csrfHash = createHash("sha256").update(csrfToken).digest();

async function withServer(app, run) {
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}

function sessionPool(role, clientQuery = async () => ({ rows: [] }), directQuery = async () => ({ rows: [] })) {
  const statements = [];
  return {
    statements,
    async query(sql, params = []) {
      if (sql.includes("FROM auth_sessions s")) return { rows: [{
        session_id: "session-1", user_id: userId, csrf_token_hash: csrfHash,
        expires_at: new Date(Date.now() + 60_000), role, status: "active", full_name: "Test User"
      }] };
      if (sql.includes("UPDATE auth_sessions SET last_seen_at")) return { rows: [] };
      return directQuery(sql, params);
    },
    async connect() {
      return {
        async query(sql, params = []) {
          statements.push({ sql, params });
          return clientQuery(sql, params);
        },
        release() {}
      };
    }
  };
}

test("coordinator can verify an active public child as a delegate with an audit record", async () => {
  const candidateId = "6f1e2d4c-5b6a-4789-8abc-1234567890ab";
  const pool = sessionPool("coordinator", async sql => {
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
    if (sql.includes("SELECT id, role, status, password_hash, passphrase_hash FROM users")) return {
      rows: [{ id: candidateId, role: "public_child", status: "active" }]
    };
    if (sql.includes("UPDATE users SET role = 'delegate'")) return { rows: [] };
    if (sql.includes("INSERT INTO audit_logs")) return { rows: [] };
    throw new Error("Unexpected transaction query: " + sql);
  });
  await withServer(createApp({ pool, fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const response = await fetch(`${baseUrl}/auth/coordinator/delegates/${candidateId}/verify`, {
      method: "POST",
      headers: { cookie, "x-csrf-token": csrfToken, "content-type": "application/json" },
      body: JSON.stringify({ verificationReference: "ELECTION-2026-014", notes: "Verified by the authorised coordinator." })
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      account: { id: candidateId, role: "delegate", status: "active" }
    });
    assert.ok(pool.statements.some(item => item.sql.includes("INSERT INTO audit_logs")));
    assert.ok(pool.statements.some(item => item.sql === "COMMIT"));
  });
});

test("coordinator cannot access administrator account listings", async () => {
  const pool = sessionPool("coordinator");
  await withServer(createApp({ pool, fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const response = await fetch(`${baseUrl}/auth/admin/accounts`, { headers: { cookie } });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "permission_denied" });
  });
});

test("administrator account listing returns account-management fields only", async () => {
  const pool = sessionPool("admin", undefined, async sql => {
    if (sql.includes("FROM users") && sql.includes("ORDER BY created_at DESC")) {
      return { rows: [{ id: userId, full_name: "Test User", role: "coordinator", status: "active" }] };
    }
    if (sql.includes("INSERT INTO audit_logs")) return { rows: [] };
    throw new Error("Unexpected direct query: " + sql);
  });
  await withServer(createApp({ pool, fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const response = await fetch(`${baseUrl}/auth/admin/accounts?status=active`, { headers: { cookie } });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.accounts.length, 1);
    assert.equal(body.accounts[0].role, "coordinator");
  });
});


test("administrator can read filtered audit events and coordinators cannot", async () => {
  const pool = sessionPool("admin", undefined, async (sql, params) => {
    if (sql.includes("FROM audit_logs a")) {
      assert.equal(params[0], "account");
      assert.equal(params[1], 25);
      return { rows: [{
        id: "1", action: "account_suspended", entity_type: "user",
        entity_id: userId, metadata: { previous_status: "active", new_status: "suspended" },
        created_at: new Date("2026-12-12T06:00:00Z"),
        actor_name: "Test Administrator", actor_email: "admin@example.test"
      }] };
    }
    throw new Error("Unexpected direct query: " + sql);
  });
  await withServer(createApp({ pool, fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const response = await fetch(`${baseUrl}/auth/admin/audit?q=account&limit=25`, { headers: { cookie } });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.events.length, 1);
    assert.equal(body.events[0].action, "account_suspended");
    assert.equal(body.events[0].actor_name, "Test Administrator");
  });

  const coordinatorPool = sessionPool("coordinator");
  await withServer(createApp({ pool: coordinatorPool, fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const response = await fetch(`${baseUrl}/auth/admin/audit`, { headers: { cookie } });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "permission_denied" });
  });
});

test("audit filters reject invalid limits", async () => {
  const pool = sessionPool("admin");
  await withServer(createApp({ pool, fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const response = await fetch(`${baseUrl}/auth/admin/audit?limit=500`, { headers: { cookie } });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "invalid_audit_filters" });
  });
});


test("administrator overview returns live aggregate account and recent audit data", async () => {
  const pool = sessionPool("admin", undefined, async sql => {
    if (sql.includes("count(*) FILTER")) {
      return { rows: [{ total: 14, active: 10, suspended: 2, pending: 2 }] };
    }
    if (sql.includes("GROUP BY role")) {
      return { rows: [{ role: "public_child", count: 8 }, { role: "admin", count: 1 }] };
    }
    if (sql.includes("FROM audit_logs a")) {
      return { rows: [{ id: "9", action: "account_reactivated", entity_type: "user", created_at: new Date(), actor_name: "Test Administrator" }] };
    }
    throw new Error("Unexpected direct query: " + sql);
  });
  await withServer(createApp({ pool, fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const response = await fetch(`${baseUrl}/auth/admin/summary`, { headers: { cookie } });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.summary.total, 14);
    assert.equal(body.summary.active, 10);
    assert.equal(body.roles[0].role, "public_child");
    assert.equal(body.recentEvents[0].action, "account_reactivated");
  });
});


test("administrator cannot suspend the last active administrator", async () => {
  const targetId = "7f1e2d4c-5b6a-4789-8abc-1234567890ab";
  const pool = sessionPool("admin", async sql => {
    if (["BEGIN","ROLLBACK","COMMIT"].includes(sql)) return { rows: [] };
    if (sql.includes("SELECT id, role, status, password_hash, passphrase_hash FROM users")) return { rows: [{ id: targetId, role: "admin", status: "active" }] };
    if (sql.includes("active_admins")) return { rows: [{ active_admins: 1 }] };
    throw new Error("Unexpected transaction query: " + sql);
  });
  await withServer(createApp({ pool, fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const response = await fetch(`${baseUrl}/auth/admin/accounts/${targetId}/status`, {
      method: "PATCH", headers: { cookie, "x-csrf-token": csrfToken, "content-type": "application/json" },
      body: JSON.stringify({ status: "suspended" })
    });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "cannot_suspend_last_active_admin" });
    assert.equal(pool.statements.some(item => item.sql.includes("UPDATE users SET status")), false);
  });
});

test("administrator cannot demote the last active administrator", async () => {
  const targetId = "8f1e2d4c-5b6a-4789-8abc-1234567890ab";
  const pool = sessionPool("admin", async sql => {
    if (["BEGIN","ROLLBACK","COMMIT"].includes(sql)) return { rows: [] };
    if (sql.includes("SELECT id, role, status, password_hash, passphrase_hash FROM users")) return { rows: [{ id: targetId, role: "admin", status: "active" }] };
    if (sql.includes("active_admins")) return { rows: [{ active_admins: 1 }] };
    throw new Error("Unexpected transaction query: " + sql);
  });
  await withServer(createApp({ pool, fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const response = await fetch(`${baseUrl}/auth/admin/accounts/${targetId}/role`, {
      method: "PATCH", headers: { cookie, "x-csrf-token": csrfToken, "content-type": "application/json" },
      body: JSON.stringify({ role: "coordinator", reason: "Transfer of responsibilities" })
    });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "cannot_demote_last_active_admin" });
    assert.equal(pool.statements.some(item => item.sql.includes("UPDATE users SET role")), false);
  });
});

test("administrator can promote a public child to delegate", async () => {
  const targetId = "9f1e2d4c-5b6a-4789-8abc-1234567890ab";
  const pool = sessionPool("admin", async sql => {
    if (["BEGIN","ROLLBACK","COMMIT"].includes(sql)) return { rows: [] };
    if (sql.includes("SELECT id, role, status, password_hash, passphrase_hash FROM users")) return { rows: [{ id: targetId, role: "public_child", status: "active", password_hash: null, passphrase_hash: "child-hash" }] };
    if (sql.includes("UPDATE users SET role = $1")) return { rows: [] };
    if (sql.includes("UPDATE auth_sessions SET revoked_at")) return { rows: [] };
    if (sql.includes("INSERT INTO audit_logs")) return { rows: [] };
    throw new Error("Unexpected transaction query: " + sql);
  });
  await withServer(createApp({ pool, fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const response = await fetch(`${baseUrl}/auth/admin/accounts/${targetId}/role`, {
      method: "PATCH", headers: { cookie, "x-csrf-token": csrfToken, "content-type": "application/json" },
      body: JSON.stringify({ role: "delegate", reason: "Delegate election result" })
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { account: { id: targetId, role: "delegate" }, sessionsRevoked: true });
  });
});


test("coordinator access to delegate-verification candidates is audit-logged",async()=>{
 let auditLogged=false;
 const pool=sessionPool("coordinator",undefined,async sql=>{
  if(sql.includes("FROM users")&&sql.includes("role = 'public_child'"))return {rows:[{id:userId,full_name:"Test Child",age:14,school:"Test School",county:"Mombasa",sub_county:"Nyali",ward:"Kongowea"}]};
  if(sql.includes("INSERT INTO audit_logs")){auditLogged=true;return {rows:[]};}
  throw new Error("Unexpected direct query: "+sql);
 });
 await withServer(createApp({pool,fingerprintSecret:"a-test-fingerprint-secret-that-is-long-enough"}),async baseUrl=>{
  const response=await fetch(baseUrl+"/auth/coordinator/delegates/candidates",{headers:{cookie}});
  assert.equal(response.status,200);assert.equal((await response.json()).candidates.length,1);
  assert.equal(auditLogged,true);
 });
});
