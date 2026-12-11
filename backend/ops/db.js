import pg from "pg";
import { redactConnectionString } from "./redact.js";

const APP_TZ = "America/Montevideo";

function sslForUrl(url) {
  const raw = String(url || "");
  if (/sslmode=disable/i.test(raw)) return false;
  return { rejectUnauthorized: true };
}

export function createOpsPool(connectionString = process.env.DATABASE_URL) {
  const url = String(connectionString || "").trim();
  if (!url) return null;
  return new pg.Pool({
    connectionString: url,
    max: Number(process.env.OPS_DB_POOL_MAX || 5),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 15_000,
    ssl: sslForUrl(url)
  });
}

let sharedPool = undefined;

export function getOpsPool() {
  if (sharedPool !== undefined) return sharedPool;
  sharedPool = createOpsPool();
  return sharedPool;
}

export function opsDatabaseStatus(pool = getOpsPool()) {
  if (!pool) return "unconfigured";
  return "configured";
}

export async function pingOpsDatabase(pool = getOpsPool()) {
  if (!pool) return { ok: false, status: "unconfigured" };
  const client = await pool.connect();
  try {
    await client.query("SELECT 1 AS ok");
    return { ok: true, status: "connected" };
  } finally {
    client.release();
  }
}

export function describeOpsEnv() {
  return {
    timezone: APP_TZ,
    database: opsDatabaseStatus(),
    connectionHint: process.env.DATABASE_URL
      ? redactConnectionString(process.env.DATABASE_URL).replace(/\?.*$/, "")
      : ""
  };
}

export { APP_TZ };
