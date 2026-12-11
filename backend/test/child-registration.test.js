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

test("child registration creates a pending account and consent with encrypted guardian contact", async () => {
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
          if (sql.includes("INSERT INTO guardian_consents")) return { rows: [{ id: "3f1e2d4c-5b6a-4789-8abc-1234567890ab" }] };
          return { rows: [] };
        },
        release() {}
      };
    }
  };
  await withServer(createApp({ pool, fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const response = await fetch(`${baseUrl}/auth/register/child`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        childName: "Sample Child", age: 13, school: "Mombasa School",
        subCounty: "Nyali", ward: "Frere Town", guardianName: "Sample Guardian",
        guardianPhone: "0712345678", passphrase: "mango river ocean", guardianAttestation: true
      })
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.application.status, "pending");
    assert.match(body.loginId, /^SY-[A-F0-9]{8}$/);
    const userInsert = statements.find(({ sql }) => sql.includes("INSERT INTO users"));
    assert.ok(userInsert);
    assert.ok(Buffer.isBuffer(userInsert.params[6]));
    assert.ok(Buffer.isBuffer(userInsert.params[7]));
    assert.notEqual(userInsert.params[7].toString("utf8"), "254712345678");
    assert.ok(userInsert.params[8].startsWith("$argon2"));
    assert.ok(statements.some(({ sql }) => sql.includes("INSERT INTO guardian_consents")));
    assert.ok(statements.some(({ sql }) => sql.includes("INSERT INTO audit_logs")));
    assert.ok(statements.some(({ sql }) => sql === "COMMIT"));
  });
});

test("registration rejects invalid guardian phone and absent guardian attestation", async () => {
  const pool = { async query() { throw new Error("Database should not be queried"); } };
  await withServer(createApp({ pool, fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const body = {
      childName: "Sample Child", age: 13, school: "Mombasa School", subCounty: "Nyali",
      ward: "Frere Town", guardianName: "Guardian", guardianPhone: "12345",
      passphrase: "mango river ocean", guardianAttestation: true
    };
    const invalidPhone = await fetch(`${baseUrl}/auth/register/child`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
    });
    assert.equal(invalidPhone.status, 400);
    const noConsent = await fetch(`${baseUrl}/auth/register/child`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, guardianPhone: "0712345678", guardianAttestation: false })
    });
    assert.equal(noConsent.status, 400);
  });
});
