import { EXCLUDED_PUBLIC_PAGES, PUBLIC_ACTIVITY_CATALOG } from "./public-activity-catalog.js";
import { hostnameFromUrl, isProductionEnv } from "./dev-seed-guard.js";

const LODGING_SLUGS = new Set(EXCLUDED_PUBLIC_PAGES.map((row) => row.slug));

export function catalogActivityRows(catalog = PUBLIC_ACTIVITY_CATALOG) {
  if (catalog.length !== 38) {
    throw new Error(`PUBLIC_ACTIVITY_CATALOG debe tener 38 experiencias; hay ${catalog.length}.`);
  }
  return catalog.map((row) => {
    if (LODGING_SLUGS.has(row.slug)) {
      throw new Error(`El catálogo operativo no puede incluir alojamiento: ${row.slug}`);
    }
    return {
      slug: row.slug,
      name: row.name,
      operationKind: row.kind,
      durationMinutes: row.duration,
      pricingKind: row.pricingKind,
      capacity: row.kind === "private" ? 4 : 8,
      currency: "USD"
    };
  });
}

export function planCatalogSeed(existingRows, catalog = catalogActivityRows()) {
  const existing = new Map((existingRows || []).map((row) => [row.slug, row]));
  const insert = [];
  const skipped = [];
  for (const row of catalog) {
    if (existing.has(row.slug)) skipped.push({ slug: row.slug, reason: "exists" });
    else insert.push(row);
  }
  return {
    insert,
    skipped,
    catalogCount: catalog.length,
    lodgingExcluded: [...LODGING_SLUGS]
  };
}

export function assertCatalogTarget(connectionString, env = process.env) {
  const raw = String(connectionString || "").trim();
  if (!raw) throw new Error("DATABASE_URL_MIGRATE o DATABASE_URL es obligatoria.");
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("La URL de base de datos no es válida.");
  }
  const host = url.hostname;
  if (host.endsWith(".neon.tech")) {
    const productionHost = String(env.OPS_PRODUCTION_HOST || "").trim();
    const developmentHost = String(env.OPS_DEVELOPMENT_HOST || "").trim();
    if (env.OPS_PROD_CATALOG !== "1") {
      throw new Error("Neon requiere OPS_PROD_CATALOG=1 y OPS_PRODUCTION_HOST coincidente.");
    }
    if (!productionHost || host !== productionHost) {
      throw new Error("OPS_PRODUCTION_HOST no coincide con el hostname de la URL.");
    }
    if (developmentHost && host === developmentHost) {
      throw new Error("El host coincide con OPS_DEVELOPMENT_HOST. No se siembra production ahí.");
    }
    if (/floral-firefly|polished-river/i.test(host)) {
      throw new Error("El hostname corresponde a Neon development. Abortado.");
    }
    if (!isProductionEnv(env) && env.OPS_ALLOW_NONPROD_NEON !== "1") {
      throw new Error("Para Neon de production usá NODE_ENV=production.");
    }
    return { kind: "neon", host };
  }
  if (!["127.0.0.1", "localhost"].includes(host)) {
    throw new Error("Destino no permitido. Usá PostgreSQL local aislado o Neon production validado.");
  }
  if (isProductionEnv(env)) {
    throw new Error("NODE_ENV=production no puede apuntar a PostgreSQL local.");
  }
  return { kind: "local", host };
}

export async function seedProdCatalog(client, { apply = false } = {}) {
  const existing = await client.query(
    `SELECT slug, operation_kind, default_duration_minutes, pricing_kind, is_active
     FROM ops.activities`
  );
  const plan = planCatalogSeed(existing.rows);
  if (!apply) {
    return { dryRun: true, applied: 0, ...plan };
  }
  let applied = 0;
  for (const row of plan.insert) {
    const result = await client.query(
      `INSERT INTO ops.activities (
         slug, name, operation_kind, default_duration_minutes, default_capacity,
         is_active, is_public_catalog, pricing_kind, default_currency
       ) VALUES ($1,$2,$3,$4,$5,true,true,$6,$7)
       ON CONFLICT (slug) DO NOTHING`,
      [
        row.slug,
        row.name,
        row.operationKind,
        row.durationMinutes,
        row.capacity,
        row.pricingKind,
        row.currency
      ]
    );
    applied += result.rowCount;
  }
  return { dryRun: false, applied, ...plan };
}
