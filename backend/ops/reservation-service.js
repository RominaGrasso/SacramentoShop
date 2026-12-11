import { normalizeOptionalText } from "./incomplete.js";
import { nextPublicCode } from "./reservation-codes.js";
import {
  ASSIGNMENT_STATUSES,
  assertTransition,
  BOOKING_STATUSES,
  deriveAssignment,
  GUIDE_OPS_STATUSES,
  ITEM_OPS_COLORS,
  ITEM_OPS_LABELS,
  ITEM_OPS_STATUSES,
  PAYMENT_STATUSES
} from "./reservation-states.js";
import { addMoney, multiplyMoney, parseMoney, parseNonNegativeMoney, subtractMoney } from "./money.js";
import { sanitizeEventPayload } from "./sanitize-ops-payload.js";

const LANGS = new Set(["en", "es", "pt"]);
const CURRENCIES = new Set(["USD", "UYU"]);
const CASH_TO_GUIDE = new Set(["yes", "no", "undecided"]);
const COLLECTION_PAYEE = new Set(["guide", "provider", "sacramento", "undecided"]);
const START_LOCATION_KINDS = new Set(["pickup", "meeting", "unset"]);
const MEETING_POINT_LABEL = "Plaza de Armas";

function normalizeCollection(body = {}, existing = {}) {
  if (body.cashToGuide && !CASH_TO_GUIDE.has(body.cashToGuide)) {
    throw httpError(400, "Indicá si el pasajero paga en efectivo al guía.");
  }
  const payeeSpecified = body.collectionPayee !== undefined;
  let payee = payeeSpecified ? body.collectionPayee || "undecided" : existing.collection_payee || null;
  if (!payee) {
    if (body.cashToGuide === "yes") payee = "guide";
    else if (body.cashToGuide === "no") payee = "sacramento";
    else payee = "undecided";
  }
  if (!COLLECTION_PAYEE.has(payee)) throw httpError(400, "Indicá a quién le paga el pasajero.");
  let cashToGuide;
  if (payeeSpecified) {
    cashToGuide = payee === "guide" ? "yes" : payee === "undecided" ? "undecided" : "no";
  } else {
    cashToGuide = body.cashToGuide || existing.cash_to_guide || (payee === "guide" ? "yes" : payee === "undecided" ? "undecided" : "no");
  }
  let collectionGuideId =
    body.collectionGuideId !== undefined ? body.collectionGuideId || null : existing.collection_guide_id || null;
  if (payee !== "guide") collectionGuideId = null;
  return { collectionPayee: payee, cashToGuide, collectionGuideId };
}

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function cashCurrency(value, fallback) {
  if (value == null || value === "") return fallback || null;
  const c = String(value).toUpperCase();
  if (!CURRENCIES.has(c)) throw httpError(400, "Moneda de cobro inválida.");
  return c;
}

function optionalInt(value, field) {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw httpError(400, `${field} inválido.`);
  return n;
}

