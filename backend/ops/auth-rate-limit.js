import { getOpsPool } from "./db.js";

const WINDOW_MS = 15 * 60 * 1000;
const IP_FAILURE_LIMIT = 20;
const ACCOUNT_FAILURE_LIMIT = 8;
const RETENTION_HOURS = 24;

export function rateLimitConfig() {
  return {
    windowMs: WINDOW_MS,
    ipFailureLimit: IP_FAILURE_LIMIT,
    accountFailureLimit: ACCOUNT_FAILURE_LIMIT,
    permanentLock: false
  };
}

async function pruneOldAttempts(pool) {
  await pool.query(`DELETE FROM ops.auth_attempts WHERE created_at < now() - ($1 || ' hours')::interval`, [
    String(RETENTION_HOURS)
  ]);
}

export async function recordAuthAttempt({ ip, emailNorm, outcome, reason }) {
  const pool = getOpsPool();
  if (!pool) return;
  try {
    await pruneOldAttempts(pool);
    await pool.query(
      `INSERT INTO ops.auth_attempts (ip, email_norm, outcome, reason) VALUES ($1, $2, $3, $4)`,
      [String(ip || "0.0.0.0").slice(0, 80), emailNorm || null, outcome, reason || null]
    );
  } catch {
    /* ignore */
  }
}

export async function checkAuthRateLimit({ ip, emailNorm }) {
  const pool = getOpsPool();
  if (!pool) return { blocked: false, retryAfterSec: 0, scope: null };
  const windowStart = new Date(Date.now() - WINDOW_MS);
  try {
    const ipCount = await pool.query(
      `SELECT count(*)::int AS n FROM ops.auth_attempts
       WHERE ip = $1 AND outcome = 'failure' AND created_at >= $2`,
      [String(ip || "0.0.0.0"), windowStart]
    );
    if (ipCount.rows[0].n >= IP_FAILURE_LIMIT) {
      return { blocked: true, retryAfterSec: 15 * 60, scope: "ip" };
    }
    if (emailNorm) {
      const acc = await pool.query(
        `SELECT count(*)::int AS n FROM ops.auth_attempts
         WHERE email_norm = $1 AND outcome = 'failure' AND created_at >= $2`,
        [emailNorm, windowStart]
      );
      if (acc.rows[0].n >= ACCOUNT_FAILURE_LIMIT) {
        return { blocked: true, retryAfterSec: 15 * 60, scope: "account" };
      }
    }
    return { blocked: false, retryAfterSec: 0, scope: null };
  } catch {
    return { blocked: false, retryAfterSec: 0, scope: null };
  }
}

export const GENERIC_CREDENTIALS_ERROR = "Credenciales inválidas.";
export const GENERIC_RATE_LIMIT_ERROR = "Demasiados intentos. Probá de nuevo en unos minutos.";
