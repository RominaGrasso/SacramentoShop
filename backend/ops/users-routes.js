import { Router } from "express";
import { getOpsPool } from "./db.js";
import { resolveClientIp, requestUserAgent } from "./client-ip.js";
import { requireAllowedOrigin } from "./origin.js";
import { hashPassword, normalizeEmail, passwordMeetsPolicy } from "./passwords.js";
import { logSecurityEvent } from "./security-events.js";
import { publicUser, requireOpsSession, requireRole, revokeAllSessionsForUser } from "./session.js";
import { hashToken, randomToken } from "./token-crypto.js";
import { mayReturnResetUrl, resetPasswordUrl, sendInviteEmail } from "./invite-email.js";
import { joinPersonName, splitPersonName } from "./person-name.js";

const USER_WITH_GUIDE = `SELECT u.*, g.id AS guide_id, g.display_name AS guide_name
         FROM ops.users u
         LEFT JOIN ops.guides g ON g.user_id = u.id`;

function readPersonNames(body) {
  const first = body?.firstName != null ? String(body.firstName).trim() : "";
  const last = body?.lastName != null ? String(body.lastName).trim() : "";
  if (first || last || body?.firstName != null || body?.lastName != null) {
    return { firstName: first, lastName: last, provided: body?.firstName != null || body?.lastName != null };
  }
  if (body?.displayName != null) {
    const split = splitPersonName(body.displayName);
    return { firstName: split.firstName, lastName: split.lastName, provided: true };
  }
  return { firstName: "", lastName: "", provided: false };
}

export async function countActiveAdmins(pool, exceptUserId = null) {
  const result = await pool.query(
    `SELECT count(*)::int AS n
     FROM ops.users
     WHERE role = 'admin' AND is_active = true AND ($1::uuid IS NULL OR id <> $1)`,
    [exceptUserId]
  );
  return result.rows[0].n;
}

const ROLES = new Set(["admin", "operations", "finance", "guide"]);

function canManageUsers(actor) {
  return actor?.role === "admin" || actor?.role === "operations";
}

