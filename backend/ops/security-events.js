import { getOpsPool } from "./db.js";

const FORBIDDEN_META_KEYS = /password|passwd|secret|token|cookie|authorization|session|csrf|hash/i;

export function sanitizeMetadata(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const out = {};
  for (const [key, value] of Object.entries(input)) {
    if (FORBIDDEN_META_KEYS.test(key)) continue;
    if (value == null) continue;
    if (typeof value === "string") {
      out[key] = value.slice(0, 200);
      continue;
    }
    if (typeof value === "number" || typeof value === "boolean") {
      out[key] = value;
      continue;
    }
  }
  return out;
}

export async function logSecurityEvent({
  eventType,
  userId = null,
  actorUserId = null,
  ip = null,
  userAgent = null,
  metadata = {}
}) {
  const pool = getOpsPool();
  if (!pool || !eventType) return;
  try {
    await pool.query(
      `INSERT INTO ops.security_events (event_type, user_id, actor_user_id, ip, user_agent, metadata)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [
        String(eventType).slice(0, 80),
        userId,
        actorUserId,
        ip ? String(ip).slice(0, 80) : null,
        userAgent ? String(userAgent).slice(0, 400) : null,
        JSON.stringify(sanitizeMetadata(metadata))
      ]
    );
  } catch {
    // Audit must not break auth flows.
  }
}
