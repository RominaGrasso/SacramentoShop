import { Router } from "express";
import { getOpsPool } from "./db.js";
import { requireAllowedOrigin } from "./origin.js";
import { requireOpsSession } from "./session.js";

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
