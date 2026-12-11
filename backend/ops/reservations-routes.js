import { Router } from "express";
import { getOpsPool } from "./db.js";
import { requireAllowedOrigin } from "./origin.js";
import { requireOpsSession, requireRole } from "./session.js";
import { FINANCE_FIELDS, FINANCE_ITEM_FIELDS } from "./reservation-states.js";
import { publicExperienceUrlEs } from "./public-activity-catalog.js";
import {
  addItem,
  cancelItem,
  cancelReservation,
  createDeparture,
  createOpsNotice,
  createReservation,
  getOpsBoard,
  getReservationBundle,
  groupAgendaItems,
  httpError,
  listActiveGuides,
  listActiveProviders,
  listAgendaItems,
  listOpsNotices,
  linkItemToDeparture,
  listReservations,
  publicReservation,
  unlinkItemDeparture,
  updateItem,
  updateItemOpsStatus,
  updateOpsNotice,
  updateReservation
} from "./reservation-service.js";

function sendError(res, err) {
  const status = err.statusCode || 500;
  const body = { error: status === 500 ? "Error interno." : err.message };
  if (err.existingId) {
    body.existingId = err.existingId;
    body.existingCode = err.existingCode;
  }
  if (err.code === "SHARED_GUIDE_CONFIRM") {
    body.code = err.code;
    body.otherReservations = err.otherReservations || [];
  }
  if (err.field) body.field = err.field;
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
      try {
        await client.query("ROLLBACK");
      } catch {
        /* ignore */
      }
      if (err.code === "23505") {
        return sendError(res, Object.assign(err, { statusCode: 409, message: "Ya existe un registro con esos datos." }));
      }
      if (err.statusCode && err.statusCode < 500) return sendError(res, err);
      return next(err);
    } finally {
      client.release();
    }
  };
}

function rejectUnknownFinanceKeys(body, itemMode = false) {
  const allowed = itemMode ? FINANCE_ITEM_FIELDS : FINANCE_FIELDS;
  for (const key of Object.keys(body || {})) {
    if (key === "version" || key === "id") continue;
    if (itemMode && !allowed.has(key)) {
      throw httpError(403, "No autorizado a modificar ese campo.");
    }
    if (!itemMode && key === "items") continue;
    if (!itemMode && !allowed.has(key)) {
      throw httpError(403, "No autorizado a modificar ese campo.");
    }
  }
}

