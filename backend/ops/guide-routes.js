import { Router } from "express";
import { getOpsPool } from "./db.js";
import { requireAllowedOrigin } from "./origin.js";
import { requireOpsSession } from "./session.js";
import { listGuideAssignments, updateItemOpsStatus } from "./reservation-service.js";

function guideForbidden(res) {
  return res.status(403).json({ error: "No autorizado." });
}

export function createGuideRouter() {
  const router = Router();
  router.use(requireAllowedOrigin);
  router.use(requireOpsSession);

  router.get("/me", async (req, res, next) => {
    try {
      if (req.opsUser.role !== "guide") {
        return res.status(400).json({ error: "Esta ruta es del portal de guías." });
      }
      const pool = getOpsPool();
      const result = await pool.query(
        `SELECT g.id, g.display_name, g.is_active
         FROM ops.guides g
         WHERE g.user_id = $1
         LIMIT 1`,
        [req.opsUser.id]
      );
      return res.json({
        ok: true,
        user: req.opsUser,
        guide: result.rows[0] || null
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/assignments", async (req, res, next) => {
    try {
      if (req.opsUser.role !== "guide") {
        return res.status(400).json({ error: "Esta ruta es del portal de guías." });
      }
      const pool = getOpsPool();
      const client = await pool.connect();
      try {
        const data = await listGuideAssignments(client, req.opsUser);
        return res.json({ ok: true, ...data });
      } finally {
        client.release();
      }
    } catch (err) {
      return next(err);
    }
  });

  router.patch("/assignments/:itemId/ops-status", async (req, res, next) => {
    const pool = getOpsPool();
    const client = await pool.connect();
    try {
      if (req.opsUser.role !== "guide") {
        return res.status(400).json({ error: "Esta ruta es del portal de guías." });
      }
      await client.query("BEGIN");
      const mine = await listGuideAssignments(client, req.opsUser);
      const match = mine.items.find((item) => String(item.itemId) === String(req.params.itemId));
      if (!match) {
        await client.query("ROLLBACK");
        return guideForbidden(res);
      }
      await updateItemOpsStatus(client, req.opsUser, match.reservationId, match.itemId, req.body?.opsStatus, {
        asGuideId: mine.guide.id
      });
      const data = await listGuideAssignments(client, req.opsUser);
      await client.query("COMMIT");
      return res.json({ ok: true, ...data });
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        /* ignore */
      }
      if (err.statusCode && err.statusCode < 500) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return next(err);
    } finally {
      client.release();
    }
  });

  router.get("/:guideId", async (req, res, next) => {
    try {
      const pool = getOpsPool();
      const guideId = String(req.params.guideId);
      const result = await pool.query(
        `SELECT g.id, g.display_name, g.is_active, g.user_id FROM ops.guides g WHERE g.id = $1 LIMIT 1`,
        [guideId]
      );
      const row = result.rows[0];
      if (!row) return res.status(404).json({ error: "No encontrado." });
      if (req.opsUser.role === "guide" && row.user_id !== req.opsUser.id) {
        return guideForbidden(res);
      }
      if (req.opsUser.role === "guide") {
        return res.json({ ok: true, guide: { id: row.id, displayName: row.display_name, isActive: row.is_active } });
      }
      return res.json({ ok: true, guide: row });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
