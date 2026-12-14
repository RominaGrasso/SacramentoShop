import { Router } from "express";
import { getOpsPool } from "./db.js";
import {
  commitImportJob,
  discardImportJob,
  getImportPreview,
  listImportJobs,
  patchImportPreview,
  previewCsvImport,
  previewTextImport,
  publicImportFailure
} from "./import-service.js";
import { requireAllowedOrigin } from "./origin.js";
import { requireOpsSession, requireRole } from "./session.js";

function sendError(res, err) {
  const status = err.statusCode || 500;
  const body = { error: status === 500 ? "Error interno." : err.message };
  if (err.code) body.code = err.code;
  if (err.line != null) body.line = err.line;
  if (err.customerName) body.customerName = err.customerName;
  if (err.activityName) body.activityName = err.activityName;
  if (err.guideName) body.guideName = err.guideName;
  if (err.reasons) body.reasons = err.reasons;
  if (err.warnings) body.warnings = err.warnings;
  return res.status(status).json(body);
}

function withTx(handler) {
  return async (req, res, next) => {
    const pool = getOpsPool();
    if (!pool) return res.status(503).json({ error: "Operaciones no configuradas." });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await handler(client, req);
      await client.query("COMMIT");
      return res.status(result.status || 200).json(result.body);
    } catch (err) {
      if (err.persistCleanup) {
        try {
          await client.query("COMMIT");
        } catch {
          /* ignore */
        }
        return sendError(res, err);
      }
      try {
        await client.query("ROLLBACK");
      } catch {
        /* ignore */
      }
      if (err.code === "23514" || err.code === "23505" || err.constraint === "reservations_cancel_consistency") {
        return sendError(res, publicImportFailure(err));
      }
      if (err.statusCode && err.statusCode < 500) return sendError(res, err);
      return next(err);
    } finally {
      client.release();
    }
  };
}

export function createImportRouter() {
  const router = Router();
  router.use(requireAllowedOrigin);
  router.use(requireOpsSession);
  router.use(requireRole("admin", "operations"));

  router.get(
    "/",
    withTx(async (client) => ({ body: { ok: true, items: await listImportJobs(client) } }))
  );

  router.post(
    "/",
    withTx(async (client, req) => {
      const body = req.body || {};
      const source = body.sourceKind === "text" || (body.text && !body.csvText) ? "text" : "csv";
      const job = source === "text"
        ? await previewTextImport(client, req.opsUser, body)
        : await previewCsvImport(client, req.opsUser, body);
      return { status: 201, body: { ok: true, job } };
    })
  );

  router.get(
    "/:id",
    withTx(async (client, req) => {
      const job = await getImportPreview(client, req.opsUser, req.params.id);
      return { body: { ok: true, job } };
    })
  );

  router.patch(
    "/:id",
    withTx(async (client, req) => {
      const job = await patchImportPreview(client, req.opsUser, req.params.id, req.body || {});
      return { body: { ok: true, job } };
    })
  );

  router.post(
    "/:id/commit",
    withTx(async (client, req) => {
      const job = await commitImportJob(client, req.opsUser, req.params.id, req.body || {});
      return { body: { ok: true, job } };
    })
  );

  router.delete(
    "/:id",
    withTx(async (client, req) => {
      const result = await discardImportJob(client, req.opsUser, req.params.id);
      return { body: result };
    })
  );

  return router;
}
