import { loadBackendEnv } from "../load-env.js";
import { createOpsPool } from "./db.js";
import { assertDevSeedAllowed } from "./dev-seed-guard.js";
import { initializePartnerProviders } from "./provider-partners.js";

loadBackendEnv();
assertDevSeedAllowed();

const pool = createOpsPool();
if (!pool) throw new Error("DATABASE_URL no está configurada.");
const client = await pool.connect();
try {
  await client.query("BEGIN");
  await client.query("SET LOCAL statement_timeout = '15s'");
  const count = await initializePartnerProviders(client);
  await client.query("COMMIT");
  console.log(`Proveedores comerciales agregados: ${count}`);
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  client.release();
  await pool.end();
}
