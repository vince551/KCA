import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createApp } from "../src/server.js";

const token = "x".repeat(40);
const userId = "4f1e2d4c-5b6a-4789-8abc-1234567890ab";

async function run(app, callback) {
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try { await callback(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise(resolve => server.close(resolve)); }
}

function makePool(activeAdmins = 0) {
  const statements = [];
  return {
    statements,
    async connect() {
      return {
        async query(sql) {
          statements.push(sql);
          if (sql.includes("SELECT count(*)::int AS existing_admins")) return { rows: [{ existing_admins: activeAdmins }] };
          if (sql.includes("SELECT id FROM users WHERE email_normalized")) return { rows: [], rowCount: 0 };
          if (sql.includes("INSERT INTO users")) return { rows: [{ id: userId }] };
          return { rows: [] };
        },
        release() {}
      };
    }
  };
}

test("bootstrap provisions the first admin and records an audit event", async () => {
  const pool = makePool();
  await run(createApp({ pool, bootstrapToken: token }), async url => {
    const response = await fetch(url + "/auth/bootstrap/first-admin", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-bootstrap-token": token },
      body: JSON.stringify({ fullName: "Test Administrator", email: "bootstrap-test@example.org", password: "P".repeat(24) })
    });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).account.role, "admin");
    assert.ok(pool.statements.includes("COMMIT"));
    assert.ok(pool.statements.some(sql => sql.includes("INSERT INTO audit_logs")));
  });
});

test("bootstrap refuses a second active administrator", async () => {
  const pool = makePool(1);
  await run(createApp({ pool, bootstrapToken: token }), async url => {
    const response = await fetch(url + "/auth/bootstrap/first-admin", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-bootstrap-token": token },
      body: JSON.stringify({ fullName: "Test Administrator", email: "another-test@example.org", password: "P".repeat(24) })
    });
    assert.equal(response.status, 409);
    assert.ok(pool.statements.includes("ROLLBACK"));
    assert.ok(!pool.statements.some(sql => sql.includes("INSERT INTO users")));
  });
});

test("bootstrap rejects an incorrect token", async () => {
  const pool = makePool();
  await run(createApp({ pool, bootstrapToken: token }), async url => {
    const response = await fetch(url + "/auth/bootstrap/first-admin", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-bootstrap-token": "wrong" },
      body: JSON.stringify({})
    });
    assert.equal(response.status, 404);
  });
});
