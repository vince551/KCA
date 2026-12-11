import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

const MIGRATION_FILE = /^\d{4}_[a-z0-9_]+\.sql$/;
const ADVISORY_LOCK_ID = "731946205184";

export function migrationChecksum(sql) {
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

export function normalizeMigrationSql(sql) {
  // Migration files may begin with SQL comments before their transaction wrapper.
  // Strip only a leading BEGIN after whitespace/comments, then the trailing COMMIT.
  return sql
    .replace(/^(?:(?:\s+)|(?:--[^\n]*(?:\n|$))|(?:\/\*[\s\S]*?\*\/))*BEGIN\s*;?/i, "")
    .replace(/COMMIT\s*;?\s*$/i, "")
    .trim();
}

export async function discoverMigrations(directory) {
  const names = (await readdir(directory))
    .filter((name) => MIGRATION_FILE.test(name))
    .sort();

  const migrations = [];
  for (const name of names) {
    const sql = await readFile(path.join(directory, name), "utf8");
    if (!normalizeMigrationSql(sql)) {
      throw new Error(`Migration ${name} is empty.`);
    }
    migrations.push({ name, sql, checksum: migrationChecksum(sql) });
  }
  return migrations;
}

export async function runMigrations(pool, { directory, logger = () => {} }) {
  if (!pool || typeof pool.connect !== "function") {
    throw new Error("A PostgreSQL pool is required to run migrations.");
  }

  const migrations = await discoverMigrations(directory);
  const client = await pool.connect();
  const applied = [];

  try {
    await client.query("SELECT pg_advisory_lock($1::bigint)", [ADVISORY_LOCK_ID]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS sauti_yetu_schema_migrations (
        migration_name TEXT PRIMARY KEY,
        checksum CHAR(64) NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const result = await client.query(
      "SELECT migration_name, checksum FROM sauti_yetu_schema_migrations ORDER BY migration_name"
    );
    const recorded = new Map(result.rows.map((row) => [row.migration_name, row.checksum]));

    for (const migration of migrations) {
      const previousChecksum = recorded.get(migration.name);
      if (previousChecksum) {
        if (previousChecksum !== migration.checksum) {
          throw new Error(
            `Applied migration ${migration.name} has changed. Create a new migration instead of editing an applied file.`
          );
        }
        continue;
      }

      await client.query("BEGIN");
      try {
        await client.query(normalizeMigrationSql(migration.sql));
        await client.query(
          "INSERT INTO sauti_yetu_schema_migrations (migration_name, checksum) VALUES ($1, $2)",
          [migration.name, migration.checksum]
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${migration.name} failed: ${error.message}`, { cause: error });
      }

      applied.push(migration.name);
      logger(`Applied ${migration.name}`);
    }

    return { discovered: migrations.length, applied };
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock($1::bigint)", [ADVISORY_LOCK_ID]);
    } finally {
      client.release();
    }
  }
}
