import { Router } from "express";
import { describeOpsEnv, getOpsPool, pingOpsDatabase } from "./db.js";
import { cookiesMiddleware } from "./parse-cookies.js";
import { createAuthRouter } from "./auth-routes.js";
import { createUsersRouter } from "./users-routes.js";
import { createGuideRouter } from "./guide-routes.js";
import { createPeopleRouter } from "./people-routes.js";
import { createNotificationRouter } from "./notification-routes.js";
import { createImportRouter } from "./import-routes.js";
import { createCatalogRouter, createReservationsRouter } from "./reservations-routes.js";

function publicHealthBody(dbStatus) {
  return {
    ok: true,
    module: "ops",
    timezone: "America/Montevideo",
    db: dbStatus,
    pii: false
  };
}

export function createOpsRouter() {
  const router = Router();
  router.use(cookiesMiddleware);

  router.get("/health", (_req, res) => {
    res.status(200).json(publicHealthBody(describeOpsEnv().database));
  });

  router.get("/ready", async (_req, res) => {
    const pool = getOpsPool();
    if (!pool) {
      return res.status(200).json(publicHealthBody("unconfigured"));
    }
    try {
      const ping = await pingOpsDatabase(pool);
      if (!ping.ok) {
        return res.status(503).json({ ok: false, module: "ops", db: ping.status, pii: false });
      }
      return res.status(200).json(publicHealthBody("connected"));
    } catch {
      return res.status(503).json({ ok: false, module: "ops", db: "error", pii: false });
    }
  });

  router.use("/auth", createAuthRouter());
  router.use("/users", createUsersRouter());
  router.use("/guide", createGuideRouter());
  router.use("/people", createPeopleRouter());
  router.use("/reservations", createReservationsRouter());
  router.use("/notifications", createNotificationRouter());
  router.use("/catalog", createCatalogRouter());
  router.use("/imports", createImportRouter());

  router.use((err, _req, res, _next) => {
    const code = err?.code || "";
    const message = err instanceof Error ? err.message : String(err);
    console.error("[ops] Error interno.", { code, message });
    return res.status(500).json({ error: "Error interno." });
  });

  return router;
}
