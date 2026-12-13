const KINDS = new Set([
  "assignment_proposed",
  "assignment_updated",
  "assignment_removed",
  "departure_cancelled",
  "ops_result",
  "availability_changed",
  "availability_conflict",
  "settlement"
]);

const FORBIDDEN = /email|phone|channel|sale|cost|commission|profit|publicCode|precio/i;
const GROUP_WINDOW = "20 minutes";

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function text(value, max = 280) {
  if (value == null) return null;
  const next = String(value).trim().replace(/\s+/g, " ");
  return next ? next.slice(0, max) : null;
}

export function sanitizeNotificationPayload(input = {}) {
  const payload = {};
  if (input.activityName) payload.activityName = text(input.activityName, 120);
  if (input.startsAt) payload.startsAt = String(input.startsAt);
  if (input.changes && Array.isArray(input.changes)) {
    payload.changes = [...new Set(input.changes.map(String))].slice(0, 12);
  }
  if (input.result) payload.result = input.result === "no_show" ? "no_show" : "completed";
  if (input.conflictCount != null) payload.conflictCount = Number(input.conflictCount) || 0;
  if (input.highlight) payload.highlight = true;
  payload.canOpen = input.canOpen !== false;
  return payload;
}

export function diffOperationalSnapshots(before = {}, after = {}) {
  const ids = new Set([...Object.keys(before), ...Object.keys(after)]);
  const events = [];
  for (const id of ids) {
    const prev = before[id] || null;
    const next = after[id] || null;
    if (!prev && next?.guideUserId) {
      events.push({
        kind: "assignment_proposed",
        departureId: id,
        userId: next.guideUserId,
        title: "Nueva actividad asignada",
        body: `${next.activityName} quedó en tu agenda.`,
        payload: { activityName: next.activityName, startsAt: next.startsAt, canOpen: true }
      });
      continue;
    }
    if (prev?.guideUserId && (!next || !next.guideUserId || String(prev.guideUserId) !== String(next.guideUserId))) {
      events.push({
        kind: "assignment_removed",
        departureId: id,
        userId: prev.guideUserId,
        title: "Actividad retirada de tu agenda",
        body: "Administración modificó la asignación. Ya no tenés acceso al detalle de esa actividad.",
        payload: { canOpen: false },
        revokeAccess: true
      });
      if (next?.guideUserId) {
        events.push({
          kind: "assignment_proposed",
          departureId: id,
          userId: next.guideUserId,
          title: "Nueva actividad asignada",
          body: `${next.activityName} quedó en tu agenda.`,
          payload: { activityName: next.activityName, startsAt: next.startsAt, canOpen: true }
        });
      }
    }
    const current = next || prev;
    if (!current?.guideUserId || !next) continue;
    if (prev && next && String(prev.guideUserId) !== String(next.guideUserId)) continue;
    if (next.cancelled && !prev?.cancelled) {
      events.push({
        kind: "departure_cancelled",
        departureId: id,
        userId: next.guideUserId,
        title: "Actividad cancelada",
        body: `${next.activityName} fue cancelada.`,
        payload: { activityName: next.activityName, canOpen: false }
      });
      continue;
    }
    const changes = [];
    if (prev && next.startsAt !== prev.startsAt) changes.push("horario");
    if (prev && next.language !== prev.language) changes.push("idioma");
    if (prev && Number(next.passengerCount) !== Number(prev.passengerCount)) changes.push("pasajeros");
    if (prev && next.location !== prev.location) changes.push("lugar de inicio");
    if (prev && next.collection !== prev.collection) changes.push("instrucciones de cobro");
    if (prev && next.notice !== prev.notice) changes.push("aviso operativo");
    if (!changes.length) continue;
    events.push({
      kind: "assignment_updated",
      departureId: id,
      userId: next.guideUserId,
      title: "Se actualizó una actividad asignada",
      body: `${next.activityName}: ${changes.join(", ")}.`,
      payload: { activityName: next.activityName, startsAt: next.startsAt, changes, canOpen: true }
    });
  }
  return events;
}

function snapshotFromRow(row) {
  const location = row.start_location_kind === "pickup" ? "pickup" : row.start_location_kind === "meeting" ? "meeting" : "unset";
  return {
    departureId: row.departure_id,
    activityName: row.activity_name,
    startsAt: row.starts_at ? new Date(row.starts_at).toISOString() : null,
    language: row.language || null,
    passengerCount: Number(row.passenger_count || 0),
    location,
    collection: row.collection_fingerprint || "",
    notice: row.notice_message || "",
    cancelled: Boolean(row.cancelled),
    guideUserId: row.guide_user_id || null
  };
}

