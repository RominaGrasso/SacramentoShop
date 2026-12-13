import { loadBackendEnv } from "../load-env.js";
import { createOpsPool } from "./db.js";
import { redactConnectionString } from "./redact.js";
import { assertCatalogTarget, seedProdCatalog } from "./prod-catalog.js";

loadBackendEnv();

const apply = process.argv.includes("--apply");
const url = String(process.env.DATABASE_URL_MIGRATE || process.env.DATABASE_URL || "").trim();

try {
  const target = assertCatalogTarget(url);
  const pool = createOpsPool(url);
  if (!pool) throw new Error("No se pudo abrir la conexión.");
  const client = await pool.connect();
  try {
    await client.query(apply ? "BEGIN" : "BEGIN READ ONLY");
    const result = await seedProdCatalog(client, { apply });
    if (apply) await client.query("COMMIT");
    else await client.query("ROLLBACK");
    console.log("[ops-seed-catalog]", {
      dryRun: result.dryRun,
      target: target.kind,
      host: target.host,
      catalogCount: result.catalogCount,
      insert: result.insert.map((row) => row.slug),
      skipped: result.skipped.map((row) => row.slug),
      applied: result.applied,
      lodgingExcluded: result.lodgingExcluded,
      url: redactConnectionString(url)
    });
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
} catch (err) {
  console.error("[ops-seed-catalog] failed", err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}
