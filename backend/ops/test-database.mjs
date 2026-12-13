import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before } from "node:test";
import { createOpsPool, getOpsPool } from "./db.js";

function readOpsTestUrlFromEnvFile() {
  const envPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".env");
  if (!fs.existsSync(envPath)) return "";
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.startsWith("OPS_TEST_DATABASE_URL=")) continue;
    return trimmed.slice("OPS_TEST_DATABASE_URL=".length).trim().replace(/^['"]|['"]$/g, "");
  }
  return "";
}

function assertLocalTestUrl(configured) {
  const control = new URL(configured);
  const host = control.hostname;
  if (control.protocol !== "postgresql:" ||
      !["127.0.0.1", "localhost"].includes(host) ||
      host.endsWith("neon.tech") ||
      control.pathname !== "/postgres" ||
      control.searchParams.get("sslmode") !== "disable" ||
      [...control.searchParams.keys()].some((key) => key !== "sslmode")) {
    throw new Error("OPS_TEST_DATABASE_URL debe apuntar a postgres local (/postgres?sslmode=disable) y no a Neon.");
  }
  return control;
}

// Each integration test file owns a fresh local database. Neon URLs are rejected.
export function useIsolatedOpsDatabase() {
  const configured = process.env.OPS_TEST_DATABASE_URL || readOpsTestUrlFromEnvFile();
  if (!configured) return false;
  const control = assertLocalTestUrl(configured);
  const name = `ops_test_${randomUUID().replaceAll("-", "")}`;
  const url = new URL(control);
  url.pathname = `/${name}`;
  let controlPool;
  let created = false;
  before(async () => {
    controlPool = createOpsPool(control.href);
    await controlPool.query(`CREATE DATABASE ${name} TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'`);
    created = true;
    process.env.DATABASE_URL = process.env.DATABASE_URL_MIGRATE = url.href;
  });
  after(async () => {
    try {
      if (created) {
        await getOpsPool().end();
        await controlPool.query(`DROP DATABASE ${name} WITH (FORCE)`);
      }
    } finally {
      await controlPool?.end();
    }
  });
  return true;
}