export async function loadOperationalSnapshots(client, departureIds) {
  const ids = [...new Set((departureIds || []).filter(Boolean))];
  if (!ids.length) return {};
  const { rows } = await client.query(
    `SELECT d.id AS departure_id, d.starts_at, d.language, d.cancelled_at IS NOT NULL OR d.status = 'cancelled' AS cancelled,
            a.name AS activity_name,
            g.user_id AS guide_user_id,
            COALESCE((
              SELECT SUM(
                CASE WHEN i.adult_count IS NOT NULL OR i.child_count IS NOT NULL
                  THEN COALESCE(i.adult_count, 0) + COALESCE(i.child_count, 0)
                  ELSE COALESCE(i.passenger_count, 0) END
              )
              FROM ops.reservation_items i
              JOIN ops.reservations r ON r.id = i.reservation_id
              WHERE i.departure_id = d.id AND i.cancelled_at IS NULL AND r.booking_status <> 'cancelled'
            ), 0) AS passenger_count,
            COALESCE((
              SELECT string_agg(DISTINCT COALESCE(i.start_location_kind, 'unset'), ',')
              FROM ops.reservation_items i
              WHERE i.departure_id = d.id AND i.cancelled_at IS NULL
            ), 'unset') AS start_location_kind,
            COALESCE((
              SELECT string_agg(DISTINCT CONCAT(COALESCE(r.collection_payee, ''), ':', CASE WHEN r.passenger_cash_due IS NULL THEN '0' ELSE '1' END), '|')
              FROM ops.reservation_items i
              JOIN ops.reservations r ON r.id = i.reservation_id
              WHERE i.departure_id = d.id AND i.cancelled_at IS NULL
            ), '') AS collection_fingerprint,
            notice.message AS notice_message
     FROM ops.departures d
     JOIN ops.activities a ON a.id = d.activity_id
     LEFT JOIN ops.departure_assignments da
       ON da.departure_id = d.id AND da.superseded_at IS NULL
      AND da.assignment_role = 'lead' AND da.assignment_status IN ('proposed', 'accepted')
     LEFT JOIN ops.guides g ON g.id = da.guide_id
     LEFT JOIN LATERAL (
       SELECT n.message FROM ops.activity_ops_notices n
       WHERE n.activity_id = a.id AND n.is_active = true
       ORDER BY n.updated_at DESC LIMIT 1
     ) notice ON true
     WHERE d.id = ANY($1::uuid[])`,
    [ids]
  );
  return Object.fromEntries(rows.map((row) => [row.departure_id, snapshotFromRow(row)]));
}

export async function departureIdsForReservation(client, reservationId) {
  const { rows } = await client.query(
    `SELECT DISTINCT departure_id FROM ops.reservation_items WHERE reservation_id = $1 AND departure_id IS NOT NULL`,
    [reservationId]
  );
  return rows.map((row) => row.departure_id);
}

async function adminUserIds(client, exceptUserId = null) {
  const { rows } = await client.query(
    `SELECT id FROM ops.users WHERE role IN ('admin', 'operations') AND is_active AND ($1::uuid IS NULL OR id <> $1)`,
    [exceptUserId]
  );
  return rows.map((row) => row.id);
}

const REVOKED_TITLE = "Actividad retirada de tu agenda";
const REVOKED_BODY =
  "Administración modificó la asignación. Ya no tenés acceso al detalle de esa actividad.";

export function redactGuideNotification(row, { assigned = false } = {}) {
  const payload = sanitizeNotificationPayload(row.payload || {});
  const relatedId = row.related_departure_id || row.relatedDepartureId || null;
  if (assigned || !relatedId) {
    return {
      title: row.title || row.body,
      body: row.body,
      payload,
      relatedDepartureId: relatedId
    };
  }
  return {
    title: REVOKED_TITLE,
    body: REVOKED_BODY,
    payload: { canOpen: false },
    relatedDepartureId: null
  };
}

async function revokeDepartureAccess(client, userId, departureId) {
  await client.query(
    `UPDATE ops.notifications
     SET title = $3,
         body = $4,
         payload = jsonb_build_object('canOpen', false)
     WHERE user_id = $1 AND related_departure_id = $2
       AND kind IN ('assignment_proposed', 'assignment_updated', 'departure_cancelled')`,
    [userId, departureId, REVOKED_TITLE, REVOKED_BODY]
  );
}

