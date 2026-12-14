import { Router } from "express";
import { getOpsPool } from "./db.js";
import { cookieConfigForDocs } from "./cookie-config.js";
import { resolveClientIp, requestUserAgent } from "./client-ip.js";
import { requireAllowedOrigin } from "./origin.js";
import {
  GENERIC_CREDENTIALS_ERROR,
  GENERIC_RATE_LIMIT_ERROR,
  checkAuthRateLimit,
  checkForgotRateLimit,
  forgotAttemptReason,
  recordAuthAttempt
} from "./auth-rate-limit.js";
import { hashPassword, normalizeEmail, passwordMeetsPolicy, verifyPassword } from "./passwords.js";
import { logSecurityEvent } from "./security-events.js";
import {
  clearSessionCookies,
  createSession,
  csrfIsValid,
  isInactiveGuideAccount,
  loadSession,
  publicUser,
  requireOpsSession,
  revokeAllSessionsForUser,
  revokeSessionByHash,
  setSessionCookies,
  touchAndMaybeRotate
} from "./session.js";
import { hashToken, randomToken } from "./token-crypto.js";
import { mayReturnResetUrl, resetPasswordUrl, sendPasswordResetEmail } from "./invite-email.js";

const INVALID = () => ({ error: GENERIC_CREDENTIALS_ERROR });

async function findUserByEmail(email) {
  const pool = getOpsPool();
  const result = await pool.query(
    `SELECT u.*, g.id AS guide_id, g.display_name AS guide_name, g.is_active AS guide_is_active
     FROM ops.users u
     LEFT JOIN ops.guides g ON g.user_id = u.id
     WHERE u.email = $1
     LIMIT 1`,
    [email]
  );
  return result.rows[0] || null;
}

