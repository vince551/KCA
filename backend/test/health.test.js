import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createApp, loadConfig } from "../src/server.js";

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

test("live health endpoint responds without database configuration", async () => {
  await withServer(createApp(), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/health/live`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok", service: "sauti-yetu-api" });
  });
});

test("readiness fails closed when database is not configured", async () => {
  await withServer(createApp(), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/health/ready`);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { status: "not_ready", reason: "database_not_configured" });
  });
});

test("readiness succeeds only after a database query succeeds", async () => {
  const pool = { query: async () => ({ rows: [{ "?column?": 1 }] }) };
  await withServer(createApp({ pool }), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/health/ready`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ready", database: "connected" });
  });
});

test("environment configuration rejects invalid ports", () => {
  assert.throws(() => loadConfig({ NODE_ENV: "test", PORT: "70000" }));
});