function toYmd(value) {
  if (value == null || value === "") return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function toHm(value) {
  if (value == null || value === "") return null;
  const text = String(value);
  const match = text.match(/(\d{2}:\d{2})/);
  return match ? match[1] : null;
}

export function derivedOpsStatus(item, now = Date.now()) {
  const stored = item.ops_status || item.opsStatus || "pending_confirmation";
  if (item.cancelled_at || stored === "cancelled") return "cancelled";
  if (stored === "completed" || stored === "no_show") return stored;
  const duration = item.duration_minutes ?? item.durationMinutes;
  const start = item.requested_start || item.requestedStart;
  const tentative = item.requested_start_is_tentative ?? item.requestedStartIsTentative;
  if (!duration || !start || tentative) return stored;
  const end = new Date(start).getTime() + Number(duration) * 60 * 1000;
  if (Number.isNaN(end)) return stored;
  if (now > end && (stored === "confirmed" || stored === "pending_confirmation")) return "pending_review";
  return stored;
}

function parseResponsible(value) {
  if (!value || value === "pending") return { kind: "pending", guideId: null, providerId: null };
  if (value === "none") return { kind: "none", guideId: null, providerId: null };
  if (value === "provider") return { kind: "provider", guideId: null, providerId: null };
  if (String(value).startsWith("provider:")) {
    return { kind: "provider", guideId: null, providerId: String(value).slice("provider:".length) };
  }
  if (String(value).startsWith("guide:")) {
    return { kind: "guide", guideId: String(value).slice("guide:".length), providerId: null };
  }
  return { kind: "guide", guideId: String(value), providerId: null };
}

function optionalDate(value, field) {
  if (value == null || value === "") return null;
  const text = String(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw httpError(400, `${field} no es una fecha válida.`);
  return text;
}

function optionalDateTime(value, field) {
  if (value == null || value === "") return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw httpError(400, `${field} no es un horario válido.`);
  return d.toISOString();
}

export function paxFromItem(item) {
  if (item.adult_count != null || item.child_count != null) {
    return (item.adult_count || 0) + (item.child_count || 0);
  }
  return item.passenger_count == null ? null : item.passenger_count;
}

export function computeItemSale(item) {
  if (item.sale_amount != null && item.sale_amount !== "") return parseMoney(item.sale_amount, "venta");
  const unit = parseMoney(item.unit_amount, "precio unitario");
  const discount = parseMoney(item.discount_amount, "descuento") || "0.00";
  if (unit == null) return null;
  if (item.pricing_kind === "fixed") return subtractMoney(unit, discount);
  const pax = paxFromItem(item);
  if (pax == null) return null;
  return subtractMoney(multiplyMoney(unit, pax), discount);
}

export function pendingFields(reservation, items) {
  const pending = [];
  if (!reservation.customer_id) pending.push("cliente");
  if (!items.length) pending.push("experiencias");
  for (const item of items) {
    if (item.cancelled_at) continue;
    const label = item.activity_name || "experiencia";
    if (paxFromItem(item) == null) pending.push(`pax (${label})`);
    const hasTime = Boolean(item.requested_start);
    const hasRange = Boolean(item.tentative_range_start || item.tentative_range_end);
    if (!hasTime && !hasRange) pending.push(`horario (${label})`);
    if (item.sale_amount == null && item.unit_amount == null) pending.push(`precio (${label})`);
    if (
      item.responsible_kind !== "none" &&
      !item.departure_id &&
      item.assignment_ops_status === "unassigned"
    ) {
      pending.push(`asignación (${label})`);
    }
  }
  return pending;
}

export function isIncomplete(reservation, items) {
  return pendingFields(reservation, items).length > 0 || reservation.booking_status === "draft";
}

export async function logReservationEvent(client, { reservationId, itemId, actorUserId, eventType, payload }) {
  await client.query(
    `INSERT INTO ops.reservation_events (reservation_id, item_id, actor_user_id, event_type, payload)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [reservationId, itemId || null, actorUserId || null, eventType, JSON.stringify(sanitizeEventPayload(payload || {}))]
  );
}

async function loadChannel(client, channelIdOrCode) {
  if (!channelIdOrCode) throw httpError(400, "El canal es obligatorio.");
  const result = await client.query(
    `SELECT id, code, name FROM ops.channels WHERE id::text = $1 OR code = $1 LIMIT 1`,
    [String(channelIdOrCode)]
  );
  if (!result.rows[0]) throw httpError(400, "Canal inválido.");
  return result.rows[0];
}

export async function upsertCustomer(client, input = {}) {
  const firstName = normalizeOptionalText(input.firstName);
  const lastName = normalizeOptionalText(input.lastName);
  const fullName =
    normalizeOptionalText(input.fullName) || [firstName, lastName].filter(Boolean).join(" ") || null;
  const email = normalizeOptionalText(input.email);
  const phone = normalizeOptionalText(input.phone);
  const country = normalizeOptionalText(input.country);
  const identified = Boolean(fullName);
  if (!fullName && !email && !phone && !country && !input.id) return null;
  if (input.id) {
    const existing = await client.query(`SELECT * FROM ops.customers WHERE id = $1`, [input.id]);
    if (!existing.rows[0]) throw httpError(404, "Cliente no encontrado.");
    const row = await client.query(
      `UPDATE ops.customers
       SET first_name = COALESCE($2, first_name),
           last_name = COALESCE($3, last_name),
           full_name = COALESCE($4, full_name),
           email = COALESCE($5, email),
           phone = COALESCE($6, phone),
           country = COALESCE($7, country),
           identification_status = CASE WHEN COALESCE($4, full_name) IS NOT NULL THEN 'identified' ELSE identification_status END,
           updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [input.id, firstName, lastName, fullName, email, phone, country]
    );
    return row.rows[0];
  }
  const created = await client.query(
    `INSERT INTO ops.customers (first_name, last_name, full_name, email, phone, country, identification_status)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [firstName, lastName, fullName, email, phone, country, identified ? "identified" : "pending"]
  );
  return created.rows[0];
}

function itemFromBody(body, defaults = {}) {
  const adultCount = optionalInt(body.adultCount, "adultos");
  const childCount = optionalInt(body.childCount, "menores");
  let passengerCount = optionalInt(body.passengerCount, "pasajeros");
  if (passengerCount == null && (adultCount != null || childCount != null)) {
    passengerCount = (adultCount || 0) + (childCount || 0);
  }
  const language = body.language ? String(body.language) : defaults.language || null;
  if (language && !LANGS.has(language)) throw httpError(400, "Idioma inválido.");
  const currency = body.currency ? String(body.currency).toUpperCase() : defaults.currency || "USD";
  if (!CURRENCIES.has(currency)) throw httpError(400, "Moneda inválida.");
  const requestedDate = optionalDate(body.requestedDate, "fecha");
  let requestedTime = body.requestedTime == null || body.requestedTime === "" ? null : String(body.requestedTime).slice(0, 5);
  if (requestedTime && !/^\d{2}:\d{2}$/.test(requestedTime)) throw httpError(400, "El horario no es válido.");
  const combined =
    requestedDate && requestedTime ? optionalDateTime(`${requestedDate}T${requestedTime}:00`, "horario") : optionalDateTime(body.requestedStart, "horario");
  const tentativeStart = optionalDate(body.tentativeRangeStart, "desde tentativo");
  const tentativeEnd = optionalDate(body.tentativeRangeEnd, "hasta tentativo");
  let startKind = body.startLocationKind;
  if (startKind && !START_LOCATION_KINDS.has(startKind)) throw httpError(400, "Lugar de inicio inválido.");
  if (!startKind) {
    if (normalizeOptionalText(body.pickupPoint)) startKind = "pickup";
    else if (normalizeOptionalText(body.meetingPoint) || body.meetingPoint === MEETING_POINT_LABEL) startKind = "meeting";
    else startKind = defaults.startLocationKind || "unset";
  }
  const responsible = parseResponsible(body.guideAssignment || body.responsible || defaults.guideAssignment);
  const item = {
    activity_id: body.activityId,
    language,
    requested_date: requestedDate,
    requested_time: requestedTime,
    requested_start: combined,
    requested_start_is_tentative: body.requestedStartIsTentative != null
      ? Boolean(body.requestedStartIsTentative)
      : !combined,
    tentative_range_start: tentativeStart,
    tentative_range_end: tentativeEnd,
    duration_minutes: optionalInt(body.durationMinutes, "duración"),
    passenger_count: passengerCount,
    passenger_count_pending: passengerCount == null,
    adult_count: adultCount,
    child_count: childCount,
    start_location_kind: startKind,
    meeting_point: startKind === "meeting" ? MEETING_POINT_LABEL : defaults.meetingPoint ?? normalizeOptionalText(body.meetingPoint),
    pickup_point:
      startKind === "pickup"
        ? normalizeOptionalText(body.pickupPoint) || defaults.pickupPoint || null
        : defaults.pickupPoint ?? normalizeOptionalText(body.pickupPoint),
    responsible_kind: responsible.kind,
    ops_status:
      body.opsStatus && ITEM_OPS_STATUSES.includes(body.opsStatus)
        ? body.opsStatus
        : defaults.opsStatus || "pending_confirmation",
    currency,
    pricing_kind: body.pricingKind || defaults.pricingKind || null,
    unit_amount: parseNonNegativeMoney(body.unitAmount, "precio"),
    discount_amount: parseNonNegativeMoney(body.discountAmount, "descuento"),
    sale_amount: parseNonNegativeMoney(body.saleAmount, "venta"),
    cost_amount: parseNonNegativeMoney(body.costAmount, "costo"),
    commission_amount: parseNonNegativeMoney(body.commissionAmount, "comisión"),
    notes: normalizeOptionalText(body.notes),
    assignment_ops_status: body.assignmentOpsStatus || "unassigned"
  };
  if (item.pricing_kind && !["per_person", "fixed"].includes(item.pricing_kind)) {
    throw httpError(400, "Tipo de precio inválido.");
  }
  if (item.sale_amount == null) item.sale_amount = computeItemSale(item);
  return item;
}

export async function occupancyForDeparture(client, departureId, exceptItemId = null) {
  const result = await client.query(
    `SELECT COALESCE(SUM(
        CASE
          WHEN cancelled_at IS NOT NULL THEN 0
          WHEN adult_count IS NOT NULL OR child_count IS NOT NULL THEN COALESCE(adult_count, 0) + COALESCE(child_count, 0)
          ELSE COALESCE(passenger_count, 0)
        END
      ), 0)::int AS used
     FROM ops.reservation_items
     WHERE departure_id = $1 AND ($2::uuid IS NULL OR id <> $2)`,
    [departureId, exceptItemId]
  );
  return result.rows[0].used;
}

export async function assertDepartureCompatible(client, { item, departureId, exceptItemId }) {
  const dep = await client.query(
    `SELECT d.*, a.operation_kind, a.slug, a.name AS activity_name
     FROM ops.departures d
     JOIN ops.activities a ON a.id = d.activity_id
     WHERE d.id = $1
     FOR UPDATE OF d`,
    [departureId]
  );
  const departure = dep.rows[0];
  if (!departure) throw httpError(404, "Salida no encontrada.");
  if (departure.status === "cancelled") throw httpError(409, "La salida está cancelada.");
  if (String(departure.activity_id) !== String(item.activity_id)) {
    throw httpError(409, "La salida no corresponde a la misma actividad.");
  }
  if (item.language && departure.language && item.language !== departure.language) {
    throw httpError(409, "El idioma de la salida no coincide.");
  }
  if (item.requested_start && departure.starts_at) {
    const itemStart = new Date(item.requested_start).getTime();
    const depStart = new Date(departure.starts_at).getTime();
    if (Math.abs(itemStart - depStart) > 15 * 60 * 1000) {
      throw httpError(409, "El horario de la salida no coincide.");
    }
  }
  const pax = paxFromItem(item);
  if (departure.capacity != null && pax != null) {
    const used = await occupancyForDeparture(client, departureId, exceptItemId);
    if (used + pax > departure.capacity) {
      throw httpError(409, "La salida no tiene cupo suficiente.");
    }
  }
  return departure;
}

async function refreshReservationAggregates(client, reservationId) {
  const items = await client.query(
    `SELECT * FROM ops.reservation_items WHERE reservation_id = $1`,
    [reservationId]
  );
  const live = items.rows.filter((row) => !row.cancelled_at);
  const currencies = new Set(live.map((row) => row.currency).filter(Boolean));
  let saleAmount = null;
  let costAmount = null;
  let commissionAmount = null;
  if (currencies.size <= 1) {
    saleAmount = live.some((row) => row.sale_amount == null) ? null : addMoney(...live.map((row) => row.sale_amount));
    const itemCosts = live.filter((row) => row.cost_amount != null).map((row) => row.cost_amount);
    costAmount = itemCosts.length === live.length && live.length ? addMoney(...itemCosts) : live.length ? null : "0.00";
    const commissions = live.filter((row) => row.commission_amount != null).map((row) => row.commission_amount);
    commissionAmount = commissions.length === live.length && live.length ? addMoney(...commissions) : null;
  }
  const assignment = deriveAssignment(live);
  const header = await client.query(`SELECT * FROM ops.reservations WHERE id = $1`, [reservationId]);
  const reservation = header.rows[0];
  const incomplete = isIncomplete(reservation, live);
  await client.query(
    `UPDATE ops.reservations
     SET sale_amount = $2, cost_amount = $3, commission_amount = $4,
         assignment_ops_status = $5, is_incomplete = $6, updated_at = now()
     WHERE id = $1`,
    [reservationId, saleAmount, costAmount, commissionAmount, assignment, incomplete]
  );
}

export async function getReservationBundle(client, id) {
  const header = await client.query(
    `SELECT r.*, c.first_name AS customer_first_name, c.last_name AS customer_last_name,
            c.full_name AS customer_full_name, c.email AS customer_email, c.phone AS customer_phone,
            c.country AS customer_country, ch.code AS channel_code, ch.name AS channel_name
     FROM ops.reservations r
     LEFT JOIN ops.customers c ON c.id = r.customer_id
     JOIN ops.channels ch ON ch.id = r.channel_id
     WHERE r.id::text = $1::text OR r.public_code = $1::text`,
    [id]
  );
  const reservation = header.rows[0];
  if (!reservation) return null;
  const items = await client.query(
    `SELECT i.*, a.slug AS activity_slug, a.name AS activity_name, a.operation_kind,
            d.starts_at AS departure_starts_at, d.capacity AS departure_capacity, d.status AS departure_status,
            d.requires_guide AS departure_requires_guide,
            lead.guide_id AS assigned_guide_id, lead.display_name AS assigned_guide_name,
            prov.provider_id AS assigned_provider_id, prov.provider_name AS assigned_provider_name
     FROM ops.reservation_items i
     JOIN ops.activities a ON a.id = i.activity_id
     LEFT JOIN ops.departures d ON d.id = i.departure_id
     LEFT JOIN LATERAL (
       SELECT da.guide_id, g.display_name
       FROM ops.departure_assignments da
       JOIN ops.guides g ON g.id = da.guide_id
       WHERE da.departure_id = i.departure_id
         AND da.superseded_at IS NULL
         AND da.assignment_role = 'lead'
         AND da.assignment_status IN ('proposed', 'accepted')
       LIMIT 1
     ) lead ON true
     LEFT JOIN LATERAL (
       SELECT dp.provider_id, p.name AS provider_name
       FROM ops.departure_providers dp
       JOIN ops.providers p ON p.id = dp.provider_id
       WHERE dp.departure_id = i.departure_id
       LIMIT 1
     ) prov ON true
     WHERE i.reservation_id = $1
     ORDER BY i.created_at`,
    [reservation.id]
  );
  const events = await client.query(
    `SELECT e.id, e.event_type, e.payload, e.created_at, e.item_id, u.email AS actor_email,
            u.first_name AS actor_first_name, u.last_name AS actor_last_name, u.display_name AS actor_display_name
     FROM ops.reservation_events e
     LEFT JOIN ops.users u ON u.id = e.actor_user_id
     WHERE e.reservation_id = $1
     ORDER BY e.created_at DESC
     LIMIT 100`,
    [reservation.id]
  );
  const departureIds = [...new Set(items.rows.map((row) => row.departure_id).filter(Boolean))];
  let providerCosts = [];
  if (departureIds.length) {
    const costs = await client.query(
      `SELECT dp.departure_id, dp.cost_amount, dp.currency, p.name AS provider_name
       FROM ops.departure_providers dp
       JOIN ops.providers p ON p.id = dp.provider_id
       WHERE dp.departure_id = ANY($1::uuid[])`,
      [departureIds]
    );
    providerCosts = costs.rows;
  }
  return { reservation, items: items.rows, events: events.rows, providerCosts };
}

export function publicReservation(bundle) {
  const { reservation: r, items, events, providerCosts } = bundle;
  const pending = pendingFields(r, items.filter((i) => !i.cancelled_at));
  const netSale = r.discount_amount != null && r.sale_amount != null ? subtractMoney(r.sale_amount, r.discount_amount) : r.sale_amount;
  const balanceDue = netSale != null && r.collected_amount != null ? subtractMoney(netSale, r.collected_amount) : null;
  const uniqueProviderCost =
    providerCosts.length && providerCosts.every((row) => row.cost_amount != null)
      ? addMoney(...providerCosts.map((row) => row.cost_amount))
      : providerCosts.length
        ? null
        : null;
  return {
    id: r.id,
    publicCode: r.public_code,
    version: r.row_version,
    channelId: r.channel_id,
    channelCode: r.channel_code,
    channelName: r.channel_name,
    externalCode: r.external_code,
    bookingStatus: r.booking_status,
    paymentOpsStatus: r.payment_ops_status,
    assignmentOpsStatus: r.assignment_ops_status,
    currency: r.currency,
    saleAmount: r.sale_amount,
    discountAmount: r.discount_amount,
    commissionAmount: r.commission_amount,
    costAmount: r.cost_amount,
    collectedAmount: r.collected_amount,
    balanceDue,
    cashToGuide: r.cash_to_guide || "undecided",
    collectionPayee: r.collection_payee || "undecided",
    collectionNotes: r.collection_notes,
    collectionGuideId: r.collection_guide_id,
    passengerCashDue: r.passenger_cash_due,
    passengerCashCurrency: r.passenger_cash_currency || r.currency,
    guideShouldCollect:
      r.collection_payee === "guide" &&
      r.passenger_cash_due != null &&
      r.payment_ops_status !== "paid" &&
      r.payment_ops_status !== "invoiced",
    collectionInstructionActive:
      r.collection_payee === "guide" &&
      r.payment_ops_status !== "paid" &&
      r.payment_ops_status !== "invoiced",
    notes: r.notes,
    isIncomplete: r.is_incomplete,
    pendingFields: pending,
    cancelledAt: r.cancelled_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    customer: r.customer_id
      ? {
          id: r.customer_id,
          firstName: r.customer_first_name,
          lastName: r.customer_last_name,
          fullName: r.customer_full_name,
          email: r.customer_email,
          phone: r.customer_phone,
          country: r.customer_country
        }
      : null,
    providerCostsOnce: uniqueProviderCost,
    items: items.map((item) => ({
      id: item.id,
      activityId: item.activity_id,
      activitySlug: item.activity_slug,
      activityName: item.activity_name,
      operationKind: item.operation_kind,
      language: item.language,
      requestedStart: item.requested_start,
      requestedDate: toYmd(item.requested_date),
      requestedTime: toHm(item.requested_time),
      requestedStartIsTentative: item.requested_start_is_tentative,
      tentativeRangeStart: item.tentative_range_start,
      tentativeRangeEnd: item.tentative_range_end,
      durationMinutes: item.duration_minutes,
      adultCount: item.adult_count,
      childCount: item.child_count,
      passengerCount: item.passenger_count,
      passengerCountPending: item.passenger_count_pending,
      meetingPoint: item.start_location_kind === "meeting" ? MEETING_POINT_LABEL : item.meeting_point,
      pickupPoint: item.pickup_point,
      startLocationKind: item.start_location_kind || "unset",
      opsStatus: item.ops_status || "pending_confirmation",
      derivedOpsStatus: derivedOpsStatus(item),
      opsStatusLabel: ITEM_OPS_LABELS[derivedOpsStatus(item)] || derivedOpsStatus(item),
      opsStatusColor: ITEM_OPS_COLORS[derivedOpsStatus(item)] || null,
      responsibleKind: item.responsible_kind || (item.assigned_guide_id ? "guide" : item.assigned_provider_id ? "provider" : "pending"),
      departureId: item.departure_id,
      departureStartsAt: item.departure_starts_at,
      currency: item.currency,
      pricingKind: item.pricing_kind,
      unitAmount: item.unit_amount,
      discountAmount: item.discount_amount,
      saleAmount: item.sale_amount,
      costAmount: item.cost_amount,
      commissionAmount: item.commission_amount,
      assignmentOpsStatus: item.assignment_ops_status,
      assignedGuideId: item.assigned_guide_id || null,
      assignedGuideName: item.assigned_guide_name ? String(item.assigned_guide_name).split(/\s+/)[0] : null,
      assignedProviderId: item.assigned_provider_id || null,
      assignedProviderName: item.assigned_provider_name || null,
      guideAssignment: item.assigned_guide_id
        ? item.assigned_guide_id
        : item.responsible_kind === "none"
          ? "none"
          : item.assigned_provider_id
            ? `provider:${item.assigned_provider_id}`
            : item.responsible_kind === "provider" || (item.departure_id && item.departure_requires_guide === false)
              ? "provider"
              : "pending",
      notes: item.notes,
      cancelledAt: item.cancelled_at,
      version: item.row_version
    })),
    history: events.map((event) => ({
      id: event.id,
      type: event.event_type,
      at: event.created_at,
      itemId: event.item_id,
      actor: [event.actor_first_name, event.actor_last_name].filter(Boolean).join(" ") || event.actor_display_name || null,
      payload: event.payload
    }))
  };
}

export async function createReservation(client, actor, body) {
  const channel = await loadChannel(client, body.channelId || body.channelCode);
  if (body.externalCode) {
    const dup = await client.query(
      `SELECT id, public_code FROM ops.reservations
       WHERE channel_id = $1 AND external_code = $2 AND btrim(external_code) <> ''`,
      [channel.id, String(body.externalCode).trim()]
    );
    if (dup.rows[0]) {
      throw Object.assign(httpError(409, "Ya existe una reserva con ese código externo en el canal."), {
        existingId: dup.rows[0].id,
        existingCode: dup.rows[0].public_code
      });
    }
  }
  const customer = await upsertCustomer(client, body.customer || {});
  const publicCode = await nextPublicCode(client);
  const currency = String(body.currency || "USD").toUpperCase();
  if (!CURRENCIES.has(currency)) throw httpError(400, "Moneda inválida.");
  const bookingStatus = body.bookingStatus || "draft";
  if (!BOOKING_STATUSES.includes(bookingStatus)) throw httpError(400, "Estado de reserva inválido.");
  const paymentOpsStatus = body.paymentOpsStatus || "unpaid";
  if (!PAYMENT_STATUSES.includes(paymentOpsStatus)) throw httpError(400, "Estado de pago inválido.");
  const collection = normalizeCollection(body, {});
  const created = await client.query(
    `INSERT INTO ops.reservations (
        public_code, customer_id, channel_id, external_code, booking_status, payment_ops_status,
        currency, discount_amount, collected_amount, notes, is_incomplete, created_by,
        cash_to_guide, collection_notes, collection_guide_id, passenger_cash_due, collection_payee, passenger_cash_currency
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, true, $11, $12, $13, $14, $15, $16, $17)
     RETURNING *`,
    [
      publicCode,
      customer?.id || null,
      channel.id,
      normalizeOptionalText(body.externalCode),
      bookingStatus,
      paymentOpsStatus,
      currency,
      parseNonNegativeMoney(body.discountAmount, "descuento"),
      parseNonNegativeMoney(body.collectedAmount, "cobrado"),
      normalizeOptionalText(body.notes),
      actor.id,
      collection.cashToGuide,
      normalizeOptionalText(body.collectionNotes),
      collection.collectionGuideId,
      parseNonNegativeMoney(body.passengerCashDue, "importe a cobrar por el guía"),
      collection.collectionPayee,
      cashCurrency(body.passengerCashCurrency, currency)
    ]
  );
  const reservation = created.rows[0];
  const itemBodies = Array.isArray(body.items) && body.items.length ? body.items : body.activityId ? [body] : [];
  const insertedItems = [];
  for (const raw of itemBodies) {
    insertedItems.push({ row: await insertItem(client, actor, reservation, raw), raw });
  }
  for (const entry of insertedItems) {
    await applyItemGuideAssignment(client, actor, reservation.id, {
      ...entry.row,
      operation_kind: (await client.query(`SELECT operation_kind FROM ops.activities WHERE id = $1`, [entry.row.activity_id])).rows[0]?.operation_kind,
      guideAssignment: entry.raw.guideAssignment || "pending"
    }, { confirmShared: Boolean(body.confirmSharedGuide) });
  }
  await logReservationEvent(client, {
    reservationId: reservation.id,
    actorUserId: actor.id,
    eventType: "created",
    payload: { publicCode, channel: channel.code }
  });
  await refreshReservationAggregates(client, reservation.id);
  return getReservationBundle(client, reservation.id);
}

async function insertItem(client, actor, reservation, raw) {
  if (!raw.activityId) throw httpError(400, "La experiencia es obligatoria.");
  const activity = await client.query(`SELECT * FROM ops.activities WHERE id = $1`, [raw.activityId]);
  if (!activity.rows[0]) throw httpError(400, "Experiencia no encontrada.");
  const item = itemFromBody(raw, {
    currency: reservation.currency,
    pricingKind: activity.rows[0].pricing_kind
  });
  if (item.duration_minutes == null) item.duration_minutes = activity.rows[0].default_duration_minutes;
  const inserted = await client.query(
    `INSERT INTO ops.reservation_items (
        reservation_id, activity_id, language, requested_start, requested_start_is_tentative,
        tentative_range_start, tentative_range_end, duration_minutes, passenger_count, passenger_count_pending,
        adult_count, child_count, meeting_point, pickup_point, currency, pricing_kind, unit_amount,
        discount_amount, sale_amount, cost_amount, commission_amount, notes, assignment_ops_status,
        requested_date, requested_time, start_location_kind, ops_status, responsible_kind
     ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28
     ) RETURNING *`,
    [
      reservation.id,
      item.activity_id,
      item.language,
      item.requested_start,
      item.requested_start_is_tentative,
      item.tentative_range_start,
      item.tentative_range_end,
      item.duration_minutes,
      item.passenger_count,
      item.passenger_count_pending,
      item.adult_count,
      item.child_count,
      item.meeting_point,
      item.pickup_point,
      item.currency,
      item.pricing_kind,
      item.unit_amount,
      item.discount_amount,
      item.sale_amount,
      item.cost_amount,
      item.commission_amount,
      item.notes,
      item.assignment_ops_status,
      item.requested_date,
      item.requested_time,
      item.start_location_kind,
      item.ops_status,
      item.responsible_kind
    ]
  );
  await logReservationEvent(client, {
    reservationId: reservation.id,
    itemId: inserted.rows[0].id,
    actorUserId: actor.id,
    eventType: "item_added",
    payload: { activityId: item.activity_id }
  });
  return inserted.rows[0];
}

export async function updateReservation(client, actor, id, body, { financeOnly = false } = {}) {
  const current = await client.query(`SELECT * FROM ops.reservations WHERE id = $1 FOR UPDATE`, [id]);
  const reservation = current.rows[0];
  if (!reservation) throw httpError(404, "Reserva no encontrada.");
  if (body.version != null && Number(body.version) !== reservation.row_version) {
    throw httpError(409, "La reserva fue modificada por otro usuario. Recargá y reintentá.");
  }
  if (financeOnly) {
    const nextPayment = body.paymentOpsStatus || reservation.payment_ops_status;
    if (nextPayment !== reservation.payment_ops_status) {
      assertTransition("payment", reservation.payment_ops_status, nextPayment);
    }
    const collection = normalizeCollection(body, reservation);
    await client.query(
      `UPDATE ops.reservations
       SET payment_ops_status = $2, discount_amount = COALESCE($3, discount_amount),
           collected_amount = COALESCE($4, collected_amount), commission_amount = COALESCE($5, commission_amount),
           sale_amount = COALESCE($6, sale_amount), cost_amount = COALESCE($7, cost_amount),
           currency = COALESCE($8, currency),
           cash_to_guide = COALESCE($9, cash_to_guide),
           collection_payee = $10,
           collection_guide_id = $11,
           passenger_cash_due = COALESCE($12, passenger_cash_due),
           passenger_cash_currency = COALESCE($13, passenger_cash_currency),
           row_version = row_version + 1, updated_at = now()
       WHERE id = $1`,
      [
        id,
        nextPayment,
        body.discountAmount !== undefined ? parseMoney(body.discountAmount, "descuento") : null,
        body.collectedAmount !== undefined ? parseMoney(body.collectedAmount, "cobrado") : null,
        body.commissionAmount !== undefined ? parseMoney(body.commissionAmount, "comisión") : null,
        body.saleAmount !== undefined ? parseMoney(body.saleAmount, "venta") : null,
        body.costAmount !== undefined ? parseMoney(body.costAmount, "costo") : null,
        body.currency ? String(body.currency).toUpperCase() : null,
        collection.cashToGuide,
        collection.collectionPayee,
        collection.collectionGuideId,
        body.passengerCashDue !== undefined ? parseNonNegativeMoney(body.passengerCashDue, "importe a cobrar por el guía") : null,
        body.passengerCashCurrency !== undefined ? cashCurrency(body.passengerCashCurrency, reservation.currency) : null
      ]
    );
    await logReservationEvent(client, {
      reservationId: id,
      actorUserId: actor.id,
      eventType: "payment_updated",
      payload: { paymentOpsStatus: nextPayment }
    });
    return getReservationBundle(client, id);
  }

  if (body.bookingStatus && body.bookingStatus !== reservation.booking_status) {
    assertTransition("booking", reservation.booking_status, body.bookingStatus);
  }
  if (body.paymentOpsStatus && body.paymentOpsStatus !== reservation.payment_ops_status) {
    assertTransition("payment", reservation.payment_ops_status, body.paymentOpsStatus);
  }
  if (body.assignmentOpsStatus && body.assignmentOpsStatus !== reservation.assignment_ops_status) {
    if (!ASSIGNMENT_STATUSES.includes(body.assignmentOpsStatus)) throw httpError(400, "Estado de asignación inválido.");
    assertTransition("assignment", reservation.assignment_ops_status, body.assignmentOpsStatus);
  }
  let customerId = reservation.customer_id;
  if (body.customer) {
    const customer = await upsertCustomer(client, { ...body.customer, id: body.customer.id || reservation.customer_id });
    customerId = customer?.id || customerId;
  }
  if (body.externalCode !== undefined && body.externalCode) {
    const dup = await client.query(
      `SELECT id, public_code FROM ops.reservations
       WHERE channel_id = $1 AND external_code = $2 AND id <> $3 AND btrim(external_code) <> ''`,
      [reservation.channel_id, String(body.externalCode).trim(), id]
    );
    if (dup.rows[0]) {
      throw Object.assign(httpError(409, "Ya existe una reserva con ese código externo en el canal."), {
        existingId: dup.rows[0].id,
        existingCode: dup.rows[0].public_code
      });
    }
  }
  const collection = normalizeCollection(body, reservation);
  const nextBooking = body.bookingStatus || reservation.booking_status;
  const cancelledAt =
    nextBooking === "cancelled" ? reservation.cancelled_at || new Date().toISOString() : nextBooking === "cancelled" ? reservation.cancelled_at : null;
  const cancelTs = nextBooking === "cancelled" ? new Date().toISOString() : nextBooking !== "cancelled" ? null : reservation.cancelled_at;
  await client.query(
    `UPDATE ops.reservations
     SET customer_id = $2, external_code = COALESCE($3, external_code), booking_status = $4,
         payment_ops_status = $5, assignment_ops_status = COALESCE($6, assignment_ops_status),
         currency = COALESCE($7, currency), discount_amount = COALESCE($8, discount_amount),
         collected_amount = COALESCE($9, collected_amount), notes = COALESCE($10, notes),
         cancelled_at = $11,
         cash_to_guide = COALESCE($12, cash_to_guide),
         collection_notes = COALESCE($13, collection_notes),
         collection_guide_id = $14,
         passenger_cash_due = COALESCE($15, passenger_cash_due),
         collection_payee = $16,
         passenger_cash_currency = COALESCE($17, passenger_cash_currency),
         row_version = row_version + 1, updated_at = now()
     WHERE id = $1`,
    [
      id,
      customerId,
      body.externalCode !== undefined ? normalizeOptionalText(body.externalCode) : null,
      nextBooking,
      body.paymentOpsStatus || reservation.payment_ops_status,
      body.assignmentOpsStatus || null,
      body.currency ? String(body.currency).toUpperCase() : null,
      body.discountAmount !== undefined ? parseNonNegativeMoney(body.discountAmount, "descuento") : null,
      body.collectedAmount !== undefined ? parseNonNegativeMoney(body.collectedAmount, "cobrado") : null,
      body.notes !== undefined ? normalizeOptionalText(body.notes) : null,
      nextBooking === "cancelled" ? cancelTs : nextBooking === reservation.booking_status ? reservation.cancelled_at : null,
      collection.cashToGuide,
      body.collectionNotes !== undefined ? normalizeOptionalText(body.collectionNotes) : null,
      collection.collectionGuideId,
      body.passengerCashDue !== undefined ? parseNonNegativeMoney(body.passengerCashDue, "importe a cobrar por el guía") : null,
      collection.collectionPayee,
      body.passengerCashCurrency !== undefined ? cashCurrency(body.passengerCashCurrency, reservation.currency) : null
    ]
  );
  await logReservationEvent(client, {
    reservationId: id,
    actorUserId: actor.id,
    eventType: nextBooking === "cancelled" && reservation.booking_status !== "cancelled" ? "cancelled" : "updated",
    payload: { bookingStatus: nextBooking, paymentOpsStatus: body.paymentOpsStatus || reservation.payment_ops_status }
  });
  await refreshReservationAggregates(client, id);
  return getReservationBundle(client, id);
}

export async function addItem(client, actor, reservationId, body) {
  const current = await client.query(`SELECT * FROM ops.reservations WHERE id = $1 FOR UPDATE`, [reservationId]);
  if (!current.rows[0]) throw httpError(404, "Reserva no encontrada.");
  if (current.rows[0].booking_status === "cancelled") throw httpError(409, "La reserva está cancelada.");
  const inserted = await insertItem(client, actor, current.rows[0], body);
  await applyItemGuideAssignment(
    client,
    actor,
    reservationId,
    {
      ...inserted,
      operation_kind: (await client.query(`SELECT operation_kind FROM ops.activities WHERE id = $1`, [inserted.activity_id]))
        .rows[0]?.operation_kind,
      guideAssignment: body.guideAssignment || "pending"
    },
    { confirmShared: Boolean(body.confirmSharedGuide) }
  );
  await client.query(`UPDATE ops.reservations SET row_version = row_version + 1, updated_at = now() WHERE id = $1`, [
    reservationId
  ]);
  await refreshReservationAggregates(client, reservationId);
  return getReservationBundle(client, reservationId);
}

export async function updateItem(client, actor, reservationId, itemId, body) {
  const itemRes = await client.query(
    `SELECT * FROM ops.reservation_items WHERE id = $1 AND reservation_id = $2 FOR UPDATE`,
    [itemId, reservationId]
  );
  const existing = itemRes.rows[0];
  if (!existing) throw httpError(404, "Experiencia no encontrada.");
  if (body.version != null && Number(body.version) !== existing.row_version) {
    throw httpError(409, "La experiencia fue modificada por otro usuario.");
  }
  const merged = itemFromBody(
    {
      activityId: body.activityId || existing.activity_id,
      language: body.language !== undefined ? body.language : existing.language,
      requestedStart: body.requestedStart !== undefined ? body.requestedStart : existing.requested_start,
      requestedDate: body.requestedDate !== undefined ? body.requestedDate : existing.requested_date,
      requestedTime: body.requestedTime !== undefined ? body.requestedTime : existing.requested_time,
      requestedStartIsTentative:
        body.requestedStartIsTentative !== undefined ? body.requestedStartIsTentative : existing.requested_start_is_tentative,
      tentativeRangeStart: body.tentativeRangeStart !== undefined ? body.tentativeRangeStart : existing.tentative_range_start,
      tentativeRangeEnd: body.tentativeRangeEnd !== undefined ? body.tentativeRangeEnd : existing.tentative_range_end,
      durationMinutes: body.durationMinutes !== undefined ? body.durationMinutes : existing.duration_minutes,
      adultCount: body.adultCount !== undefined ? body.adultCount : existing.adult_count,
      childCount: body.childCount !== undefined ? body.childCount : existing.child_count,
      passengerCount: body.passengerCount !== undefined ? body.passengerCount : existing.passenger_count,
      meetingPoint: body.meetingPoint !== undefined ? body.meetingPoint : existing.meeting_point,
      pickupPoint: body.pickupPoint !== undefined ? body.pickupPoint : existing.pickup_point,
      startLocationKind: body.startLocationKind !== undefined ? body.startLocationKind : existing.start_location_kind,
      currency: body.currency || existing.currency,
      pricingKind: body.pricingKind !== undefined ? body.pricingKind : existing.pricing_kind,
      unitAmount: body.unitAmount !== undefined ? body.unitAmount : existing.unit_amount,
      discountAmount: body.discountAmount !== undefined ? body.discountAmount : existing.discount_amount,
      saleAmount: body.saleAmount !== undefined ? body.saleAmount : existing.sale_amount,
      costAmount: body.costAmount !== undefined ? body.costAmount : existing.cost_amount,
      commissionAmount: body.commissionAmount !== undefined ? body.commissionAmount : existing.commission_amount,
      notes: body.notes !== undefined ? body.notes : existing.notes,
      assignmentOpsStatus: body.assignmentOpsStatus || existing.assignment_ops_status,
      guideAssignment: body.guideAssignment,
      opsStatus: body.opsStatus !== undefined ? body.opsStatus : existing.ops_status
    },
    {
      pickupPoint: existing.pickup_point,
      meetingPoint: existing.meeting_point,
      startLocationKind: existing.start_location_kind,
      opsStatus: existing.ops_status,
      pricingKind: existing.pricing_kind
    }
  );
  if (body.guideAssignment === undefined) merged.responsible_kind = existing.responsible_kind;
  if (body.assignmentOpsStatus && body.assignmentOpsStatus !== existing.assignment_ops_status) {
    assertTransition("assignment", existing.assignment_ops_status, body.assignmentOpsStatus);
  }
  if (existing.departure_id && (body.requestedStart || body.language || body.activityId || body.adultCount != null || body.childCount != null)) {
    await assertDepartureCompatible(client, {
      item: { ...existing, ...merged, activity_id: merged.activity_id },
      departureId: existing.departure_id,
      exceptItemId: existing.id
    });
  }
  const eventType =
    body.requestedStart && String(body.requestedStart) !== String(existing.requested_start) ? "rescheduled" : "item_updated";
  await client.query(
    `UPDATE ops.reservation_items SET
        activity_id = $3, language = $4, requested_start = $5, requested_start_is_tentative = $6,
        tentative_range_start = $7, tentative_range_end = $8, duration_minutes = $9,
        passenger_count = $10, passenger_count_pending = $11, adult_count = $12, child_count = $13,
        meeting_point = $14, pickup_point = $15, currency = $16, pricing_kind = $17, unit_amount = $18,
        discount_amount = $19, sale_amount = $20, cost_amount = $21, commission_amount = $22, notes = $23,
        assignment_ops_status = $24, requested_date = $25, requested_time = $26,
        start_location_kind = $27, ops_status = $28, responsible_kind = $29,
        row_version = row_version + 1, updated_at = now()
     WHERE id = $1 AND reservation_id = $2`,
    [
      itemId,
      reservationId,
      merged.activity_id,
      merged.language,
      merged.requested_start,
      merged.requested_start_is_tentative,
      merged.tentative_range_start,
      merged.tentative_range_end,
      merged.duration_minutes,
      merged.passenger_count,
      merged.passenger_count_pending,
      merged.adult_count,
      merged.child_count,
      merged.meeting_point,
      merged.pickup_point,
      merged.currency,
      merged.pricing_kind,
      merged.unit_amount,
      merged.discount_amount,
      merged.sale_amount,
      merged.cost_amount,
      merged.commission_amount,
      merged.notes,
      merged.assignment_ops_status,
      merged.requested_date,
      merged.requested_time,
      merged.start_location_kind,
      merged.ops_status,
      merged.responsible_kind
    ]
  );
  await logReservationEvent(client, {
    reservationId,
    itemId,
    actorUserId: actor.id,
    eventType,
    payload: { assignmentOpsStatus: merged.assignment_ops_status }
  });
  if (body.guideAssignment) {
    const kind = await client.query(`SELECT operation_kind FROM ops.activities WHERE id = $1`, [merged.activity_id]);
    const latest = await client.query(`SELECT * FROM ops.reservation_items WHERE id = $1`, [itemId]);
    await applyItemGuideAssignment(
      client,
      actor,
      reservationId,
      { ...latest.rows[0], operation_kind: kind.rows[0]?.operation_kind, guideAssignment: body.guideAssignment },
      { confirmShared: Boolean(body.confirmSharedGuide) }
    );
  }
  await client.query(`UPDATE ops.reservations SET row_version = row_version + 1, updated_at = now() WHERE id = $1`, [
    reservationId
  ]);
  await refreshReservationAggregates(client, reservationId);
  return getReservationBundle(client, reservationId);
}

export async function cancelItem(client, actor, reservationId, itemId) {
  const before = await client.query(
    `SELECT * FROM ops.reservation_items WHERE id = $1 AND reservation_id = $2 AND cancelled_at IS NULL FOR UPDATE`,
    [itemId, reservationId]
  );
  if (!before.rows[0]) throw httpError(404, "Experiencia no encontrada o ya cancelada.");
  const fromStatus = before.rows[0].ops_status || "pending_confirmation";
  const itemRes = await client.query(
    `UPDATE ops.reservation_items
     SET cancelled_at = now(), assignment_ops_status = 'cancelled', ops_status = 'cancelled',
         row_version = row_version + 1, updated_at = now()
     WHERE id = $1 AND reservation_id = $2 AND cancelled_at IS NULL
     RETURNING *`,
    [itemId, reservationId]
  );
  await logReservationEvent(client, {
    reservationId,
    itemId,
    actorUserId: actor.id,
    eventType: "ops_status_changed",
    payload: { from: fromStatus, to: "cancelled" }
  });
  await logReservationEvent(client, {
    reservationId,
    itemId,
    actorUserId: actor.id,
    eventType: "item_cancelled",
    payload: { from: fromStatus, to: "cancelled" }
  });
  await client.query(`UPDATE ops.reservations SET row_version = row_version + 1, updated_at = now() WHERE id = $1`, [
    reservationId
  ]);
  await refreshReservationAggregates(client, reservationId);
  return getReservationBundle(client, reservationId);
}

export async function cancelReservation(client, actor, id) {
  const current = await client.query(`SELECT * FROM ops.reservations WHERE id = $1 FOR UPDATE`, [id]);
  if (!current.rows[0]) throw httpError(404, "Reserva no encontrada.");
  assertTransition("booking", current.rows[0].booking_status, "cancelled");
  await client.query(
    `UPDATE ops.reservations
     SET booking_status = 'cancelled', cancelled_at = now(), row_version = row_version + 1, updated_at = now()
     WHERE id = $1`,
    [id]
  );
  await client.query(
    `UPDATE ops.reservation_items
     SET cancelled_at = COALESCE(cancelled_at, now()), assignment_ops_status = 'cancelled',
         ops_status = 'cancelled', updated_at = now()
     WHERE reservation_id = $1 AND cancelled_at IS NULL`,
    [id]
  );
  await logReservationEvent(client, {
    reservationId: id,
    actorUserId: actor.id,
    eventType: "cancelled",
    payload: {}
  });
  return getReservationBundle(client, id);
}

export async function createDeparture(client, body) {
  if (!body.activityId) throw httpError(400, "La actividad es obligatoria.");
  const language = body.language ? String(body.language) : null;
  if (language && !LANGS.has(language)) throw httpError(400, "Idioma inválido.");
  const created = await client.query(
    `INSERT INTO ops.departures (
        activity_id, language, starts_at, starts_at_is_tentative, duration_minutes, meeting_point, capacity, status, notes_ops, currency, requires_guide
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     RETURNING *`,
    [
      body.activityId,
      language,
      optionalDateTime(body.startsAt, "inicio"),
      Boolean(body.startsAtIsTentative) || !body.startsAt,
      optionalInt(body.durationMinutes, "duración"),
      normalizeOptionalText(body.meetingPoint),
      optionalInt(body.capacity, "cupo"),
      body.status || "scheduled",
      normalizeOptionalText(body.notesOps),
      String(body.currency || "USD").toUpperCase(),
      body.requiresGuide !== false
    ]
  );
  if (body.providerId) {
    await client.query(
      `INSERT INTO ops.departure_providers (departure_id, provider_id, cost_amount, currency, notes)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        created.rows[0].id,
        body.providerId,
        parseMoney(body.providerCost, "costo proveedor"),
        String(body.currency || "USD").toUpperCase(),
        normalizeOptionalText(body.providerNotes)
      ]
    );
  }
  return created.rows[0];
}

