import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

const MIGRATION_FILE = /^\d{4}_[a-z0-9_]+\.sql$/;
// New lock key avoids any stale session-level lock left by older pooled connections.
const ADVISORY_LOCK_ID = "731946205185";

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
      throw new Error(\`Migration \${name} is empty.\`);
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
    // Transaction-scoped advisory locks are safe with Neon/PgBouncer transaction pooling.
    await client.query("BEGIN");
    try {
      await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [ADVISORY_LOCK_ID]);
      await client.query(\`
        CREATE TABLE IF NOT EXISTS sauti_yetu_schema_migrations (
          migration_name TEXT PRIMARY KEY,
          checksum CHAR(64) NOT NULL,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      \`);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }

    for (const migration of migrations) {
      await client.query("BEGIN");
      try {
        await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [ADVISORY_LOCK_ID]);
        const result = await client.query(
          "SELECT checksum FROM sauti_yetu_schema_migrations WHERE migration_name=$1",
          [migration.name]
        );
        const previousChecksum = result.rows[0]?.checksum;
        if (previousChecksum) {
          if (previousChecksum !== migration.checksum) {
            throw new Error(
              \`Applied migration \${migration.name} has changed. Create a new migration instead of editing an applied file.\`
            );
          }
          await client.query("COMMIT");
          continue;
        }

        await client.query(normalizeMigrationSql(migration.sql));
        await client.query(
          "INSERT INTO sauti_yetu_schema_migrations (migration_name, checksum) VALUES ($1, $2)",
          [migration.name, migration.checksum]
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        if (error.message.includes("has changed. Create a new migration")) throw error;
        throw new Error(\`Migration \${migration.name} failed: \${error.message}\`, { cause: error });
      }

      applied.push(migration.name);
      logger(\`Applied \${migration.name}\`);
    }

    return { discovered: migrations.length, applied };
  } finally {
    client.release();
  }
}
