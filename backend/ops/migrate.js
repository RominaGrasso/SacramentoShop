import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createOpsPool } from "./db.js";
import { redactConnectionString } from "./redact.js";
import { loadBackendEnv } from "../load-env.js";

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(MODULE_DIR, "migrations");

export function listMigrationFiles() {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+_.*\.sql$/i.test(name))
    .sort()
    .map((name) => ({
      id: name.replace(/\.sql$/i, ""),
      fileName: name,
      filePath: path.join(MIGRATIONS_DIR, name)
    }));
}

export async function applyOpsMigrations(connectionString) {
  const url = String(connectionString || process.env.DATABASE_URL_MIGRATE || process.env.DATABASE_URL || "").trim();
  if (!url) {
    throw new Error("DATABASE_URL_MIGRATE or DATABASE_URL is required to migrate");
  }
  const pool = createOpsPool(url);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("CREATE SCHEMA IF NOT EXISTS ops");
    await client.query(`
      CREATE TABLE IF NOT EXISTS ops.schema_migrations (
        id TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    const applied = await client.query("SELECT id FROM ops.schema_migrations");
    const done = new Set(applied.rows.map((row) => row.id));
    const files = listMigrationFiles();
    const ran = [];
    for (const file of files) {
      if (done.has(file.id)) continue;
      const sql = fs.readFileSync(file.filePath, "utf8");
      await client.query(sql);
      await client.query("INSERT INTO ops.schema_migrations (id) VALUES ($1) ON CONFLICT (id) DO NOTHING", [
        file.id
      ]);
      ran.push(file.id);
    }
    await client.query("COMMIT");
    return { ok: true, applied: ran, skipped: files.filter((f) => done.has(f.id)).map((f) => f.id) };
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      /* ignore */
    }
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  loadBackendEnv();
  applyOpsMigrations()
    .then((result) => {
      // eslint-disable-next-line no-console
      console.log("[ops-migrate] ok", {
        applied: result.applied,
        skipped: result.skipped,
        url: redactConnectionString(process.env.DATABASE_URL_MIGRATE || process.env.DATABASE_URL || "")
      });
    })
    .catch((err) => {
      // eslint-disable-next-line no-console
      console.error("[ops-migrate] failed", err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