export async function linkItemToDeparture(client, actor, reservationId, itemId, { departureId, create } = {}) {
  const itemRes = await client.query(
    `SELECT * FROM ops.reservation_items WHERE id = $1 AND reservation_id = $2 FOR UPDATE`,
    [itemId, reservationId]
  );
  const item = itemRes.rows[0];
  if (!item) throw httpError(404, "Experiencia no encontrada.");
  if (item.cancelled_at) throw httpError(409, "La experiencia está cancelada.");
  let targetId = departureId;
  if (create) {
    const dep = await createDeparture(client, {
      activityId: item.activity_id,
      language: item.language,
      startsAt: item.requested_start,
      startsAtIsTentative: item.requested_start_is_tentative,
      durationMinutes: item.duration_minutes,
      meetingPoint: item.meeting_point,
      capacity: create.capacity,
      currency: item.currency,
      providerId: create.providerId,
      providerCost: create.providerCost
    });
    targetId = dep.id;
  }
  if (!targetId) throw httpError(400, "Indicá una salida existente o pedí crear una.");
  await assertDepartureCompatible(client, { item, departureId: targetId, exceptItemId: item.id });
  await client.query(
    `UPDATE ops.reservation_items
     SET departure_id = $2, assignment_ops_status = 'assigned', row_version = row_version + 1, updated_at = now()
     WHERE id = $1`,
    [item.id, targetId]
  );
  await logReservationEvent(client, {
    reservationId,
    itemId: item.id,
    actorUserId: actor.id,
    eventType: "departure_linked",
    payload: { departureId: targetId }
  });
  await refreshReservationAggregates(client, reservationId);
  return getReservationBundle(client, reservationId);
}