export async function insertNotification(client, input) {
  if (!input?.userId || !KINDS.has(input.kind)) return null;
  const title = text(input.title, 120) || "Notificación operativa";
  const body = text(input.body, 400) || title;
  if (FORBIDDEN.test(title) || FORBIDDEN.test(body) || FORBIDDEN.test(JSON.stringify(input.payload || {}))) {
    throw httpError(500, "La notificación no puede incluir información restringida.");
  }
  const payload = sanitizeNotificationPayload(input.payload || {});
  const eventKey = text(input.eventKey, 180);
  if (eventKey) {
    const existing = await client.query(
      `SELECT id FROM ops.notifications
       WHERE user_id = $1 AND event_key = $2 AND read_at IS NULL
         AND created_at > now() - interval '${GROUP_WINDOW}'
       ORDER BY created_at DESC LIMIT 1`,
      [input.userId, eventKey]
    );
    if (existing.rows[0]) {
      await client.query(
        `UPDATE ops.notifications
         SET title = $2, body = $3, payload = $4::jsonb, kind = $5, created_at = now()
         WHERE id = $1`,
        [existing.rows[0].id, title, body, JSON.stringify(payload), input.kind]
      );
      return existing.rows[0].id;
    }
  }
  const inserted = await client.query(
    `INSERT INTO ops.notifications (user_id, kind, title, body, event_key, related_departure_id, payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
     RETURNING id`,
    [input.userId, input.kind, title, body, eventKey, input.departureId || null, JSON.stringify(payload)]
  );
  return inserted.rows[0].id;
}

export async function completeNotificationWatch(client, actor, before, extraIds = []) {
  const after = await loadOperationalSnapshots(client, [...Object.keys(before || {}), ...extraIds]);
  await notifySnapshotDiff(client, actor, before || {}, after);
}

export async function notifySnapshotDiff(client, actor, before, after) {
  const events = diffOperationalSnapshots(before, after);
  for (const event of events) {
    if (actor?.id && String(event.userId) === String(actor.id)) continue;
    if (event.revokeAccess) await revokeDepartureAccess(client, event.userId, event.departureId);
    await insertNotification(client, {
      ...event,
      eventKey: `${event.kind}:${event.userId}:${event.departureId}`
    });
  }
}

export async function notifyReservationChange(client, actor, reservationId, extraIds = []) {
  const afterIds = [...new Set([...(await departureIdsForReservation(client, reservationId)), ...extraIds])];
  return afterIds;
}

export async function notifyOpsResult(client, actor, { activityName, startsAt, departureId, result }) {
  const admins = await adminUserIds(client, actor?.id);
  const label = result === "no_show" ? "No show" : "Realizada";
  for (const userId of admins) {
    await insertNotification(client, {
      userId,
      kind: "ops_result",
      title: `Un guía registró ${label}`,
      body: `${activityName || "Una actividad"} quedó marcada como ${label}.`,
      eventKey: `ops_result:${departureId}:${result}`,
      departureId,
      payload: { activityName, startsAt, result, canOpen: true }
    });
  }
}

export async function notifyNoticeChange(client, actor, activityId) {
  const { rows } = await client.query(
    `SELECT DISTINCT g.user_id, d.id AS departure_id, a.name AS activity_name, d.starts_at
     FROM ops.departures d
     JOIN ops.activities a ON a.id = d.activity_id
     JOIN ops.departure_assignments da ON da.departure_id = d.id AND da.superseded_at IS NULL
       AND da.assignment_status IN ('proposed', 'accepted') AND da.assignment_role = 'lead'
     JOIN ops.guides g ON g.id = da.guide_id
     WHERE d.activity_id = $1 AND g.user_id IS NOT NULL AND d.status <> 'cancelled'`,
    [activityId]
  );
  for (const row of rows) {
    if (actor?.id && String(row.user_id) === String(actor.id)) continue;
    await insertNotification(client, {
      userId: row.user_id,
      kind: "assignment_updated",
      title: "Se actualizó un aviso operativo",
      body: `Hay un aviso nuevo o modificado para ${row.activity_name}.`,
      eventKey: `notice:${row.user_id}:${row.departure_id}`,
      departureId: row.departure_id,
      payload: { activityName: row.activity_name, startsAt: row.starts_at, changes: ["aviso operativo"], canOpen: true }
    });
  }
}

