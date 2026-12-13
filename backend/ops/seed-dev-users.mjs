import { loadBackendEnv } from "../load-env.js";
import { applyOpsMigrations } from "./migrate.js";
import { createOpsPool } from "./db.js";
import { assertDevSeedAllowed } from "./dev-seed-guard.js";
import { hashPassword, normalizeEmail, passwordMeetsPolicy } from "./passwords.js";

loadBackendEnv();
assertDevSeedAllowed();

const adminEmail = normalizeEmail(process.env.OPS_BOOTSTRAP_EMAIL);
const adminPassword = String(process.env.OPS_BOOTSTRAP_PASSWORD || "");
const guideEmail = normalizeEmail(process.env.OPS_GUIDE_EMAIL);
const guidePassword = String(process.env.OPS_GUIDE_PASSWORD || "");

if (!adminEmail || !passwordMeetsPolicy(adminPassword) || !guideEmail || !passwordMeetsPolicy(guidePassword)) {
  console.error("[ops-seed] set OPS_BOOTSTRAP_EMAIL, OPS_BOOTSTRAP_PASSWORD, OPS_GUIDE_EMAIL, OPS_GUIDE_PASSWORD (min 12)");
  process.exit(1);
}

await applyOpsMigrations();
const pool = createOpsPool(process.env.DATABASE_URL);
if (!pool) {
  console.error("[ops-seed] DATABASE_URL missing");
  process.exit(1);
}

const adminHash = await hashPassword(adminPassword);
const guideHash = await hashPassword(guidePassword);

const admin = await pool.query(
  `INSERT INTO ops.users (email, password_hash, role, display_name, first_name, last_name, must_change_password, is_active)
   VALUES ($1, $2, 'admin', 'Romina Prueba', 'Romina', 'Prueba', false, true)
   ON CONFLICT (email) DO UPDATE SET
     password_hash = EXCLUDED.password_hash,
     role = 'admin',
     display_name = EXCLUDED.display_name,
     first_name = EXCLUDED.first_name,
     last_name = EXCLUDED.last_name,
     is_active = true,
     disabled_at = NULL,
     must_change_password = false,
     updated_at = now()
   RETURNING id, email, role`,
  [adminEmail, adminHash]
);

const guideUser = await pool.query(
  `INSERT INTO ops.users (email, password_hash, role, display_name, first_name, last_name, must_change_password, is_active)
   VALUES ($1, $2, 'guide', 'Adrián Guía', 'Adrián', 'Guía', false, true)
   ON CONFLICT (email) DO UPDATE SET
     password_hash = EXCLUDED.password_hash,
     role = 'guide',
     display_name = EXCLUDED.display_name,
     first_name = EXCLUDED.first_name,
     last_name = EXCLUDED.last_name,
     is_active = true,
     disabled_at = NULL,
     must_change_password = false,
     updated_at = now()
   RETURNING id, email, role`,
  [guideEmail, guideHash]
);

const guideRow = await pool.query(
  `INSERT INTO ops.guides (display_name, user_id, is_active)
   VALUES ('Adrián Guía', $1, true)
   ON CONFLICT (user_id) DO UPDATE SET display_name = EXCLUDED.display_name, is_active = true, updated_at = now()
   RETURNING id`,
  [guideUser.rows[0].id]
);

console.log("[ops-seed] ready", {
  admin: admin.rows[0].email,
  guide: guideUser.rows[0].email,
  guideId: guideRow.rows[0]?.id || null
});
await pool.end();