export async function unlinkItemDeparture(client, actor, reservationId, itemId) {
  const itemRes = await client.query(
    `UPDATE ops.reservation_items
     SET departure_id = NULL, assignment_ops_status = 'unassigned', row_version = row_version + 1, updated_at = now()
     WHERE id = $1 AND reservation_id = $2
     RETURNING *`,
    [itemId, reservationId]
  );
  if (!itemRes.rows[0]) throw httpError(404, "Experiencia no encontrada.");
  await logReservationEvent(client, {
    reservationId,
    itemId,
    actorUserId: actor.id,
    eventType: "departure_unlinked",
    payload: {}
  });
  await refreshReservationAggregates(client, reservationId);
  return getReservationBundle(client, reservationId);
}

export async function listReservations(client, query) {
  const page = Math.max(1, Number(query.page) || 1);
  const pageSize = Math.min(100, Math.max(10, Number(query.pageSize) || 20));
  const offset = (page - 1) * pageSize;
  const sortMap = {
    updatedAt: "r.updated_at",
    createdAt: "r.created_at",
    publicCode: "r.public_code",
    bookingStatus: "r.booking_status",
    customerName: "COALESCE(c.full_name, c.last_name, c.first_name)"
  };
  const sortCol = sortMap[query.sort] || "r.updated_at";
  const dir = String(query.order || "desc").toLowerCase() === "asc" ? "ASC" : "DESC";
  const clauses = [];
  const params = [];
  const add = (sql, value) => {
    params.push(value);
    clauses.push(sql.replace("?", `$${params.length}`));
  };
  if (query.q) {
    params.push(`%${String(query.q).trim()}%`);
    clauses.push(
      `(r.public_code ILIKE $${params.length} OR COALESCE(r.external_code,'') ILIKE $${params.length}
        OR COALESCE(c.full_name,'') ILIKE $${params.length} OR COALESCE(c.email,'') ILIKE $${params.length}
        OR COALESCE(c.phone,'') ILIKE $${params.length})`
    );
  }
  if (query.channel) {
    params.push(query.channel);
    clauses.push(`(ch.code = $${params.length} OR r.channel_id::text = $${params.length})`);
  }
  if (query.bookingStatus) add(`r.booking_status = ?`, query.bookingStatus);
  if (query.paymentStatus) add(`r.payment_ops_status = ?`, query.paymentStatus);
  if (query.assignmentStatus) add(`r.assignment_ops_status = ?`, query.assignmentStatus);
  if (query.incomplete === "1" || query.incomplete === "true") clauses.push(`r.is_incomplete = true`);
  if (query.pendingConfirmation === "1") clauses.push(`r.booking_status = 'pending_confirmation'`);
  if (query.unassigned === "1") clauses.push(`r.assignment_ops_status IN ('unassigned', 'pending')`);
  if (query.activityId) {
    params.push(query.activityId);
    clauses.push(`EXISTS (SELECT 1 FROM ops.reservation_items i WHERE i.reservation_id = r.id AND i.activity_id = $${params.length})`);
  }
  if (query.language) {
    params.push(query.language);
    clauses.push(`EXISTS (SELECT 1 FROM ops.reservation_items i WHERE i.reservation_id = r.id AND i.language = $${params.length})`);
  }
  if (query.from) {
    params.push(query.from);
    clauses.push(
      `EXISTS (SELECT 1 FROM ops.reservation_items i WHERE i.reservation_id = r.id AND (i.requested_start >= $${params.length}::timestamptz OR i.tentative_range_start >= $${params.length}::date))`
    );
  }
  if (query.to) {
    params.push(query.to);
    clauses.push(
      `EXISTS (SELECT 1 FROM ops.reservation_items i WHERE i.reservation_id = r.id AND (i.requested_start <= $${params.length}::timestamptz OR i.tentative_range_end <= $${params.length}::date))`
    );
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const count = await client.query(
    `SELECT count(*)::int AS n
     FROM ops.reservations r
     LEFT JOIN ops.customers c ON c.id = r.customer_id
     JOIN ops.channels ch ON ch.id = r.channel_id
     ${where}`,
    params
  );
  const list = await client.query(
    `SELECT r.id, r.public_code, r.external_code, r.booking_status, r.payment_ops_status, r.assignment_ops_status,
            r.currency, r.sale_amount, r.collected_amount, r.is_incomplete, r.updated_at, r.created_at, r.row_version,
            c.full_name AS customer_full_name, c.first_name AS customer_first_name, c.last_name AS customer_last_name,
            ch.code AS channel_code, ch.name AS channel_name,
            (SELECT count(*) FROM ops.reservation_items i WHERE i.reservation_id = r.id AND i.cancelled_at IS NULL) AS item_count,
            item.activity_name,
            item.language,
            item.requested_date,
            item.requested_time,
            item.requested_start,
            item.passenger_count,
            item.assignee_name
     FROM ops.reservations r
     LEFT JOIN ops.customers c ON c.id = r.customer_id
     JOIN ops.channels ch ON ch.id = r.channel_id
     LEFT JOIN LATERAL (
       SELECT a.name AS activity_name,
              i.language,
              i.requested_date,
              i.requested_time,
              i.requested_start,
              CASE
                WHEN i.adult_count IS NULL AND i.child_count IS NULL THEN NULL
                ELSE COALESCE(i.adult_count, 0) + COALESCE(i.child_count, 0)
              END AS passenger_count,
              CASE
                WHEN lead.display_name IS NOT NULL THEN split_part(lead.display_name, ' ', 1)
                WHEN prov.provider_name IS NOT NULL THEN prov.provider_name
                WHEN i.responsible_kind = 'none' THEN 'Sin responsable'
                WHEN d.requires_guide IS FALSE THEN 'Proveedor'
                ELSE NULL
              END AS assignee_name
       FROM ops.reservation_items i
       JOIN ops.activities a ON a.id = i.activity_id
       LEFT JOIN ops.departures d ON d.id = i.departure_id
       LEFT JOIN LATERAL (
         SELECT g.display_name
         FROM ops.departure_assignments da
         JOIN ops.guides g ON g.id = da.guide_id
         WHERE da.departure_id = i.departure_id
           AND da.superseded_at IS NULL
           AND da.assignment_role = 'lead'
           AND da.assignment_status IN ('proposed', 'accepted')
         LIMIT 1
       ) lead ON true
       LEFT JOIN LATERAL (
         SELECT p.name AS provider_name
         FROM ops.departure_providers dp
         JOIN ops.providers p ON p.id = dp.provider_id
         WHERE dp.departure_id = i.departure_id
         LIMIT 1
       ) prov ON true
       WHERE i.reservation_id = r.id AND i.cancelled_at IS NULL
       ORDER BY i.created_at
       LIMIT 1
     ) item ON true
     ${where}
     ORDER BY ${sortCol} ${dir}
     LIMIT ${pageSize} OFFSET ${offset}`,
    params
  );
  return { items: list.rows, total: count.rows[0].n, page, pageSize };
}

export async function listActiveGuides(client) {
  const result = await client.query(
    `SELECT id, display_name FROM ops.guides WHERE is_active = true ORDER BY display_name`
  );
  return result.rows.map((row) => ({
    id: row.id,
    name: String(row.display_name).split(/\s+/)[0] || row.display_name,
    kind: "guide"
  }));
}

export async function listActiveProviders(client) {
  const result = await client.query(`SELECT id, name FROM ops.providers WHERE is_active = true ORDER BY name`);
  return result.rows.map((row) => ({ id: row.id, name: row.name, kind: "provider" }));
}

function guideCollectionInstruction(reservation, guideId) {
  const paid = reservation.payment_ops_status === "paid" || reservation.payment_ops_status === "invoiced";
  if (paid) {
    return { kind: "none", message: "No debes cobrar al pasajero", amount: null, currency: null };
  }
  const assignedToThisGuide =
    reservation.collection_payee === "guide" &&
    reservation.collection_guide_id &&
    String(reservation.collection_guide_id) === String(guideId);
  if (!assignedToThisGuide) {
    return { kind: "none", message: null, amount: null, currency: null };
  }
  if (reservation.passenger_cash_due == null) {
    return {
      kind: "undefined",
      message: "Coordiná con Administración el importe a cobrar.",
      amount: null,
      currency: null
    };
  }
  const currency = reservation.passenger_cash_currency || reservation.currency || "USD";
  return {
    kind: "charge",
    message: `Importe a cobrar al pasajero: ${currency} ${reservation.passenger_cash_due}`,
    amount: reservation.passenger_cash_due,
    currency
  };
}

function toGuideAssignmentDto(row, guideId) {
  const ops = derivedOpsStatus(row);
  return {
    itemId: row.id,
    reservationId: row.reservation_id,
    publicCode: row.public_code,
    customerFirstName: row.customer_first_name || null,
    activityId: row.activity_id,
    activitySlug: row.activity_slug,
    activityName: row.activity_name,
    language: row.language,
    requestedStart: row.requested_start,
    requestedDate: row.requested_date ? String(row.requested_date).slice(0, 10) : null,
    requestedTime: row.requested_time ? String(row.requested_time).slice(0, 5) : null,
    durationMinutes: row.duration_minutes,
    passengerCount:
      row.adult_count != null || row.child_count != null
        ? (row.adult_count || 0) + (row.child_count || 0)
        : row.passenger_count,
    startLocationKind: row.start_location_kind || "unset",
    meetingPoint: row.start_location_kind === "meeting" ? MEETING_POINT_LABEL : null,
    pickupPoint: row.start_location_kind === "pickup" ? row.pickup_point : null,
    opsStatus: ops,
    opsStatusLabel: ITEM_OPS_LABELS[ops] || ops,
    opsStatusColor: ITEM_OPS_COLORS[ops] || null,
    storedOpsStatus: row.ops_status,
    departureId: row.departure_id,
    notice: row.notice_message
      ? { activityId: row.activity_id, activitySlug: row.activity_slug, message: row.notice_message }
      : null,
    collection: guideCollectionInstruction(row, guideId)
  };
}

export async function listGuideAssignments(client, user) {
  const guide = await client.query(`SELECT id, display_name, is_active FROM ops.guides WHERE user_id = $1 LIMIT 1`, [
    user.id
  ]);
  if (!guide.rows[0]) return { guide: null, items: [], notices: [] };
  const guideId = guide.rows[0].id;
  const result = await client.query(
    `SELECT i.id, i.reservation_id, i.activity_id, i.language, i.requested_start, i.requested_date, i.requested_time,
            i.duration_minutes, i.start_location_kind, i.meeting_point, i.pickup_point, i.ops_status,
            i.adult_count, i.child_count, i.passenger_count, i.departure_id, i.cancelled_at,
            a.slug AS activity_slug, a.name AS activity_name,
            r.public_code, r.payment_ops_status, r.collection_payee, r.collection_guide_id,
            r.passenger_cash_due, r.passenger_cash_currency, r.currency,
            c.first_name AS customer_first_name,
            n.message AS notice_message
     FROM ops.reservation_items i
     JOIN ops.reservations r ON r.id = i.reservation_id
     JOIN ops.activities a ON a.id = i.activity_id
     LEFT JOIN ops.customers c ON c.id = r.customer_id
     LEFT JOIN ops.activity_ops_notices n ON n.activity_id = i.activity_id AND n.is_active = true
     JOIN ops.departure_assignments da
       ON da.departure_id = i.departure_id
      AND da.superseded_at IS NULL
      AND da.assignment_role = 'lead'
      AND da.assignment_status IN ('proposed', 'accepted')
      AND da.guide_id = $1
     WHERE i.cancelled_at IS NULL
     ORDER BY i.requested_start NULLS LAST, i.created_at`,
    [guideId]
  );
  const items = result.rows.map((row) => toGuideAssignmentDto(row, guideId));
  const seenNotice = new Set();
  const notices = [];
  for (const row of result.rows) {
    if (!row.notice_message) continue;
    const key = `${row.activity_id}:${row.departure_id || row.id}`;
    if (seenNotice.has(key)) continue;
    seenNotice.add(key);
    notices.push({
      activityId: row.activity_id,
      activitySlug: row.activity_slug,
      activityName: row.activity_name,
      departureId: row.departure_id,
      message: row.notice_message
    });
  }
  return {
    guide: { id: guide.rows[0].id, displayName: String(guide.rows[0].display_name).split(/\s+/)[0], isActive: guide.rows[0].is_active },
    items,
    notices
  };
}

export async function updateItemOpsStatus(client, actor, reservationId, itemId, opsStatus, { asGuideId = null } = {}) {
  if (!ITEM_OPS_STATUSES.includes(opsStatus)) throw httpError(400, "Estado operativo inválido.");
  const itemRes = await client.query(
    `SELECT * FROM ops.reservation_items WHERE id = $1 AND reservation_id = $2 FOR UPDATE`,
    [itemId, reservationId]
  );
  const existing = itemRes.rows[0];
  if (!existing) throw httpError(404, "Experiencia no encontrada.");
  if (asGuideId) {
    const lead = await client.query(
      `SELECT guide_id FROM ops.departure_assignments
       WHERE departure_id = $1 AND superseded_at IS NULL AND assignment_role = 'lead'
         AND assignment_status IN ('proposed', 'accepted')
       LIMIT 1`,
      [existing.departure_id]
    );
    if (!lead.rows[0] || String(lead.rows[0].guide_id) !== String(asGuideId)) {
      throw httpError(403, "No autorizado.");
    }
    if (!GUIDE_OPS_STATUSES.includes(opsStatus)) throw httpError(403, "El guía solo puede marcar Realizada o No show.");
  }
  const from = existing.ops_status || "pending_confirmation";
  assertTransition("ops", from, opsStatus);
  await client.query(
    `UPDATE ops.reservation_items
     SET ops_status = $3,
         cancelled_at = CASE WHEN $3 = 'cancelled' THEN COALESCE(cancelled_at, now())
                             WHEN $3 <> 'cancelled' AND cancelled_at IS NOT NULL THEN NULL
                             ELSE cancelled_at END,
         assignment_ops_status = CASE WHEN $3 = 'cancelled' THEN 'cancelled' ELSE assignment_ops_status END,
         row_version = row_version + 1, updated_at = now()
     WHERE id = $1 AND reservation_id = $2`,
    [itemId, reservationId, opsStatus]
  );
  await logReservationEvent(client, {
    reservationId,
    itemId,
    actorUserId: actor.id,
    eventType: "ops_status_changed",
    payload: { from, to: opsStatus }
  });
  await client.query(`UPDATE ops.reservations SET row_version = row_version + 1, updated_at = now() WHERE id = $1`, [
    reservationId
  ]);
  return getReservationBundle(client, reservationId);
}

export const OPS_TIMEZONE = "America/Montevideo";

export function ymdInOpsTz(value = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: OPS_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(value instanceof Date ? value : new Date(value));
}

export function addYmd(ymd, days) {
  const [year, month, day] = String(ymd).split("-").map(Number);
  const dt = new Date(Date.UTC(year, month - 1, day + Number(days || 0)));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

function localDateForItem(row) {
  if (row.requested_start) return ymdInOpsTz(row.requested_start);
  return toYmd(row.requested_date);
}

function localTimeForItem(row) {
  const start = row.departure_starts_at || row.requested_start;
  if (start) {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: OPS_TIMEZONE,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).format(new Date(start));
  }
  const hm = toHm(row.requested_time);
  return hm || null;
}

function lacksResponsible(row) {
  if (row.responsible_kind === "none") return false;
  if (row.assigned_guide_id) return false;
  if (row.assigned_provider_id) return false;
  return true;
}

function mapAgendaRow(row) {
  const cancelled = Boolean(row.cancelled_at) || row.ops_status === "cancelled" ||
    row.booking_status === "cancelled" || row.departure_status === "cancelled";
  const ops = cancelled ? "cancelled" : derivedOpsStatus({
    ...row,
    requested_start: row.departure_starts_at || row.requested_start
  });
  const assignedGuideName = row.assigned_guide_name ? String(row.assigned_guide_name).split(/\s+/)[0] : null;
  let responsibleLabel = "Sin responsable";
  const responsibleKey = row.assigned_guide_id ? `guide:${row.assigned_guide_id}`
    : row.assigned_provider_id ? `provider:${row.assigned_provider_id}`
    : row.responsible_kind === "none" ? "none" : "pending";
  if (assignedGuideName) responsibleLabel = assignedGuideName;
  else if (row.assigned_provider_name) responsibleLabel = row.assigned_provider_name;
  else if (row.responsible_kind === "none") responsibleLabel = "No requiere responsable";
  return {
    itemId: row.id,
    reservationId: row.reservation_id,
    publicCode: row.public_code,
    customerName: [row.customer_first_name, row.customer_last_name].filter(Boolean).join(" ") || null,
    activityName: row.activity_name,
    activitySlug: row.activity_slug,
    requestedStart: row.requested_start,
    requestedDate: row.departure_starts_at ? ymdInOpsTz(row.departure_starts_at) : localDateForItem(row),
    localTime: localTimeForItem(row),
    durationMinutes: row.duration_minutes,
    language: row.departure_language || row.language || null,
    passengerCount: paxFromItem(row),
    opsStatus: ops,
    opsStatusLabel: ITEM_OPS_LABELS[ops] || ops,
    opsStatusColor: ITEM_OPS_COLORS[ops] || null,
    paymentOpsStatus: row.payment_ops_status,
    bookingStatus: row.booking_status,
    responsibleKind: row.responsible_kind,
    assignedGuideName,
    assignedProviderName: row.assigned_provider_name || null,
    responsibleLabel,
    responsibleKey,
    responsibleFilterLabel: row.assigned_guide_name || responsibleLabel,
    departureId: row.departure_id || null,
    slotKey: row.departure_id || row.id,
    cancelled,
    needsResponsible: !cancelled && lacksResponsible(row)
  };
}

export function groupAgendaItems(items) {
  const slots = new Map();
  for (const item of items) {
    const key = `${item.requestedDate}:${item.slotKey}`;
    const list = slots.get(key) || [];
    list.push(item);
    slots.set(key, list);
  }
  return sortBoardItems([...slots.values()].map((group) => {
    const active = group.filter((item) => !item.cancelled);
    const members = active.length ? active : group;
    const first = members[0];
    const knownPax = members.map((item) => item.passengerCount).filter((pax) => pax != null);
    const mixed = members.some((item) => item.opsStatus !== first.opsStatus);
    const responsible = members.find((item) => item.assignedGuideName || item.assignedProviderName) ||
      members.find((item) => item.needsResponsible) || first;
    return {
      ...first,
      localTime: members.find((item) => item.localTime)?.localTime || null,
      passengerCount: knownPax.length ? knownPax.reduce((sum, pax) => sum + Number(pax), 0) : null,
      language: members.every((item) => item.language === first.language) ? first.language : "mixed",
      responsibleLabel: responsible.responsibleLabel,
      responsibleKey: responsible.responsibleKey,
      responsibleFilterLabel: responsible.responsibleFilterLabel,
      needsResponsible: members.some((item) => item.needsResponsible),
      opsStatus: mixed ? "mixed" : first.opsStatus,
      opsStatusLabel: mixed ? "Estados mixtos" : first.opsStatusLabel,
      opsStatusColor: mixed ? null : first.opsStatusColor,
      reservations: members.map(({ reservationId, itemId, publicCode, customerName }) => ({
        reservationId, itemId, publicCode, customerName
      }))
    };
  }));
}

function summarizeBoardDay(activities) {
  return {
    experiences: activities.length,
    passengers: activities.reduce((sum, item) => sum + Number(item.passengerCount || 0), 0),
    completed: activities.filter((item) => item.opsStatus === "completed").length,
    withoutResponsible: activities.filter((item) => item.needsResponsible).length
  };
}

function sortBoardItems(items) {
  return [...items].sort((a, b) => {
    if (a.requestedDate !== b.requestedDate) return (a.requestedDate || "").localeCompare(b.requestedDate || "");
    if (Boolean(a.localTime) !== Boolean(b.localTime)) return a.localTime ? -1 : 1;
    if (a.localTime && b.localTime && a.localTime !== b.localTime) return a.localTime.localeCompare(b.localTime);
    return String(a.activityName || "").localeCompare(String(b.activityName || ""), "es");
  });
}

function validateAgendaDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      value.startsWith("0000") || addYmd(value, 0) !== value) {
    throw httpError(400, "Ingresá una fecha válida.");
  }
  return value;
}