function assertAssignableRole(actor, role) {
  if (!ROLES.has(role)) return "Rol inválido.";
  if (actor.role === "operations" && role === "admin") return "No autorizado.";
  return null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function readGuideId(body) {
  const raw = body?.guideId ?? body?.guide_id;
  if (raw == null || raw === "") return null;
  const guideId = String(raw).trim();
  if (!UUID_RE.test(guideId)) return { error: "Perfil de guía no encontrado." };
  return { guideId };
}

function assertGuideInvite({ role, guideId }) {
  if (role === "guide" && !guideId) return "Seleccioná el perfil de guía existente.";
  if (guideId && role !== "guide") return "El perfil de guía solo se vincula a cuentas con rol guía.";
  return null;
}

export function createUsersRouter() {
  const router = Router();
  router.use(requireAllowedOrigin);
  router.use(requireOpsSession);
  router.use((req, res, next) => {
    if (!canManageUsers(req.opsUser)) {
      return res.status(403).json({ error: "No autorizado." });
    }
    return next();
  });

  router.get("/", async (req, res, next) => {
    try {
      const pool = getOpsPool();
      const result = await pool.query(`${USER_WITH_GUIDE} ORDER BY u.email`);
      return res.json({
        ok: true,
        items: result.rows.map((row) => ({
          ...publicUser(row),
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          lastLoginAt: row.last_login_at,
          guideName: row.guide_name || null
        }))
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/guides", requireRole("admin", "operations"), async (_req, res, next) => {
    try {
      const pool = getOpsPool();
      const result = await pool.query(
        `SELECT id, display_name, user_id, is_active FROM ops.guides ORDER BY display_name`
      );
      return res.json({
        ok: true,
        items: result.rows.map((row) => ({
          id: row.id,
          guideId: row.id,
          display_name: row.display_name,
          displayName: row.display_name,
          user_id: row.user_id,
          userId: row.user_id,
          is_active: row.is_active,
          isActive: row.is_active
        }))
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/", async (req, res, next) => {
    const pool = getOpsPool();
    let client;
    try {
      const email = normalizeEmail(req.body?.email);
      const role = String(req.body?.role || "").trim();
      const parsedGuide = readGuideId(req.body);
      if (parsedGuide?.error) return res.status(400).json({ error: parsedGuide.error });
      const guideId = parsedGuide?.guideId || null;
      const names = readPersonNames(req.body);
      const roleErr = assertAssignableRole(req.opsUser, role);
      const guideErr = assertGuideInvite({ role, guideId });
      if (!email || !email.includes("@") || roleErr || guideErr) {
        return res.status(400).json({ error: roleErr || guideErr || "Datos inválidos." });
      }
      let firstName = names.firstName;
      let lastName = names.lastName;
      client = await pool.connect();
      await client.query("BEGIN");
      if (guideId) {
        const guide = await client.query(
          `SELECT id, display_name, user_id, is_active FROM ops.guides WHERE id = $1 FOR UPDATE`,
          [guideId]
        );
        if (!guide.rows[0] || !guide.rows[0].is_active) {
          await client.query("ROLLBACK");
          return res.status(400).json({ error: "Perfil de guía no encontrado." });
        }
        if (guide.rows[0].user_id) {
          await client.query("ROLLBACK");
          return res.status(409).json({ error: "Ese perfil de guía ya tiene una cuenta vinculada." });
        }
        const fromGuide = splitPersonName(guide.rows[0].display_name);
        firstName = fromGuide.firstName;
        lastName = fromGuide.lastName;
      } else if (!firstName) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "El nombre es obligatorio." });
      }
      const displayName = joinPersonName(firstName, lastName) || null;
      const exists = await client.query(`SELECT id FROM ops.users WHERE email = $1`, [email]);
      if (exists.rows[0]) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "No se pudo crear el usuario." });
      }
      const placeholder = await hashPassword(randomToken(32));
      const created = await client.query(
        `INSERT INTO ops.users (email, password_hash, role, display_name, first_name, last_name, must_change_password)
         VALUES ($1, $2, $3, $4, $5, $6, true)
         RETURNING id`,
        [email, placeholder, role, displayName, firstName || null, lastName || null]
      );
      const user = created.rows[0];
      if (guideId) {
        const linked = await client.query(
          `UPDATE ops.guides SET user_id = $2, updated_at = now()
           WHERE id = $1 AND user_id IS NULL
           RETURNING id`,
          [guideId, user.id]
        );
        if (!linked.rows[0]) {
          await client.query("ROLLBACK");
          return res.status(409).json({ error: "No se pudo vincular el perfil de guía." });
        }
      }
      const resetToken = randomToken(32);
      await client.query(
        `INSERT INTO ops.password_reset_tokens (user_id, token_hash, expires_at)
         VALUES ($1, $2, now() + interval '48 hours')`,
        [user.id, hashToken(resetToken)]
      );
      await client.query("COMMIT");
      const resetUrl = resetPasswordUrl(resetToken);
      const mail = await sendInviteEmail({ to: email, resetUrl, role, firstName });
      await logSecurityEvent({
        eventType: "user_created",
        userId: user.id,
        actorUserId: req.opsUser.id,
        ip: resolveClientIp(req).ip,
        userAgent: requestUserAgent(req),
        metadata: { role, inviteSent: Boolean(mail.sent), guideId: guideId || null }
      });
      const body = {
        ok: true,
        user: publicUser((await pool.query(`${USER_WITH_GUIDE} WHERE u.id = $1`, [user.id])).rows[0]),
        inviteSent: Boolean(mail.sent),
        inviteMocked: mail.reason === "mocked"
      };
      if (mayReturnResetUrl()) body.resetUrl = resetUrl;
      return res.status(201).json(body);
    } catch (err) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      return next(err);
    } finally {
      client?.release();
    }
  });

  router.patch("/:id", async (req, res, next) => {
    try {
      const pool = getOpsPool();
      const id = String(req.params.id);
      const existing = await pool.query(`${USER_WITH_GUIDE} WHERE u.id = $1`, [id]);
      const user = existing.rows[0];
      if (!user) return res.status(404).json({ error: "No encontrado." });
      if (req.opsUser.role === "operations" && user.role === "admin") {
        return res.status(403).json({ error: "No autorizado." });
      }

      let nextRole = user.role;
      if (req.body?.role != null) {
        nextRole = String(req.body.role).trim();
        const roleErr = assertAssignableRole(req.opsUser, nextRole);
        if (roleErr) return res.status(400).json({ error: roleErr });
      }

      let nextActive = user.is_active;
      if (req.body?.isActive != null) nextActive = Boolean(req.body.isActive);

      const leavingAdmin = user.role === "admin" && user.is_active && (nextRole !== "admin" || !nextActive);
      if (leavingAdmin) {
        const others = await countActiveAdmins(pool, user.id);
        if (others < 1) {
          return res.status(409).json({ error: "No se puede dejar el sistema sin un administrador activo." });
        }
      }

      const names = readPersonNames(req.body);
      let firstName = user.first_name || "";
      let lastName = user.last_name || "";
      if (names.provided) {
        firstName = names.firstName;
        lastName = names.lastName;
        if (!firstName) {
          return res.status(400).json({ error: "El nombre es obligatorio." });
        }
      }
      const displayName = joinPersonName(firstName, lastName) || user.display_name;

      let passwordHash = user.password_hash;
      let passwordChanged = false;
      if (req.body?.password) {
        if (!passwordMeetsPolicy(req.body.password)) {
          return res.status(400).json({ error: "La contraseña no cumple la política." });
        }
        passwordHash = await hashPassword(String(req.body.password));
        passwordChanged = true;
      }

      const roleChanged = nextRole !== user.role;
      const deactivated = user.is_active && !nextActive;
      const mustRevoke = passwordChanged || roleChanged || deactivated || req.body?.revokeSessions === true;

      await pool.query(
        `UPDATE ops.users
         SET role = $2, is_active = $3, display_name = $4, first_name = $7, last_name = $8, password_hash = $5,
             disabled_at = CASE WHEN $3 THEN NULL ELSE now() END,
             password_changed_at = CASE WHEN $6 THEN now() ELSE password_changed_at END,
             updated_at = now()
         WHERE id = $1`,
        [id, nextRole, nextActive, displayName, passwordHash, passwordChanged, firstName || null, lastName || null]
      );

      if (req.body?.guideId === null || req.body?.guideId === "") {
        await pool.query(`UPDATE ops.guides SET user_id = NULL, updated_at = now() WHERE user_id = $1`, [id]);
      } else if (req.body?.guideId) {
        await pool.query(`UPDATE ops.guides SET user_id = NULL, updated_at = now() WHERE user_id = $1`, [id]);
        await pool.query(`UPDATE ops.guides SET user_id = $2, updated_at = now() WHERE id = $1`, [
          String(req.body.guideId),
          id
        ]);
        if (!names.provided) {
          const linked = await pool.query(`SELECT display_name FROM ops.guides WHERE id = $1`, [
            String(req.body.guideId)
          ]);
          if (linked.rows[0]?.display_name) {
            const fromGuide = splitPersonName(linked.rows[0].display_name);
            firstName = fromGuide.firstName;
            lastName = fromGuide.lastName;
            await pool.query(
              `UPDATE ops.users SET first_name = $2, last_name = $3, display_name = $4, updated_at = now() WHERE id = $1`,
              [id, firstName || null, lastName || null, joinPersonName(firstName, lastName) || null]
            );
          }
        }
      }

      if (names.provided && req.body?.guideId !== null && req.body?.guideId !== "") {
        await pool.query(`UPDATE ops.guides SET display_name = $2, updated_at = now() WHERE user_id = $1`, [
          id,
          joinPersonName(firstName, lastName)
        ]);
      }

      if (mustRevoke) {
        await revokeAllSessionsForUser(id);
      }

      await logSecurityEvent({
        eventType: "user_updated",
        userId: id,
        actorUserId: req.opsUser.id,
        ip: resolveClientIp(req).ip,
        userAgent: requestUserAgent(req),
        metadata: { roleChanged, deactivated, passwordChanged, revoked: mustRevoke }
      });

      const fresh = await pool.query(`${USER_WITH_GUIDE} WHERE u.id = $1`, [id]);
      return res.json({ ok: true, user: publicUser(fresh.rows[0]), sessionsRevoked: mustRevoke });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/:id/revoke-sessions", async (req, res, next) => {
    try {
      const id = String(req.params.id);
      const pool = getOpsPool();
      const existing = await pool.query(`SELECT id, role FROM ops.users WHERE id = $1`, [id]);
      if (!existing.rows[0]) return res.status(404).json({ error: "No encontrado." });
      if (req.opsUser.role === "operations" && existing.rows[0].role === "admin") {
        return res.status(403).json({ error: "No autorizado." });
      }
      await revokeAllSessionsForUser(id);
      await logSecurityEvent({
        eventType: "sessions_revoked",
        userId: id,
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