export function createAuthRouter() {
  const router = Router();
  router.use(requireAllowedOrigin);

  router.get("/cookie-config", (_req, res) => {
    res.json({ ok: true, cookie: cookieConfigForDocs() });
  });

  router.post("/login", async (req, res, next) => {
    try {
      const pool = getOpsPool();
      if (!pool) return res.status(503).json({ error: "Operaciones no configuradas." });
      const { ip, source } = resolveClientIp(req);
      const ua = requestUserAgent(req);
      const email = normalizeEmail(req.body?.email || req.body?.username);
      const password = String(req.body?.password || "");

      const limited = await checkAuthRateLimit({ ip, emailNorm: email || null });
      if (limited.blocked) {
        await recordAuthAttempt({ ip, emailNorm: email || null, outcome: "rate_limited", reason: limited.scope });
        await logSecurityEvent({
          eventType: "login_rate_limited",
          ip,
          userAgent: ua,
          metadata: { scope: limited.scope, ipSource: source }
        });
        res.setHeader("Retry-After", String(limited.retryAfterSec));
        return res.status(429).json({ error: GENERIC_RATE_LIMIT_ERROR });
      }

      const user = email ? await findUserByEmail(email) : null;
      const passwordOk = user ? await verifyPassword(user.password_hash, password) : false;
      const inactive = Boolean(user && (!user.is_active || isInactiveGuideAccount(user)));
      const session = user && passwordOk && !inactive ? await createSession(user.id, req) : null;
      if (!session) {
        const reason = !user ? "unknown" : inactive || passwordOk ? "inactive" : "bad_password";
        await recordAuthAttempt({
          ip,
          emailNorm: email || null,
          outcome: "failure",
          reason
        });
        await logSecurityEvent({
          eventType: "login_failed",
          userId: user?.id || null,
          ip,
          userAgent: ua,
          metadata: { ipSource: source, inactive: reason === "inactive" }
        });
        return res.status(401).json(INVALID());
      }

      const { sid, csrf } = session;
      setSessionCookies(res, { sid, csrf });
      await pool.query(`UPDATE ops.users SET last_login_at = now(), updated_at = now() WHERE id = $1`, [user.id]);
      await recordAuthAttempt({ ip, emailNorm: email, outcome: "success", reason: null });
      await logSecurityEvent({
        eventType: "login_success",
        userId: user.id,
        ip,
        userAgent: ua,
        metadata: { ipSource: source, role: user.role }
      });
      return res.json({
        ok: true,
        csrf,
        user: publicUser({ ...user, is_active: user.is_active })
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/me", async (req, res, next) => {
    try {
      const loaded = await loadSession(req);
      if (!loaded) {
        clearSessionCookies(res);
        return res.status(401).json({ error: "Sesión inválida o expirada." });
      }
      const { csrf } = await touchAndMaybeRotate(req, res, loaded);
      if (csrf) res.setHeader("X-CSRF-Token", csrf);
      return res.json({
        ok: true,
        csrf: csrf || req.cookies?.sacramento_ops_csrf || "",
        user: publicUser(loaded.row),
        cookie: cookieConfigForDocs()
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/logout", async (req, res, next) => {
    try {
      const loaded = await loadSession(req);
      if (loaded) {
        if (!csrfIsValid(req, loaded)) {
          return res.status(403).json({ error: "CSRF inválido." });
        }
        await revokeSessionByHash(loaded.tokenHash);
        await logSecurityEvent({
          eventType: "logout",
          userId: loaded.row.id,
          ip: resolveClientIp(req).ip,
          userAgent: requestUserAgent(req)
        });
      }
      clearSessionCookies(res);
      return res.json({ ok: true });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/forgot", async (req, res, next) => {
    try {
      const pool = getOpsPool();
      if (!pool) return res.status(503).json({ error: "Operaciones no configuradas." });
      const { ip } = resolveClientIp(req);
      const email = normalizeEmail(req.body?.email);
      const limited = await checkAuthRateLimit({ ip, emailNorm: email || null });
      if (limited.blocked) {
        res.setHeader("Retry-After", String(limited.retryAfterSec));
        return res.status(429).json({ error: GENERIC_RATE_LIMIT_ERROR });
      }
      const forgotLimited = await checkForgotRateLimit({ ip, emailNorm: email || null });
      if (forgotLimited.blocked) {
        res.setHeader("Retry-After", String(forgotLimited.retryAfterSec));
        return res.status(429).json({ error: GENERIC_RATE_LIMIT_ERROR });
      }
      await recordAuthAttempt({
        ip,
        emailNorm: email || null,
        outcome: "success",
        reason: forgotAttemptReason()
      });
      const user = email ? await findUserByEmail(email) : null;
      if (user && user.is_active && !isInactiveGuideAccount(user)) {
        const token = randomToken(32);
        await pool.query(
          `UPDATE ops.password_reset_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`,
          [user.id]
        );
        await pool.query(
          `INSERT INTO ops.password_reset_tokens (user_id, token_hash, expires_at)
           VALUES ($1, $2, now() + interval '2 hours')`,
          [user.id, hashToken(token)]
        );
        await logSecurityEvent({
          eventType: "password_reset_requested",
          userId: user.id,
          ip,
          userAgent: requestUserAgent(req)
        });
        const resetUrl = resetPasswordUrl(token);
        await sendPasswordResetEmail({
          to: user.email,
          resetUrl,
          role: user.role,
          firstName: user.first_name || String(user.display_name || "").split(/\s+/)[0] || ""
        });
        if (mayReturnResetUrl()) {
          return res.json({ ok: true, resetUrl, mocked: true });
        }
      }
      return res.json({ ok: true });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/reset", async (req, res, next) => {
    try {
      const pool = getOpsPool();
      if (!pool) return res.status(503).json({ error: "Operaciones no configuradas." });
      const token = String(req.body?.token || "");
      const password = String(req.body?.password || "");
      if (!token || !passwordMeetsPolicy(password)) {
        return res.status(400).json({ error: "No se pudo actualizar la contraseña." });
      }
      const result = await pool.query(
        `SELECT t.id, t.user_id, t.expires_at, t.used_at, u.is_active, u.role
         FROM ops.password_reset_tokens t
         JOIN ops.users u ON u.id = t.user_id
         WHERE t.token_hash = $1
         LIMIT 1`,
        [hashToken(token)]
      );
      const row = result.rows[0];
      if (!row || row.used_at || !row.is_active || new Date(row.expires_at).getTime() <= Date.now()) {
        return res.status(400).json({ error: "No se pudo actualizar la contraseña." });
      }
      const passwordHash = await hashPassword(password);
      await pool.query("BEGIN");
      try {
        await pool.query(
          `UPDATE ops.users
           SET password_hash = $2, must_change_password = false, password_changed_at = now(), updated_at = now()
           WHERE id = $1`,
          [row.user_id, passwordHash]
        );
        await pool.query(
          `UPDATE ops.password_reset_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`,
          [row.user_id]
        );
        await pool.query(`UPDATE ops.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [
          row.user_id
        ]);
        await pool.query("COMMIT");
      } catch (err) {
        await pool.query("ROLLBACK");
        throw err;
      }
      await logSecurityEvent({
        eventType: "password_reset_completed",
        userId: row.user_id,
        ip: resolveClientIp(req).ip,
        userAgent: requestUserAgent(req)
      });
      clearSessionCookies(res);
      return res.json({ ok: true, role: row.role || null });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/change-password", requireOpsSession, async (req, res, next) => {
    try {
      const current = String(req.body?.currentPassword || "");
      const nextPassword = String(req.body?.password || "");
      if (!passwordMeetsPolicy(nextPassword)) {
        return res.status(400).json({ error: "La contraseña no cumple la política." });
      }
      const pool = getOpsPool();
      const found = await pool.query(`SELECT password_hash FROM ops.users WHERE id = $1`, [req.opsUser.id]);
      const ok = await verifyPassword(found.rows[0]?.password_hash, current);
      if (!ok) return res.status(401).json(INVALID());
      const passwordHash = await hashPassword(nextPassword);
      await pool.query(
        `UPDATE ops.users
         SET password_hash = $2, must_change_password = false, password_changed_at = now(), updated_at = now()
         WHERE id = $1`,
        [req.opsUser.id, passwordHash]
      );
      await revokeAllSessionsForUser(req.opsUser.id);
      clearSessionCookies(res);
      await logSecurityEvent({
        eventType: "password_changed",
        userId: req.opsUser.id,
        actorUserId: req.opsUser.id,
        ip: resolveClientIp(req).ip,
        userAgent: requestUserAgent(req)
      });
      return res.json({ ok: true });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