export async function listAgendaItems(client, query = {}) {
  const params = [];
  const clauses = ["true"];
  const localDate = `COALESCE((COALESCE(d.starts_at, i.requested_start) AT TIME ZONE '${OPS_TIMEZONE}')::date, i.requested_date)`;
  for (const [key, comparison] of [["from", ">="], ["to", "<="]]) {
    if (query[key] === undefined) continue;
    params.push(validateAgendaDate(query[key]));
    clauses.push(`${localDate} ${comparison} $${params.length}::date`);
  }
  const bounded = query.from != null && query.to != null && params[0] <= params[1] &&
    addYmd(params[0], 31) >= params[1];
  const result = await client.query(
    `SELECT i.*, a.slug AS activity_slug, a.name AS activity_name,
            r.public_code, r.payment_ops_status, r.booking_status,
            d.starts_at AS departure_starts_at, d.status AS departure_status, d.language AS departure_language,
            c.first_name AS customer_first_name, c.last_name AS customer_last_name,
            lead.guide_id AS assigned_guide_id, lead.display_name AS assigned_guide_name,
            prov.provider_id AS assigned_provider_id, prov.provider_name AS assigned_provider_name
     FROM ops.reservation_items i
     JOIN ops.activities a ON a.id = i.activity_id
     JOIN ops.reservations r ON r.id = i.reservation_id
     LEFT JOIN ops.departures d ON d.id = i.departure_id
     LEFT JOIN ops.customers c ON c.id = r.customer_id
     LEFT JOIN LATERAL (
       SELECT da.guide_id, g.display_name
       FROM ops.departure_assignments da
       JOIN ops.guides g ON g.id = da.guide_id
       WHERE da.departure_id = i.departure_id
         AND da.superseded_at IS NULL AND da.assignment_role = 'lead'
         AND da.assignment_status IN ('proposed', 'accepted')
       LIMIT 1
     ) lead ON true
     LEFT JOIN LATERAL (
       SELECT dp.provider_id, p.name AS provider_name
       FROM ops.departure_providers dp
       JOIN ops.providers p ON p.id = dp.provider_id
       WHERE dp.departure_id = i.departure_id
       LIMIT 1
     ) prov ON true
     WHERE (${clauses.join(") AND (")})
     ORDER BY COALESCE(d.starts_at, i.requested_start) NULLS LAST, i.created_at, i.id
     ${bounded ? "" : "LIMIT 500"}`,
    params
  );
  return result.rows.map(mapAgendaRow);
}

