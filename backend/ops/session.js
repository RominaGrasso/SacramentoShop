import { getOpsPool } from "./db.js";
import {
  CSRF_COOKIE,
  IDLE_MS,
  MAX_SESSION_MS,
  ROTATE_AFTER_MS,
  SID_COOKIE,
  expireCsrfCookie,
  expireSidCookie,
  serializeCsrfCookie,
  serializeSidCookie
} from "./cookie-config.js";
import { hashToken, hashesEqual, randomToken } from "./token-crypto.js";
import { namesFromUserRow } from "./person-name.js";

const PAYMENTS_ROLES = new Set(["admin", "operations", "finance"]);
const STAFF_ROLES = new Set(["admin", "operations", "finance"]);

export function publicUser(row) {
  if (!row) return null;
  const active = row.is_active ?? row.user_is_active;
  const names = namesFromUserRow(row);
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    roleLabel: names.roleLabel,
    isActive: Boolean(active),
    firstName: names.firstName,
    lastName: names.lastName,
    givenName: names.givenName,
    fullName: names.fullName,
    displayName: names.fullName || row.display_name || null,
    nameFromGuide: names.nameFromGuide,
    mustChangePassword: Boolean(row.must_change_password),
    guideId: row.guide_id || null
  };
}

function appendCookies(res, cookies) {
  const prev = res.getHeader("Set-Cookie");
  const list = prev ? (Array.isArray(prev) ? prev : [prev]) : [];
  res.setHeader("Set-Cookie", list.concat(cookies));
}

export function clearSessionCookies(res) {
  appendCookies(res, [expireSidCookie(), expireCsrfCookie()]);
}

export function setSessionCookies(res, { sid, csrf }) {
  appendCookies(res, [serializeSidCookie(sid), serializeCsrfCookie(csrf)]);
}

export async function createSession(userId, req) {
  const pool = getOpsPool();
  const sid = randomToken(32);
  const csrf = randomToken(32);
  const now = Date.now();
  // Serialize session issuance against deactivation of the linked guide account.
  const result = await pool.query(
    `INSERT INTO ops.sessions (user_id, token_hash, csrf_hash, expires_at, max_expires_at, last_seen_at, user_agent)
     SELECT u.id, $2, $3, $4, $5, now(), $6 FROM ops.users u
     WHERE u.id = $1 AND u.is_active AND (
       u.role <> 'guide' OR NOT EXISTS (
         SELECT 1 FROM ops.guides g WHERE g.user_id = u.id AND NOT g.is_active
       )
     )
     FOR SHARE OF u`,
    [
      userId,
      hashToken(sid),
      hashToken(csrf),
      new Date(now + IDLE_MS),
      new Date(now + MAX_SESSION_MS),
      String(req.headers?.["user-agent"] || "").slice(0, 400)
    ]
  );
  return result.rowCount ? { sid, csrf } : null;
}

export async function revokeAllSessionsForUser(userId, db = getOpsPool()) {
  if (!db || !userId) return;
  await db.query(
    `UPDATE ops.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId]
  );
}

export async function revokeSessionByHash(tokenHash) {
  const pool = getOpsPool();
  if (!pool || !tokenHash) return;
  await pool.query(
    `UPDATE ops.sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL`,
    [tokenHash]
  );
}

export function isInactiveGuideAccount(row) {
  return row?.role === "guide" && row.guide_is_active === false;
}

function sessionIsLive(row, now = Date.now()) {
  if (!row || row.revoked_at) return false;
  if (!row.user_is_active || isInactiveGuideAccount(row)) return false;
  if (new Date(row.max_expires_at).getTime() <= now) return false;
  if (new Date(row.last_seen_at).getTime() + IDLE_MS <= now) return false;
  if (new Date(row.expires_at).getTime() <= now) return false;
  return true;
}

export async function loadSession(req) {
  const pool = getOpsPool();
  if (!pool) return null;
  const sid = req.cookies?.[SID_COOKIE] || "";
  if (!sid) return null;
  const tokenHash = hashToken(sid);
  const result = await pool.query(
    `SELECT s.id AS session_id, s.user_id, s.token_hash, s.csrf_hash, s.expires_at, s.max_expires_at,
            s.last_seen_at, s.revoked_at, s.created_at,
            u.email, u.role, u.is_active AS user_is_active, u.display_name, u.first_name, u.last_name,
            u.must_change_password, u.id, g.id AS guide_id, g.display_name AS guide_name, g.is_active AS guide_is_active
     FROM ops.sessions s
     JOIN ops.users u ON u.id = s.user_id
     LEFT JOIN ops.guides g ON g.user_id = u.id
     WHERE s.token_hash = $1
     LIMIT 1`,
    [tokenHash]
  );
  const row = result.rows[0];
  if (!sessionIsLive(row)) {
    if (row && !row.revoked_at) {
      await pool.query(`UPDATE ops.sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [
        row.session_id
      ]);
    }
    return null;
  }
  return { row, sid, tokenHash };
}

