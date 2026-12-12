import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createApp } from "../src/server.js";

async function withServer(app, run) {
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}

test("child registration creates an active username account with no guardian data", async () => {
  const statements = [];
  const pool = {
    async query(sql) {
      if (sql.includes("AS account_attempts")) return { rows: [{ account_attempts: 0, network_attempts: 0 }] };
      if (sql.includes("SELECT 1 FROM users")) return { rows: [], rowCount: 0 };
      throw new Error("Unexpected pool query");
    },
    async connect() {
      return {
        async query(sql, params = []) {
          statements.push({ sql, params });
          if (sql.includes("INSERT INTO users")) return { rows: [{ id: "4f1e2d4c-5b6a-4789-8abc-1234567890ab" }] };
          return { rows: [] };
        },
        release() {}
      };
    }
  };

  await withServer(createApp({ pool, fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const response = await fetch(`${baseUrl}/auth/register/child`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        childName: "Sample Child", username: "sample.child13", age: 13, school: "Mombasa School",
        subCounty: "Nyali", ward: "Frere Town", passphrase: "mango river ocean"
      })
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.account.status, "active");
    assert.equal(body.username, "sample.child13");
    const userInsert = statements.find(({ sql }) => sql.includes("INSERT INTO users"));
    assert.ok(userInsert);
    assert.equal(userInsert.params[1], "sample.child13");
    assert.ok(userInsert.params[7].startsWith("$argon2"));
    assert.match(userInsert.sql, /username/);
    assert.equal(userInsert.sql.includes("child_login_id_hash"), false);
    assert.equal(userInsert.sql.includes("guardian_phone"), false);
    assert.equal(statements.some(({ sql }) => sql.includes("INSERT INTO guardian_consents")), false);
    assert.ok(statements.some(({ sql }) => sql.includes("INSERT INTO audit_logs")));
    assert.ok(statements.some(({ sql }) => sql === "COMMIT"));
  });
});

test("registration rejects invalid child details and passphrases shorter than twelve characters", async () => {
  const pool = { async query() { throw new Error("Database should not be queried"); } };
  await withServer(createApp({ pool, fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const base = {
      childName: "Sample Child", username: "sample.child13", age: 13, school: "Mombasa School",
      subCounty: "Nyali", ward: "Frere Town", passphrase: "short"
    };
    const response = await fetch(`${baseUrl}/auth/register/child`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(base)
    });
    assert.equal(response.status, 400);
    const missingLocation = await fetch(`${baseUrl}/auth/register/child`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...base, passphrase: "a sufficiently long passphrase" , ward: "" })
    });
    assert.equal(missingLocation.status, 400);
  });
});
