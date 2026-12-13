import { Router } from "express";
import { getOpsPool } from "./db.js";
import { requireAllowedOrigin } from "./origin.js";
import { listNotifications, markNotificationsRead } from "./notification-service.js";
import { requireOpsSession } from "./session.js";

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export function createNotificationRouter() {
  const router = Router();
  router.use(requireAllowedOrigin);
  router.use(requireOpsSession);

  router.get("/", async (req, res, next) => {
    try {
      const data = await listNotifications(getOpsPool(), req.opsUser);
      return res.json({ ok: true, ...data });
    } catch (err) {
      return next(err);
    }
  });

  router.patch("/read", async (req, res, next) => {
    try {
      const all = req.body?.all === true;
      const ids = Array.isArray(req.body?.ids)
        ? req.body.ids.map(String).filter((id) => UUID.test(id))
        : [];
      if (!all && !ids.length) {
        return res.status(400).json({ error: "Indicá las notificaciones o pedí marcar todas." });
      }
      const data = await markNotificationsRead(getOpsPool(), req.opsUser, all ? null : ids);
      return res.json({ ok: true, ...data });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