export async function touchAndMaybeRotate(req, res, loaded) {
  const pool = getOpsPool();
  const lastSeen = new Date(loaded.row.last_seen_at).getTime();
  const now = Date.now();
  const idleDeadline = new Date(now + IDLE_MS);
  const maxCap = new Date(loaded.row.max_expires_at);
  const nextIdle = idleDeadline < maxCap ? idleDeadline : maxCap;

  if (now - lastSeen >= ROTATE_AFTER_MS) {
    const sid = randomToken(32);
    const csrf = randomToken(32);
    await pool.query(
      `UPDATE ops.sessions
       SET token_hash = $2, csrf_hash = $3, last_seen_at = now(), expires_at = $4
       WHERE id = $1 AND revoked_at IS NULL`,
      [loaded.row.session_id, hashToken(sid), hashToken(csrf), nextIdle]
    );
    setSessionCookies(res, { sid, csrf });
    loaded.sid = sid;
    loaded.row.csrf_hash = hashToken(csrf);
    loaded.row.last_seen_at = new Date().toISOString();
    return { rotated: true, csrf };
  }

  await pool.query(`UPDATE ops.sessions SET last_seen_at = now(), expires_at = $2 WHERE id = $1 AND revoked_at IS NULL`, [
    loaded.row.session_id,
    nextIdle
  ]);
  return { rotated: false, csrf: req.cookies?.[CSRF_COOKIE] || "" };
}

export function csrfHeaderToken(req) {
  return String(req.headers?.["x-csrf-token"] || "").trim();
}

export function csrfIsValid(req, loaded) {
  const header = csrfHeaderToken(req);
  const cookie = String(req.cookies?.[CSRF_COOKIE] || "");
  if (!header || !cookie || !loaded?.row?.csrf_hash) return false;
  if (!hashesEqual(hashToken(header), loaded.row.csrf_hash)) return false;
  if (!hashesEqual(hashToken(cookie), loaded.row.csrf_hash)) return false;
  return true;
}

export async function requireOpsSession(req, res, next) {
  try {
    const loaded = await loadSession(req);
    if (!loaded) {
      clearSessionCookies(res);
      return res.status(401).json({ error: "Sesión inválida o expirada." });
    }
    const method = String(req.method || "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      if (!csrfIsValid(req, loaded)) {
        return res.status(403).json({ error: "CSRF inválido." });
      }
    }
    const { csrf } = await touchAndMaybeRotate(req, res, loaded);
    if (csrf) res.setHeader("X-CSRF-Token", csrf);
    req.opsUser = publicUser(loaded.row);
    req.opsSession = loaded;
    return next();
  } catch (err) {
    return next(err);
  }
}

export function requireRole(...roles) {
  const allowed = new Set(roles);
  return (req, res, next) => {
    if (!req.opsUser || !allowed.has(req.opsUser.role)) {
      return res.status(403).json({ error: "No autorizado." });
    }
    return next();
  };
}

export function canAccessPaymentsAdmin(user) {
  return Boolean(user && user.isActive && PAYMENTS_ROLES.has(user.role));
}

export function isStaffRole(role) {
  return STAFF_ROLES.has(role);
}
