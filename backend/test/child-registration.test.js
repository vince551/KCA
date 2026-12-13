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

test("pseudonymous guest contributions enter the restricted moderation queue without an account", async () => {
  const statements = [];
  const contributionId = "4f1e2d4c-5b6a-4789-8abc-1234567890ab";
  const pool = {
    async query() { throw new Error("Guest route must use a transaction client."); },
    async connect() {
      return {
        async query(sql, params = []) {
          statements.push({ sql, params });
          if (sql.includes("AS attempts")) return { rows: [{ attempts: 0 }] };
          if (sql.includes("INSERT INTO concerns")) return { rows: [{ id: contributionId }] };
          return { rows: [], rowCount: 1 };
        },
        release() {}
      };
    }
  };

  await withServer(createApp({ pool, fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const response = await fetch(`${baseUrl}/auth/guest/voices`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        theme: "education",
        title: "Improve access to learning materials",
        description: "Children in our community need better access to learning materials."
      })
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.deepEqual(body.contribution, { id: contributionId, status: "submitted" });
    const insert = statements.find(({ sql }) => sql.includes("INSERT INTO concerns"));
    assert.ok(insert);
    assert.match(insert.sql, /submitted_by, theme, title, description, is_public/);
    assert.equal(insert.params[0], "education");
    assert.ok(insert.sql.includes("false"));
    assert.ok(statements.some(({ sql }) => sql.includes("guest_voice_submitted")));
  });
});

test("guest contribution rejects identity fields and malformed content", async () => {
  const pool = { async query() { throw new Error("Database should not be queried"); } };
  await withServer(createApp({ pool, fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const response = await fetch(`${baseUrl}/auth/guest/voices`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        theme: "education",
        title: "A contribution title",
        description: "A contribution with an identity attached.",
        school: "Example School",
        age: 13
      })
    });
    assert.equal(response.status, 400);
  });
});

test("legacy persistent child registration is closed until guardian consent is implemented", async () => {
  const pool = { async query() { throw new Error("Database should not be queried"); } };
  await withServer(createApp({ pool, fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const response = await fetch(`${baseUrl}/auth/register/child`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        childName: "Sample Child", username: "sample.child13", age: 13,
        school: "Mombasa School", subCounty: "Nyali", ward: "Frere Town",
        passphrase: "mango river ocean"
      })
    });
    assert.equal(response.status, 410);
    assert.equal((await response.json()).error, "guardian_consent_required");
  });
});
