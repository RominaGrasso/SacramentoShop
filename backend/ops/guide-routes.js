import { Router } from "express";
import { getOpsPool } from "./db.js";
import { requireAllowedOrigin } from "./origin.js";
import { requireOpsSession } from "./session.js";
import {
  deleteGuideException,
  getGuideAvailability,
  saveGuideUsualAvailability,
  upsertGuideException
} from "./guide-availability.js";
import {
  getGuideActivityDetail,
  listGuideAssignments,
  listResponsibleActivities,
  recordGuideActivityResults,
  updateItemOpsStatus
} from "./reservation-service.js";

function guideForbidden(res) {
  return res.status(403).json({ error: "No autorizado." });
}

function requireGuide(req, res, next) {
  if (req.opsUser.role !== "guide") {
    return res.status(403).json({ error: "No autorizado." });
  }
  return next();
}

async function lockActiveGuide(client, userId) {
  // Hold the profile lock until the operation completes so it cannot race a confirmed deactivation.
  const result = await client.query(
    `SELECT g.id FROM ops.guides g
     JOIN ops.users u ON u.id = g.user_id AND u.role = 'guide' AND u.is_active
     WHERE g.user_id = $1 AND g.is_active
     FOR SHARE OF g`,
    [userId]
  );
  return result.rows[0];
}

function withGuideTransaction(handler) {
  return async (req, res, next) => {
    let client;
    try {
      client = await getOpsPool().connect();
      await client.query("BEGIN");
      const guide = await lockActiveGuide(client, req.opsUser.id);
      const response = await handler(client, req, guide);
      if (!response) {
        await client.query("ROLLBACK");
        return guideForbidden(res);
      }
      await client.query("COMMIT");
      return res.json({ ok: true, ...response });
    } catch (err) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      if (err.statusCode && err.statusCode < 500) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return next(err);
    } finally {
      client?.release();
    }
  };
}

export function createGuideRouter() {
  const router = Router();
  router.use(requireAllowedOrigin);
  router.use(requireOpsSession);

  router.get("/me", requireGuide, async (req, res, next) => {
    try {
      const pool = getOpsPool();
      const result = await pool.query(
        `SELECT g.id, g.display_name, g.is_active
         FROM ops.guides g
         WHERE g.user_id = $1
         LIMIT 1`,
        [req.opsUser.id]
      );
      if (result.rows[0]?.is_active === false) return guideForbidden(res);
      return res.json({
        ok: true,
        user: req.opsUser,
        guide: result.rows[0] || null
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/assignments", requireGuide, withGuideTransaction(async (client, req, guide) => {
    if (!guide) {
      return req.opsUser.guideId ? null : { guide: null, items: [], notices: [] };
    }
    return listGuideAssignments(client, req.opsUser);
  }));

  // The portal reuses the grouped schedule, never the administrative reservation DTO.
  router.get("/activities", requireGuide, withGuideTransaction(async (client, req, guide) => {
    if (!guide) return null;
    const schedule = await listResponsibleActivities(client, { kind: "guide", id: guide.id }, req.query);
    const assignments = await listGuideAssignments(client, req.opsUser);
    return {
      ...schedule,
      items: schedule.items.map((activity) => {
        const members = assignments.items.filter((item) =>
          String(item.departureId || item.itemId) === String(activity.departureId || activity.id)
        );
        const operationalNotes = [];
        for (const item of members) {
          const customer = [item.customerFirstName, item.customerLastName].filter(Boolean).join(" ");
          if (item.collection?.message) {
            operationalNotes.push(`${customer ? `${customer}: ` : ""}${item.collection.message}`);
          }
          if (item.notice?.message) operationalNotes.push(item.notice.message);
        }
        return { ...activity, operationalNotes: [...new Set(operationalNotes)] };
      })
    };
  }));

  router.get("/activities/:activityId", requireGuide, withGuideTransaction(async (client, _req, guide) => {
    if (!guide) return null;
    const activity = await getGuideActivityDetail(client, guide.id, _req.params.activityId);
    if (!activity) {
      const error = new Error("La actividad ya no está disponible en tu agenda.");
      error.statusCode = 404;
      throw error;
    }
    return { activity };
  }));

  router.patch("/activities/:activityId/results", requireGuide, withGuideTransaction(async (client, req, guide) => {
    if (!guide) return null;
    const activity = await recordGuideActivityResults(
      client,
      req.opsUser,
      guide.id,
      req.params.activityId,
      req.body || {}
    );
    return { activity };
  }));

  router.get("/availability", requireGuide, withGuideTransaction(async (client, _req, guide) => {
    if (!guide) return null;
    return getGuideAvailability(client, guide.id);
  }));

  router.put("/availability/usual", requireGuide, withGuideTransaction(async (client, req, guide) => {
    if (!guide) return null;
    return saveGuideUsualAvailability(client, {
      guideId: guide.id,
      week: req.body?.week || req.body,
      configured: req.body?.configured !== false,
      note: req.body?.note,
      actor: req.opsUser
    });
  }));

  router.post("/availability/exceptions", requireGuide, withGuideTransaction(async (client, req, guide) => {
    if (!guide) return null;
    return upsertGuideException(client, {
      guideId: guide.id,
      exception: req.body || {},
      actorUserId: req.opsUser.id,
      actor: req.opsUser
    });
  }));

  router.patch("/availability/exceptions/:exceptionId", requireGuide, withGuideTransaction(async (client, req, guide) => {
    if (!guide) return null;
    return upsertGuideException(client, {
      guideId: guide.id,
      exception: { ...(req.body || {}), id: req.params.exceptionId },
      actorUserId: req.opsUser.id,
      actor: req.opsUser
    });
  }));

  router.delete("/availability/exceptions/:exceptionId", requireGuide, withGuideTransaction(async (client, _req, guide) => {
    if (!guide) return null;
    return deleteGuideException(client, { guideId: guide.id, exceptionId: _req.params.exceptionId, actor: _req.opsUser });
  }));

  router.patch("/assignments/:itemId/ops-status", requireGuide, withGuideTransaction(async (client, req, guide) => {
    if (!guide) return null;
    const mine = await listGuideAssignments(client, req.opsUser);
    const match = mine.items.find((item) => String(item.itemId) === String(req.params.itemId));
    if (!match) return null;
    await updateItemOpsStatus(client, req.opsUser, match.reservationId, match.itemId, req.body?.opsStatus, {
      asGuideId: guide.id,
      observation: req.body?.observation,
      version: req.body?.version
    });
    return listGuideAssignments(client, req.opsUser);
  }));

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
      if (req.opsUser.role === "guide") {
        if (row.user_id !== req.opsUser.id || !row.is_active) return guideForbidden(res);
        return res.json({ ok: true, guide: { id: row.id, displayName: row.display_name, isActive: row.is_active } });
      }
      return res.json({ ok: true, guide: row });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