export function createReservationsRouter() {
  const router = Router();
  router.use(requireAllowedOrigin);
  router.use(requireOpsSession);
  router.use((req, res, next) => {
    if (req.opsUser?.role === "guide") return res.status(403).json({ error: "No autorizado." });
    if (!["admin", "operations", "finance"].includes(req.opsUser?.role)) {
      return res.status(403).json({ error: "No autorizado." });
    }
    return next();
  });

  router.get(
    "/",
    withTx(async (client, req) => {
      const result = await listReservations(client, req.query || {});
      return {
        body: {
          ok: true,
          total: result.total,
          page: result.page,
          pageSize: result.pageSize,
          items: result.items.map((row) => ({
            id: row.id,
            publicCode: row.public_code,
            externalCode: row.external_code,
            bookingStatus: row.booking_status,
            paymentOpsStatus: row.payment_ops_status,
            assignmentOpsStatus: row.assignment_ops_status,
            currency: row.currency,
            saleAmount: row.sale_amount,
            collectedAmount: row.collected_amount,
            isIncomplete: row.is_incomplete,
            updatedAt: row.updated_at,
            createdAt: row.created_at,
            version: row.row_version,
            customerName: row.customer_full_name || [row.customer_first_name, row.customer_last_name].filter(Boolean).join(" ") || null,
            channelCode: row.channel_code,
            channelName: row.channel_name,
            itemCount: row.item_count,
            activityName: row.activity_name,
            language: row.language,
            requestedDate: row.requested_date ? String(row.requested_date).slice(0, 10) : null,
            requestedTime: row.requested_time ? String(row.requested_time).slice(0, 5) : null,
            requestedStart: row.requested_start,
            passengerCount: row.passenger_count,
            assigneeName: row.assignee_name
          }))
        }
      };
    })
  );

  router.post(
    "/",
    requireRole("admin", "operations"),
    withTx(async (client, req) => {
      const bundle = await createReservation(client, req.opsUser, req.body || {});
      return { status: 201, body: { ok: true, reservation: publicReservation(bundle) } };
    })
  );

  router.get(
    "/:id",
    withTx(async (client, req) => {
      const bundle = await getReservationBundle(client, req.params.id);
      if (!bundle) throw httpError(404, "Reserva no encontrada.");
      return { body: { ok: true, reservation: publicReservation(bundle) } };
    })
  );

  router.patch(
    "/:id",
    withTx(async (client, req) => {
      const financeOnly = req.opsUser.role === "finance";
      if (financeOnly) rejectUnknownFinanceKeys(req.body || {});
      const bundle = await updateReservation(client, req.opsUser, req.params.id, req.body || {}, { financeOnly });
      return { body: { ok: true, reservation: publicReservation(bundle) } };
    })
  );

  router.post(
    "/:id/cancel",
    requireRole("admin", "operations"),
    withTx(async (client, req) => {
      const bundle = await cancelReservation(client, req.opsUser, req.params.id);
      return { body: { ok: true, reservation: publicReservation(bundle) } };
    })
  );

  router.post(
    "/:id/items",
    requireRole("admin", "operations"),
    withTx(async (client, req) => {
      const bundle = await addItem(client, req.opsUser, req.params.id, req.body || {});
      return { status: 201, body: { ok: true, reservation: publicReservation(bundle) } };
    })
  );

  router.patch(
    "/:id/items/:itemId",
    withTx(async (client, req) => {
      if (req.opsUser.role === "finance") rejectUnknownFinanceKeys(req.body || {}, true);
      const bundle = await updateItem(client, req.opsUser, req.params.id, req.params.itemId, req.body || {});
      return { body: { ok: true, reservation: publicReservation(bundle) } };
    })
  );

  router.post(
    "/:id/items/:itemId/cancel",
    requireRole("admin", "operations"),
    withTx(async (client, req) => {
      const bundle = await cancelItem(client, req.opsUser, req.params.id, req.params.itemId);
      return { body: { ok: true, reservation: publicReservation(bundle) } };
    })
  );

  router.post(
    "/:id/items/:itemId/link-departure",
    requireRole("admin", "operations"),
    withTx(async (client, req) => {
      const bundle = await linkItemToDeparture(client, req.opsUser, req.params.id, req.params.itemId, req.body || {});
      return { body: { ok: true, reservation: publicReservation(bundle) } };
    })
  );

  router.patch(
    "/:id/items/:itemId/ops-status",
    requireRole("admin", "operations"),
    withTx(async (client, req) => {
      const bundle = await updateItemOpsStatus(
        client,
        req.opsUser,
        req.params.id,
        req.params.itemId,
        req.body?.opsStatus
      );
      return { body: { ok: true, reservation: publicReservation(bundle) } };
    })
  );

  router.post(
    "/:id/items/:itemId/unlink-departure",
    requireRole("admin", "operations"),
    withTx(async (client, req) => {
      const bundle = await unlinkItemDeparture(client, req.opsUser, req.params.id, req.params.itemId);
      return { body: { ok: true, reservation: publicReservation(bundle) } };
    })
  );

  return router;
}