export async function getOpsBoard(client, query = {}) {
  const today = query.date === undefined ? ymdInOpsTz() : validateAgendaDate(query.date);
  const tomorrow = addYmd(today, 1);
  const items = await listAgendaItems(client, { from: today, to: tomorrow });
  const forDate = (ymd) => groupAgendaItems(items.filter((item) => item.requestedDate === ymd && !item.cancelled));
  const todayItems = forDate(today);
  const tomorrowItems = forDate(tomorrow);
  const todaySummary = summarizeBoardDay(todayItems);
  const tomorrowSummary = summarizeBoardDay(tomorrowItems);
  return {
    timezone: OPS_TIMEZONE,
    today,
    kpis: {
      experiencesToday: todaySummary.experiences,
      passengersToday: todaySummary.passengers,
      completedToday: todaySummary.completed,
      withoutResponsibleToday: todaySummary.withoutResponsible
    },
    todayItems,
    tomorrow: {
      date: tomorrow,
      experiences: tomorrowSummary.experiences,
      passengers: tomorrowSummary.passengers,
      withoutResponsible: tomorrowSummary.withoutResponsible,
      items: tomorrowItems.slice(0, 6)
    }
  };
}

export async function listOpsNotices(client) {
  const result = await client.query(
    `SELECT n.id, n.activity_id, n.message, n.is_active, n.created_at, n.updated_at, a.slug, a.name
     FROM ops.activity_ops_notices n
     JOIN ops.activities a ON a.id = n.activity_id
     ORDER BY a.name, n.created_at DESC`
  );
  return result.rows.map((row) => ({
    id: row.id,
    activityId: row.activity_id,
    activitySlug: row.slug,
    activityName: row.name,
    message: row.message,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }));
}

