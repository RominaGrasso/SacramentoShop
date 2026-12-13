import { loadBackendEnv } from "../load-env.js";
import { applyOpsMigrations } from "./migrate.js";
import { createOpsPool } from "./db.js";
import { assertRealBootstrapEmail, isProductionEnv } from "./dev-seed-guard.js";
import { hashPassword, normalizeEmail, passwordMeetsPolicy } from "./passwords.js";
import { redactConnectionString } from "./redact.js";

loadBackendEnv();

const production = isProductionEnv();
if (production && process.env.OPS_BOOTSTRAP_PROD !== "1") {
  console.error("[ops-bootstrap] production requiere OPS_BOOTSTRAP_PROD=1");
  process.exit(1);
}
if (production && /^(1|true|yes)$/i.test(String(process.env.OPS_INVITE_MOCK || ""))) {
  console.error("[ops-bootstrap] OPS_INVITE_MOCK no puede estar activo en production");
  process.exit(1);
}

let email;
try {
  email = production ? assertRealBootstrapEmail(normalizeEmail(process.env.OPS_BOOTSTRAP_EMAIL)) : normalizeEmail(process.env.OPS_BOOTSTRAP_EMAIL);
} catch (err) {
  console.error("[ops-bootstrap]", err instanceof Error ? err.message : String(err));
  process.exit(1);
}
const password = String(process.env.OPS_BOOTSTRAP_PASSWORD || "");

if (!email || !passwordMeetsPolicy(password)) {
  console.error("[ops-bootstrap] set OPS_BOOTSTRAP_EMAIL and OPS_BOOTSTRAP_PASSWORD (min 12 chars)");
  process.exitCode = 1;
  process.exit();
}

if (!production) {
  await applyOpsMigrations();
}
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
