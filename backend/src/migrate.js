import "dotenv/config";
import { fileURLToPath } from "node:url";
import { createPool, loadConfig } from "./server.js";
import { runMigrations } from "./migration-runner.js";

const config = loadConfig();
const pool = createPool(config);
const migrationDirectory = fileURLToPath(new URL("../database/migrations/", import.meta.url));

if (!pool) {
  process.stderr.write("DATABASE_URL is required. No migrations were run.\n");
  process.exitCode = 1;
} else {
  try {
    const result = await runMigrations(pool, {
      directory: migrationDirectory,
      logger: (message) => process.stdout.write(`${message}\n`)
    });
    process.stdout.write(
      result.applied.length
        ? `Migration complete: ${result.applied.length} applied, ${result.discovered} discovered.\n`
        : `Database is up to date: ${result.discovered} migrations verified.\n`
    );
  } catch (error) {
    process.stderr.write(`Migration failed: ${error.message}\n`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