export async function notifyAvailabilityChange(client, actor, { conflicts = [], usualChanged = false, exceptionChanged = false } = {}) {
  if (actor?.role !== "guide") return;
  const admins = await adminUserIds(client);
  const conflictCount = conflicts.length;
  const title = conflictCount
    ? "Conflicto de disponibilidad con actividades asignadas"
    : usualChanged
      ? "Un guía actualizó su disponibilidad habitual"
      : "Un guía actualizó una excepción de disponibilidad";
  const body = conflictCount
    ? `Hay ${conflictCount} ${conflictCount === 1 ? "actividad asignada" : "actividades asignadas"} en conflicto. Requiere intervención.`
    : "Revisá la disponibilidad actualizada en la ficha del guía.";
  for (const userId of admins) {
    await insertNotification(client, {
      userId,
      kind: conflictCount ? "availability_conflict" : "availability_changed",
      title,
      body,
      eventKey: conflictCount ? `availability_conflict:${actor.id}` : `availability:${actor.id}`,
      payload: { highlight: Boolean(conflictCount), conflictCount, canOpen: false }
    });
  }
  if (conflictCount && actor?.id) {
    await insertNotification(client, {
      userId: actor.id,
      kind: "availability_conflict",
      title: "Tu disponibilidad coincide con actividades asignadas",
      body: "Coordiná con administración. Las asignaciones no se modifican solas.",
      eventKey: `availability_conflict_guide:${actor.id}`,
      payload: { highlight: true, conflictCount, canOpen: false }
    });
  }
}

function canOpenForRole(row, role, assigned) {
  if (row.payload?.canOpen === false) return false;
  if (["assignment_removed", "departure_cancelled"].includes(row.kind)) return false;
  if (role === "guide") return Boolean(row.related_departure_id && assigned.has(String(row.related_departure_id)));
  return Boolean(row.related_departure_id);
}

export async function listNotifications(client, user) {
  const { rows } = await client.query(
    `SELECT id, kind, title, body, read_at, created_at, related_departure_id, payload
     FROM ops.notifications WHERE user_id = $1
     ORDER BY created_at DESC LIMIT 50`,
    [user.id]
  );
  let assigned = new Set();
  if (user.role === "guide" && user.guideId) {
    const live = await client.query(
      `SELECT departure_id FROM ops.departure_assignments
       WHERE guide_id = $1 AND superseded_at IS NULL AND assignment_status IN ('proposed', 'accepted')`,
      [user.guideId]
    );
    assigned = new Set(live.rows.map((row) => String(row.departure_id)));
  }
  const items = rows.map((row) => {
    const currentlyAssigned = Boolean(row.related_departure_id && assigned.has(String(row.related_departure_id)));
    const redacted = user.role === "guide"
      ? redactGuideNotification(row, { assigned: currentlyAssigned })
      : {
          title: row.title || row.body,
          body: row.body,
          payload: sanitizeNotificationPayload(row.payload || {}),
          relatedDepartureId: row.related_departure_id
        };
    const open = canOpenForRole(
      { ...row, payload: redacted.payload },
      user.role,
      assigned
    ) && Boolean(redacted.relatedDepartureId);
    redacted.payload.canOpen = open;
    return {
      id: row.id,
      kind: row.kind,
      title: redacted.title,
      body: redacted.body,
      readAt: row.read_at,
      createdAt: row.created_at,
      highlight: Boolean(redacted.payload.highlight) || row.kind === "availability_conflict",
      relatedDepartureId: open ? redacted.relatedDepartureId : null,
      payload: redacted.payload
    };
  });
  const { rows: [counts] } = await client.query(
    `SELECT COUNT(*) FILTER (WHERE read_at IS NULL)::int AS unread
     FROM ops.notifications WHERE user_id = $1`,
    [user.id]
  );
  return {
    items,
    unreadCount: counts?.unread || 0
  };
}

export async function markNotificationsRead(client, user, ids = null) {
  if (ids?.length) {
    await client.query(
      `UPDATE ops.notifications SET read_at = COALESCE(read_at, now())
       WHERE user_id = $1 AND id = ANY($2::uuid[])`,
      [user.id, ids]
    );
  } else {
    await client.query(
      `UPDATE ops.notifications SET read_at = COALESCE(read_at, now())
       WHERE user_id = $1 AND read_at IS NULL`,
      [user.id]
    );
  }
  return listNotifications(client, user);
}
