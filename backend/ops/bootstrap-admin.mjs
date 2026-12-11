import { loadBackendEnv } from "../load-env.js";
import { applyOpsMigrations } from "./migrate.js";
import { createOpsPool } from "./db.js";
import { hashPassword, normalizeEmail, passwordMeetsPolicy } from "./passwords.js";
import { redactConnectionString } from "./redact.js";

loadBackendEnv();

const email = normalizeEmail(process.env.OPS_BOOTSTRAP_EMAIL);
const password = String(process.env.OPS_BOOTSTRAP_PASSWORD || "");

if (!email || !passwordMeetsPolicy(password)) {
  console.error("[ops-bootstrap] set OPS_BOOTSTRAP_EMAIL and OPS_BOOTSTRAP_PASSWORD (min 12 chars)");
  process.exitCode = 1;
  process.exit();
}

await applyOpsMigrations();
const pool = createOpsPool(process.env.DATABASE_URL);
if (!pool) {
  console.error("[ops-bootstrap] DATABASE_URL missing");
  process.exit(1);
}

const existing = await pool.query("SELECT count(*)::int AS n FROM ops.users");
if (existing.rows[0].n > 0) {
  console.log("[ops-bootstrap] skipped: users already exist");
  await pool.end();
  process.exit(0);
}

const hash = await hashPassword(password);
await pool.query(
  `INSERT INTO ops.users (email, password_hash, role, display_name, first_name, last_name, must_change_password)
   VALUES ($1, $2, 'admin', 'Bootstrap admin', 'Bootstrap', 'admin', false)`,
  [email, hash]
);
console.log("[ops-bootstrap] created admin", email, redactConnectionString(process.env.DATABASE_URL || ""));
await pool.end();
