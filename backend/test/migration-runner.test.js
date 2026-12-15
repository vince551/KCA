import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  discoverMigrations,
  migrationChecksum,
  normalizeMigrationSql,
  runMigrations
} from "../src/migration-runner.js";

async function temporaryMigrations(files) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "sauti-migrations-"));
  for (const [name, sql] of Object.entries(files)) {
    await writeFile(path.join(directory, name), sql);
  }
  return directory;
}

function fakePool(initial = []) {
  const applied = new Map(initial);
  const calls = [];
  let transaction = false;
  const client = {
    async query(sql, params = []) {
      calls.push({ sql: sql.trim(), params });
      if (sql.includes("SELECT checksum FROM sauti_yetu_schema_migrations WHERE migration_name=$1")) {
        const checksum = applied.get(params[0]);
        return { rows: checksum ? [{ checksum }] : [] };
      }
      if (sql.startsWith("INSERT INTO sauti_yetu_schema_migrations")) {
        applied.set(params[0], params[1]);
      }
      if (sql.trim() === "BEGIN") transaction = true;
      if (sql.trim() === "COMMIT") transaction = false;
      if (sql.trim() === "ROLLBACK") transaction = false;
      return { rows: [] };
    },
    release() { calls.push({ released: true }); }
  };
  return {
    applied,
    calls,
    connect: async () => client,
    get inTransaction() { return transaction; }
  };
}

test("normalizes transaction wrappers so migration and ledger insert share one transaction", () => {
  assert.equal(normalizeMigrationSql("\nBEGIN;\nCREATE TABLE example(id int);\nCOMMIT;\n"), "CREATE TABLE example(id int);");
});

test("normalizes transaction wrappers after leading SQL comments", () => {
  assert.equal(
    normalizeMigrationSql("-- migration header\n/* details */\nBEGIN;\nCREATE TABLE example(id int);\nCOMMIT;"),
    "CREATE TABLE example(id int);"
  );
});

test("discovers migrations in numeric order and ignores unrelated files", async () => {
  const directory = await temporaryMigrations({
    "0002_second.sql": "BEGIN; SELECT 2; COMMIT;",
    "README.md": "not a migration",
    "0001_first.sql": "BEGIN; SELECT 1; COMMIT;"
  });
  try {
    const migrations = await discoverMigrations(directory);
    assert.deepEqual(migrations.map((item) => item.name), ["0001_first.sql", "0002_second.sql"]);
    assert.equal(migrations[0].checksum, migrationChecksum(migrations[0].sql));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("curated public voice migration preserves the public API projection and excludes private narratives", async () => {
  const migration = await readFile(new URL("../database/migrations/0013_curated_public_voice_summaries.sql", import.meta.url), "utf8");
  assert.match(migration, /public_summary AS title/);
  assert.match(migration, /county, sub_county, ward, status, urgency, created_at/);
  assert.match(migration, /public_summary IS NOT NULL/);
  assert.match(migration, /status <> 'referred_to_safeguarding'/);
  assert.match(migration, /theme <> 'protection'/);
  assert.doesNotMatch(migration, /SELECT[^;]*(description|submitted_by|moderation_note)/is);
});

test("applies each migration once and records it", async () => {
  const directory = await temporaryMigrations({
    "0001_first.sql": "BEGIN; CREATE TABLE first_table(id int); COMMIT;",
    "0002_second.sql": "BEGIN; CREATE TABLE second_table(id int); COMMIT;"
  });
  const pool = fakePool();
  try {
    const first = await runMigrations(pool, { directory });
    assert.deepEqual(first.applied, ["0001_first.sql", "0002_second.sql"]);
    assert.equal(pool.applied.size, 2);
    const second = await runMigrations(pool, { directory });
    assert.deepEqual(second.applied, []);
    assert.equal(pool.applied.size, 2);
    assert.equal(pool.inTransaction, false);
    assert.equal(pool.calls.filter((call) => call.released).length, 2);
    assert.equal(pool.calls.some((call) => call.sql?.includes("pg_advisory_lock(")), false);
    assert.equal(pool.calls.some((call) => call.sql?.includes("pg_advisory_unlock")), false);
    assert.ok(pool.calls.filter((call) => call.sql?.includes("pg_advisory_xact_lock")).length >= 4);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("refuses to run when an applied migration checksum changes", async () => {
  const directory = await temporaryMigrations({ "0001_first.sql": "BEGIN; SELECT 1; COMMIT;" });
  const original = migrationChecksum("BEGIN; SELECT 1; COMMIT;");
  const pool = fakePool([["0001_first.sql", original]]);
  try {
    await writeFile(path.join(directory, "0001_first.sql"), "BEGIN; SELECT 2; COMMIT;");
    await assert.rejects(
      runMigrations(pool, { directory }),
      /has changed\. Create a new migration/
    );
    assert.equal(pool.calls.some((call) => call.sql === "SELECT 1"), false);
    assert.equal(pool.calls.some((call) => call.sql?.includes("INSERT INTO sauti_yetu_schema_migrations")), false);
    assert.equal(pool.calls.filter((call) => call.released).length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rolls back and stops if a migration SQL statement fails", async () => {
  const directory = await temporaryMigrations({ "0001_first.sql": "BEGIN; INVALID SQL; COMMIT;" });
  const pool = fakePool();
  const originalConnect = pool.connect;
  pool.connect = async () => {
    const client = await originalConnect();
    const query = client.query;
    client.query = async (sql, params) => {
      if (sql.includes("INVALID SQL")) throw new Error("syntax error");
      return query(sql, params);
    };
    return client;
  };
  try {
    await assert.rejects(runMigrations(pool, { directory }), /Migration 0001_first.sql failed: syntax error/);
    assert.equal(pool.inTransaction, false);
    assert.equal(pool.applied.size, 0);
    assert.ok(pool.calls.some((call) => call.sql === "ROLLBACK"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