export async function createOpsNotice(client, body) {
  if (!body.activityId) throw httpError(400, "La experiencia es obligatoria.");
  const message = normalizeOptionalText(body.message);
  if (!message) throw httpError(400, "El mensaje es obligatorio.");
  const activity = await client.query(`SELECT id FROM ops.activities WHERE id = $1`, [body.activityId]);
  if (!activity.rows[0]) throw httpError(400, "Experiencia no encontrada.");
  if (body.isActive !== false) {
    await client.query(`UPDATE ops.activity_ops_notices SET is_active = false, updated_at = now() WHERE activity_id = $1 AND is_active = true`, [
      body.activityId
    ]);
  }
  const created = await client.query(
    `INSERT INTO ops.activity_ops_notices (activity_id, message, is_active) VALUES ($1, $2, $3) RETURNING *`,
    [body.activityId, message, body.isActive !== false]
  );
  return created.rows[0];
}

export async function updateOpsNotice(client, id, body) {
  const existing = await client.query(`SELECT * FROM ops.activity_ops_notices WHERE id = $1`, [id]);
  if (!existing.rows[0]) throw httpError(404, "Aviso no encontrado.");
  const message = body.message !== undefined ? normalizeOptionalText(body.message) : existing.rows[0].message;
  if (!message) throw httpError(400, "El mensaje es obligatorio.");
  const isActive = body.isActive !== undefined ? Boolean(body.isActive) : existing.rows[0].is_active;
  if (isActive) {
    await client.query(
      `UPDATE ops.activity_ops_notices SET is_active = false, updated_at = now() WHERE activity_id = $1 AND is_active = true AND id <> $2`,
      [existing.rows[0].activity_id, id]
    );
  }
  const updated = await client.query(
    `UPDATE ops.activity_ops_notices SET message = $2, is_active = $3, updated_at = now() WHERE id = $1 RETURNING *`,
    [id, message, isActive]
  );
  return updated.rows[0];
}