export function createCatalogRouter() {
  const router = Router();
  router.use(requireAllowedOrigin);
  router.use(requireOpsSession);
  router.use((req, res, next) => {
    if (!["admin", "operations", "finance"].includes(req.opsUser?.role)) {
      return res.status(403).json({ error: "No autorizado." });
    }
    return next();
  });

  router.get("/activities", async (_req, res, next) => {
    try {
      const pool = getOpsPool();
      const result = await pool.query(
        `SELECT id, slug, name, operation_kind, pricing_kind, default_capacity, default_duration_minutes,
                default_currency, is_public_catalog, is_active
         FROM ops.activities
         WHERE is_active = true
         ORDER BY name`
      );
      return res.json({
        ok: true,
        items: result.rows.map((row) => ({
          id: row.id,
          slug: row.slug,
          name: row.name,
          operationKind: row.operation_kind,
          pricingKind: row.pricing_kind,
          defaultCapacity: row.default_capacity,
          defaultDurationMinutes: row.default_duration_minutes,
          currency: row.default_currency,
          isPublicCatalog: row.is_public_catalog,
          publicUrl: row.is_public_catalog ? publicExperienceUrlEs(row.slug) : null
        }))
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/providers", async (_req, res, next) => {
    try {
      const pool = getOpsPool();
      const client = await pool.connect();
      try {
        const items = await listActiveProviders(client);
        return res.json({ ok: true, items });
      } finally {
        client.release();
      }
    } catch (err) {
      return next(err);
    }
  });

  router.get("/agenda", async (req, res, next) => {
    try {
      const pool = getOpsPool();
      const client = await pool.connect();
      try {
        const items = await listAgendaItems(client, req.query || {});
        return res.json({ ok: true, items, activities: groupAgendaItems(items) });
      } finally {
        client.release();
      }
    } catch (err) {
      if (err.statusCode === 400) return sendError(res, err);
      return next(err);
    }
  });

  router.get("/board", async (req, res, next) => {
    try {
      const pool = getOpsPool();
      const client = await pool.connect();
      try {
        const board = await getOpsBoard(client, req.query || {});
        return res.json({ ok: true, ...board });
      } finally {
        client.release();
      }
    } catch (err) {
      if (err.statusCode === 400) return sendError(res, err);
      return next(err);
    }
  });

  router.get("/notices", async (_req, res, next) => {
    try {
      const pool = getOpsPool();
      const client = await pool.connect();
      try {
        const items = await listOpsNotices(client);
        return res.json({ ok: true, items });
      } finally {
        client.release();
      }
    } catch (err) {
      return next(err);
    }
  });

  router.post(
    "/notices",
    requireRole("admin", "operations"),
    withTx(async (client, req) => {
      const row = await createOpsNotice(client, req.body || {});
      return { status: 201, body: { ok: true, notice: row } };
    })
  );

  router.patch(
    "/notices/:id",
    requireRole("admin", "operations"),
    withTx(async (client, req) => {
      const row = await updateOpsNotice(client, req.params.id, req.body || {});
      return { body: { ok: true, notice: row } };
    })
  );

  router.get("/guides", async (_req, res, next) => {
    try {
      const pool = getOpsPool();
      const client = await pool.connect();
      try {
        const items = await listActiveGuides(client);
        return res.json({ ok: true, items });
      } finally {
        client.release();
      }
    } catch (err) {
      return next(err);
    }
  });

  router.get("/channels", async (_req, res, next) => {
    try {
      const pool = getOpsPool();
      const result = await pool.query(
        `SELECT id, code, name FROM ops.channels WHERE is_active = true
         ORDER BY CASE code
           WHEN 'web' THEN 1 WHEN 'getyourguide' THEN 2 WHEN 'buquebus' THEN 3
           WHEN 'viator' THEN 4 WHEN 'civitatis' THEN 5 WHEN 'whatsapp' THEN 6
           ELSE 9 END, name`
      );
      return res.json({ ok: true, items: result.rows });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/departures", async (req, res, next) => {
    try {
      const pool = getOpsPool();
      const params = [];
      const clauses = [`d.status <> 'cancelled'`];
      if (req.query.activityId) {
        params.push(req.query.activityId);
        clauses.push(`d.activity_id = $${params.length}`);
      }
      if (req.query.language) {
        params.push(req.query.language);
        clauses.push(`d.language = $${params.length}`);
      }
      const result = await pool.query(
        `SELECT d.*, a.name AS activity_name, a.slug AS activity_slug,
                (SELECT COALESCE(SUM(
                   CASE WHEN i.cancelled_at IS NOT NULL THEN 0
                        WHEN i.adult_count IS NOT NULL OR i.child_count IS NOT NULL THEN COALESCE(i.adult_count,0)+COALESCE(i.child_count,0)
                        ELSE COALESCE(i.passenger_count,0) END
                 ),0)::int FROM ops.reservation_items i WHERE i.departure_id = d.id) AS occupied
         FROM ops.departures d
         JOIN ops.activities a ON a.id = d.activity_id
         WHERE ${clauses.join(" AND ")}
         ORDER BY d.starts_at NULLS LAST
         LIMIT 100`,
        params
      );
      return res.json({
        ok: true,
        items: result.rows.map((row) => ({
          id: row.id,
          activityId: row.activity_id,
          activityName: row.activity_name,
          language: row.language,
          startsAt: row.starts_at,
          capacity: row.capacity,
          occupied: row.occupied,
          status: row.status,
          meetingPoint: row.meeting_point
        }))
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post(
    "/departures",
    requireRole("admin", "operations"),
    withTx(async (client, req) => {
      const row = await createDeparture(client, req.body || {});
      return { status: 201, body: { ok: true, departure: row } };
    })
  );

  return router;
}
