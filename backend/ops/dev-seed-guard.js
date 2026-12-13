const FICTIONAL_EMAIL = /@(sacramentoshop\.test|example\.test)$/i;

export function isProductionEnv(env = process.env) {
  return String(env.NODE_ENV || "").toLowerCase() === "production";
}

export function hostnameFromUrl(raw) {
  try {
    return new URL(String(raw || "").trim()).hostname || "";
  } catch {
    return "";
  }
}

export function assertNotProductionHost(connectionString, env = process.env) {
  const host = hostnameFromUrl(connectionString);
  const productionHost = String(env.OPS_PRODUCTION_HOST || "").trim();
  if (productionHost && host && host === productionHost) {
    throw new Error("La URL apunta al host de Neon production. Abortado.");
  }
}

export function assertDevSeedAllowed(env = process.env) {
  if (isProductionEnv(env)) {
    throw new Error("Los scripts de datos ficticios no pueden ejecutarse con NODE_ENV=production.");
  }
  if (env.OPS_DEV_SEED !== "1") {
    throw new Error("Solo development: definí OPS_DEV_SEED=1.");
  }
  if (!/^(1|true|yes)$/i.test(String(env.OPS_INVITE_MOCK || ""))) {
    throw new Error("Solo development: definí OPS_INVITE_MOCK=1.");
  }
  const url = String(env.DATABASE_URL || env.DATABASE_URL_MIGRATE || "").trim();
  if (!url) throw new Error("DATABASE_URL es obligatoria.");
  assertNotProductionHost(url, env);
}

export function assertRealBootstrapEmail(email) {
  const value = String(email || "").trim().toLowerCase();
  if (!value || FICTIONAL_EMAIL.test(value)) {
    throw new Error("El administrador de production debe usar un correo real, no @sacramentoshop.test ni @example.test.");
  }
  return value;
}