async function liveLead(client, departureId) {
  const result = await client.query(
    `SELECT da.id, da.guide_id, g.display_name
     FROM ops.departure_assignments da
     JOIN ops.guides g ON g.id = da.guide_id
     WHERE da.departure_id = $1
       AND da.superseded_at IS NULL
       AND da.assignment_role = 'lead'
       AND da.assignment_status IN ('proposed', 'accepted')
     LIMIT 1`,
    [departureId]
  );
  return result.rows[0] || null;
}

async function otherReservationsOnDeparture(client, departureId, exceptReservationId) {
  const result = await client.query(
    `SELECT DISTINCT r.id, r.public_code
     FROM ops.reservation_items i
     JOIN ops.reservations r ON r.id = i.reservation_id
     WHERE i.departure_id = $1 AND i.cancelled_at IS NULL AND r.id <> $2`,
    [departureId, exceptReservationId]
  );
  return result.rows;
}

async function setLeadGuide(client, departureId, guideId) {
  const current = await liveLead(client, departureId);
  if (current && guideId && String(current.guide_id) === String(guideId)) return current;
  if (current) {
    await client.query(
      `UPDATE ops.departure_assignments
       SET assignment_status = 'withdrawn', superseded_at = now()
       WHERE id = $1`,
      [current.id]
    );
  }
  if (!guideId) return null;
  const inserted = await client.query(
    `INSERT INTO ops.departure_assignments (departure_id, guide_id, assignment_role, assignment_status)
     VALUES ($1, $2, 'lead', 'accepted')
     RETURNING *`,
    [departureId, guideId]
  );
  return inserted.rows[0];
}

async function findCompatibleDeparture(client, item) {
  if (!item.activity_id || !item.requested_start) return null;
  const result = await client.query(
    `SELECT d.* FROM ops.departures d
     WHERE d.activity_id = $1
       AND d.status <> 'cancelled'
       AND ($2::text IS NULL OR d.language IS NULL OR d.language = $2)
       AND d.starts_at IS NOT NULL
       AND abs(extract(epoch from (d.starts_at - $3::timestamptz))) <= 900
     ORDER BY d.starts_at
     FOR UPDATE`,
    [item.activity_id, item.language || null, item.requested_start]
  );
  const pax = paxFromItem(item);
  for (const dep of result.rows) {
    const used = await occupancyForDeparture(client, dep.id, item.id);
    if (dep.capacity == null || pax == null || used + pax <= dep.capacity) return dep;
  }
  return null;
}

export async function applyItemGuideAssignment(client, actor, reservationId, item, { confirmShared = false } = {}) {
  const parsed = parseResponsible(item.guideAssignment || "pending");
  if (item.id) {
    await client.query(`UPDATE ops.reservation_items SET responsible_kind = $2, updated_at = now() WHERE id = $1`, [
      item.id,
      parsed.kind
    ]);
  }
  if (parsed.kind === "pending") {
    if (item.departure_id) {
      const others = await otherReservationsOnDeparture(client, item.departure_id, reservationId);
      if (others.length && !confirmShared) {
        throw Object.assign(httpError(409, "Quitar el guía de esta salida afecta otras reservas. Confirmá para continuar."), {
          code: "SHARED_GUIDE_CONFIRM",
          otherReservations: others.map((row) => row.public_code)
        });
      }
      if (!others.length) await setLeadGuide(client, item.departure_id, null);
    }
    if (item.id) {
      await client.query(
        `UPDATE ops.reservation_items SET assignment_ops_status = 'unassigned', updated_at = now() WHERE id = $1`,
        [item.id]
      );
    }
    return { ok: true };
  }

  let departureId = item.departure_id;
  if (!departureId) {
    const existing = await findCompatibleDeparture(client, item);
    if (existing) departureId = existing.id;
    else {
      const created = await createDeparture(client, {
        activityId: item.activity_id,
        language: item.language,
        startsAt: item.requested_start,
        startsAtIsTentative: item.requested_start_is_tentative,
        durationMinutes: item.duration_minutes,
        capacity: item.operation_kind === "private" ? paxFromItem(item) || 4 : 8,
        currency: item.currency,
        requiresGuide: parsed.kind === "guide"
      });
      departureId = created.id;
    }
    await client.query(`UPDATE ops.reservation_items SET departure_id = $2, updated_at = now() WHERE id = $1`, [
      item.id,
      departureId
    ]);
  }

  if (parsed.kind === "provider" || parsed.kind === "none") {
    await client.query(`UPDATE ops.departures SET requires_guide = false, updated_at = now() WHERE id = $1`, [departureId]);
    const lead = await liveLead(client, departureId);
    if (lead) {
      const others = await otherReservationsOnDeparture(client, departureId, reservationId);
      if (others.length && !confirmShared) {
        throw Object.assign(httpError(409, "Cambiar el responsable de esta salida afecta otras reservas de la misma salida."), {
          code: "SHARED_GUIDE_CONFIRM",
          otherReservations: others.map((row) => row.public_code)
        });
      }
      await setLeadGuide(client, departureId, null);
    }
    if (parsed.providerId) {
      const provider = await client.query(`SELECT id FROM ops.providers WHERE id = $1 AND is_active = true`, [parsed.providerId]);
      if (!provider.rows[0]) throw httpError(400, "Proveedor inválido.");
      await client.query(
        `INSERT INTO ops.departure_providers (departure_id, provider_id, currency)
         VALUES ($1, $2, $3)
         ON CONFLICT (departure_id, provider_id) DO NOTHING`,
        [departureId, parsed.providerId, item.currency || "USD"]
      );
    }
    await client.query(
      `UPDATE ops.reservation_items SET assignment_ops_status = 'assigned', updated_at = now() WHERE id = $1`,
      [item.id]
    );
    await logReservationEvent(client, {
      reservationId,
      itemId: item.id,
      actorUserId: actor.id,
      eventType: "assignment_updated",
      payload: { mode: parsed.kind, providerId: parsed.providerId || null, departureId }
    });
    return { ok: true, departureId };
  }

  const guideId = parsed.guideId;
  const guide = await client.query(`SELECT id, display_name FROM ops.guides WHERE id = $1 AND is_active = true`, [guideId]);
  if (!guide.rows[0]) throw httpError(400, "Guía inválido.");
  const lead = await liveLead(client, departureId);
  if (lead && String(lead.guide_id) !== String(guideId)) {
    const others = await otherReservationsOnDeparture(client, departureId, reservationId);
    if (others.length && !confirmShared) {
      throw Object.assign(httpError(409, "Esta salida ya tiene un guía y otras reservas. Confirmá para reasignar a todas."), {
        code: "SHARED_GUIDE_CONFIRM",
        otherReservations: others.map((row) => row.public_code)
      });
    }
  }
  await client.query(`UPDATE ops.departures SET requires_guide = true, updated_at = now() WHERE id = $1`, [departureId]);
  await setLeadGuide(client, departureId, guideId);
  await client.query(
    `UPDATE ops.reservation_items SET assignment_ops_status = 'assigned', updated_at = now() WHERE id = $1`,
    [item.id]
  );
  await logReservationEvent(client, {
    reservationId,
    itemId: item.id,
    actorUserId: actor.id,
    eventType: "assignment_updated",
    payload: { guideId, departureId }
  });
  return { ok: true, departureId, guideId };
}

export { httpError };
