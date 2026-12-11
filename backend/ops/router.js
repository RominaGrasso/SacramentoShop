import { Router } from "express";
import { describeOpsEnv, getOpsPool, pingOpsDatabase } from "./db.js";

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

  return router;
}
