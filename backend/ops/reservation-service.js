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
import { guideAssignmentWarnings, guideQualification, parseDepartureCost, persistDepartureCost } from "./responsible-operations.js";
import { publicExperienceUrlEs } from "./public-activity-catalog.js";
import { availabilityForInterval, classifyActivitySchedule, parseOpsDateTime } from "./guide-availability.js";
import {
  completeNotificationWatch,
  departureIdsForReservation,
  loadOperationalSnapshots,
  notifyNoticeChange,
  notifyOpsResult
} from "./notification-service.js";

const LANGS = new Set(["en", "es", "pt"]);
const CURRENCIES = new Set(["USD", "UYU"]);
const CASH_TO_GUIDE = new Set(["yes", "no", "undecided"]);
const COLLECTION_PAYEE = new Set(["guide", "provider", "sacramento", "undecided"]);
const START_LOCATION_KINDS = new Set(["pickup", "meeting", "unset"]);
const MEETING_POINT_LABEL = "Plaza de Armas";
const REGULAR_WALKING_SLUG = "walking-tour";

export const CHANNEL_PENDING_LABEL = "Pendiente de identificar";
export const CHANNEL_PENDING_FILTER = "pending";

export function unidentifiedChannel() {
  return { id: null, code: null, name: CHANNEL_PENDING_LABEL };
}

export function effectiveOperationKind(activity, channelCode) {
  const catalogKind = activity?.operation_kind || activity?.operationKind || null;
  const slug = activity?.slug || activity?.activity_slug || activity?.activitySlug || null;
  if (catalogKind && catalogKind !== "regular") return catalogKind;
  if (!channelCode) return null;
  return slug === REGULAR_WALKING_SLUG && channelCode === "viator" ? "private" : "regular";
}

export function buildGuideAdvice(guides, { selectedGuideId = null, language = null, availabilityKnown = false } = {}) {
  const selectedGuide = guides.find((guide) => String(guide.id) === String(selectedGuideId));
  const selectedIssues = [];
  if (selectedGuideId && !selectedGuide) selectedIssues.push("El guía seleccionado ya no existe.");
  if (selectedGuide && !selectedGuide.is_active) selectedIssues.push(`${selectedGuide.display_name} no está activo.`);
  if (selectedGuide && !selectedGuide.activity_ok) {
    selectedIssues.push(`${selectedGuide.display_name} no está habilitado para esta actividad.`);
  }
  if (selectedGuide && !selectedGuide.language_ok) {
    selectedIssues.push(`${selectedGuide.display_name} no tiene configurado el idioma requerido.`);
  }
  if (selectedGuide && !availabilityKnown) {
    selectedIssues.push(`No es posible comprobar la disponibilidad de ${selectedGuide.display_name} porque falta una duración válida.`);
  } else if (selectedGuide && !selectedGuide.availability_ok) {
    selectedIssues.push(`${selectedGuide.display_name} no está disponible durante todo el intervalo solicitado.`);
  } else if (selectedGuide && !selectedGuide.no_overlap) {
    selectedIssues.push(`${selectedGuide.display_name} tiene otra actividad superpuesta.`);
  }
  if (!selectedGuideId) selectedIssues.push("La actividad no tiene un guía seleccionado.");
  const alternatives = availabilityKnown
    ? guides.filter((guide) => guide.is_active && guide.activity_ok && guide.language_ok &&
        guide.availability_ok && guide.no_overlap && String(guide.id) !== String(selectedGuideId))
      .map((guide) => ({
        guideId: guide.id,
        name: guide.display_name,
        language,
        availability: "Disponible para todo el intervalo",
        reason: "Guía activo, capacitado, con idioma compatible y sin superposiciones."
      }))
    : [];
  return {
    selectedGuideId,
    selectedQualified: Boolean(selectedGuide && selectedGuide.is_active && selectedGuide.activity_ok && selectedGuide.language_ok),
    selectedCompatible: Boolean(selectedGuide && selectedGuide.is_active && selectedGuide.activity_ok &&
      selectedGuide.language_ok && availabilityKnown && selectedGuide.availability_ok && selectedGuide.no_overlap),
    selectedIssues,
    alternatives,
    availabilityKnown
  };
}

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

function itemIsCancelled(item) {
  return Boolean(item?.cancelled_at) || item?.ops_status === "cancelled" || item?.opsStatus === "cancelled";
}

function cancelledAtFor(status, existing = null) {
  if (status !== "cancelled") return null;
  if (existing != null && existing !== "") {
    const parsed = existing instanceof Date ? existing : new Date(existing);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return new Date().toISOString();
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

function costCurrency(value, fallback = null) {
  if (value === undefined) return fallback;
  if (value !== "USD" && value !== "UYU") throw httpError(400, "Moneda de costo inválida.");
  return value;
}

function parseDepartureChoice(value) {
  if (value == null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw httpError(400, "La decisión sobre la salida compatible no es válida.");
  }
  if (value.mode === "independent") return { mode: "independent" };
  if (value.mode === "join" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.departureId || "")) {
    return { mode: "join", departureId: value.departureId };
  }
  throw httpError(400, "La decisión sobre la salida compatible no es válida.");
}

function assignmentOptions(body, costInput = body) {
  return {
    confirmShared: body.confirmSharedGuide === true,
    confirmWarnings: body.confirmGuideWarnings === true || costInput.confirmGuideWarnings === true,
    departureCost: parseDepartureCost(costInput.departureCost),
    departureChoice: parseDepartureChoice(costInput.departureChoice),
    allowInactiveGuide: body.allowInactiveGuide === true || costInput.allowInactiveGuide === true,
    guidePolicy: body.guidePolicy || costInput.guidePolicy || null
  };
}

async function withAssignmentConfirmation(body, index, action) {
  const confirmation = body.assignmentConfirmations?.[index];
  try {
    return await action({
      confirmSharedGuide: body.confirmSharedGuide === true || confirmation?.shared === true,
      confirmGuideWarnings: body.confirmGuideWarnings === true || confirmation?.warnings === true
    });
  } catch (error) {
    if (["SHARED_GUIDE_CONFIRM", "GUIDE_WARNINGS_CONFIRM", "DEPARTURE_NO_LONGER_COMPATIBLE", "GUIDE_INCOMPATIBLE"].includes(error.code)) {
      error.itemIndex = index;
    }
    throw error;
  }
}

function optionalDate(value, field) {
  if (value == null || value === "") return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return toYmd(value);
  const text = String(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw httpError(400, `${field} no es una fecha válida.`);
  return text;
}

function optionalDateTime(value, field) {
  if (value == null || value === "") return null;
  const iso = parseOpsDateTime(value);
  if (!iso) throw httpError(400, `${field} no es un horario válido.`);
  return iso;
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
  if (!reservation.channel_id && !reservation.channelId) pending.push("canal comercial");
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

export function isChannelPending(value) {
  return value == null || value === "" || value === CHANNEL_PENDING_FILTER;
}

export function foldCustomerIdentity(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ");
}

export function sameCustomerIdentity(left = {}, right = {}) {
  const leftEmail = foldCustomerIdentity(left.email);
  const rightEmail = foldCustomerIdentity(right.email);
  if (leftEmail && rightEmail && leftEmail === rightEmail) return true;
  const leftName = foldCustomerIdentity(
    left.fullName || left.full_name || left.customerName
      || [left.firstName || left.first_name, left.lastName || left.last_name].filter(Boolean).join(" ")
  );
  const rightName = foldCustomerIdentity(
    right.fullName || right.full_name || right.customerName
      || [right.firstName || right.first_name, right.lastName || right.last_name].filter(Boolean).join(" ")
  );
  return Boolean(leftName && rightName && leftName === rightName);
}

async function lockPendingExternalRef(client, externalCode) {
  const ref = normalizeOptionalText(externalCode);
  if (!ref) return;
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`ops-pending-ref:${ref}`]);
}

async function assertPendingCommercialDuplicate(client, { channelId, externalCode, customer, exceptId = null }) {
  const ref = normalizeOptionalText(externalCode);
  if (!ref || !customer) return;
  const hasIdentity = Boolean(
    foldCustomerIdentity(customer.email)
    || foldCustomerIdentity(
      customer.fullName || customer.full_name || customer.customerName
        || [customer.firstName || customer.first_name, customer.lastName || customer.last_name].filter(Boolean).join(" ")
    )
  );
  if (!hasIdentity) return;
  await lockPendingExternalRef(client, ref);
  const { rows } = await client.query(
    `SELECT r.id, r.public_code, r.channel_id, c.full_name, c.first_name, c.last_name, c.email
     FROM ops.reservations r
     LEFT JOIN ops.customers c ON c.id = r.customer_id
     WHERE btrim(COALESCE(r.external_code, '')) = $1
       AND ($2::uuid IS NULL OR r.id <> $2)
       AND (r.channel_id IS NULL OR $3::uuid IS NULL OR r.channel_id = $3)`,
    [ref, exceptId || null, channelId || null]
  );
  const matches = rows.filter((row) => {
    if (channelId && row.channel_id && String(row.channel_id) === String(channelId)) return true;
    if (!row.channel_id) return sameCustomerIdentity(customer, row);
    if (!channelId && row.channel_id) return sameCustomerIdentity(customer, row);
    return false;
  });
  const hit = matches[0];
  if (hit) {
    throw Object.assign(httpError(409, "Ya existe una reserva con esa referencia comercial para el mismo cliente."), {
      existingId: hit.id,
      existingCode: hit.public_code
    });
  }
}

async function loadChannel(client, channelIdOrCode) {
  if (isChannelPending(channelIdOrCode)) return null;
  const result = await client.query(
    `SELECT id, code, name FROM ops.channels WHERE id::text = $1 OR code = $1 LIMIT 1`,
    [String(channelIdOrCode)]
  );
  if (!result.rows[0]) throw httpError(400, "Canal inválido.");
  return result.rows[0];
}

async function loadActivityMode(client, activityId, channelCode) {
  const { rows: [activity] } = await client.query(
    `SELECT id, slug, operation_kind, default_capacity FROM ops.activities WHERE id = $1`,
    [activityId]
  );
  if (!activity) throw httpError(400, "Experiencia no encontrada.");
  return { ...activity, effectiveOperationKind: effectiveOperationKind(activity, channelCode) };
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
    assignment_ops_status: body.assignmentOpsStatus
      || (body.opsStatus === "cancelled" ? "cancelled" : "unassigned")
  };
  if (!body.assignmentOpsStatus && item.ops_status === "cancelled") {
    item.assignment_ops_status = "cancelled";
  }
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
  let channelCode = item.channel_code;
  if (!channelCode && item.reservation_id) {
    const { rows: [channel] } = await client.query(
      `SELECT ch.code FROM ops.reservations r LEFT JOIN ops.channels ch ON ch.id = r.channel_id WHERE r.id = $1`,
      [item.reservation_id]
    );
    channelCode = channel?.code;
  }
  const effectiveKind = effectiveOperationKind(departure, channelCode);
  const { rows: [members] } = await client.query(
    `SELECT
       count(*) FILTER (WHERE i.cancelled_at IS NULL AND ($2::uuid IS NULL OR i.id <> $2))::int AS others,
       bool_or(a.slug = $3 AND ch.code = 'viator') FILTER (
         WHERE i.cancelled_at IS NULL AND ($2::uuid IS NULL OR i.id <> $2)
       ) AS contains_private_walking
     FROM ops.reservation_items i
     JOIN ops.reservations r ON r.id = i.reservation_id
     LEFT JOIN ops.channels ch ON ch.id = r.channel_id
     JOIN ops.activities a ON a.id = i.activity_id
     WHERE i.departure_id = $1`,
    [departureId, exceptItemId || null, REGULAR_WALKING_SLUG]
  );
  if (effectiveKind !== "regular" && members.others > 0) {
    throw httpError(409, "Las actividades privadas o exclusivas no pueden agruparse con otras reservas.");
  }
  if (effectiveKind === "regular" && members.contains_private_walking) {
    throw httpError(409, "La salida contiene una reserva privada y no admite agrupación.");
  }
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
  const header = await client.query(`SELECT * FROM ops.reservations WHERE id = $1`, [reservationId]);
  const reservation = header.rows[0];
  const currencies = new Set(live.map((row) => row.currency).filter(Boolean));
  let saleAmount = null;
  let costAmount = null;
  let commissionAmount = null;
  if (currencies.size <= 1) {
    saleAmount = live.some((row) => row.sale_amount == null) ? null : addMoney(...live.map((row) => row.sale_amount));
    const itemCosts = live.filter((row) => row.cost_amount != null &&
      (row.cost_currency || row.currency) === reservation.currency).map((row) => row.cost_amount);
    costAmount = itemCosts.length === live.length && live.length ? addMoney(...itemCosts) : live.length ? null : "0.00";
    const commissions = live.filter((row) => row.commission_amount != null).map((row) => row.commission_amount);
    commissionAmount = commissions.length === live.length && live.length ? addMoney(...commissions) : null;
  }
  const assignment = deriveAssignment(live);
  const incomplete = isIncomplete(reservation, live);
  await client.query(
    `UPDATE ops.reservations
     SET sale_amount = $2, cost_amount = $3, commission_amount = $4,
         assignment_ops_status = $5, is_incomplete = $6, updated_at = now()
     WHERE id = $1`,
    [reservationId, saleAmount, costAmount, commissionAmount, assignment, incomplete]
  );
}

async function syncCollectionResponsible(client, reservationId) {
  const { rows: [reservation] } = await client.query(
    `SELECT collection_payee FROM ops.reservations WHERE id = $1`,
    [reservationId]
  );
  if (reservation?.collection_payee !== "guide") return;
  const { rows: [assignment] } = await client.query(
    `SELECT array_remove(array_agg(DISTINCT lead.guide_id), NULL) AS guide_ids,
            bool_or(i.responsible_kind = 'provider') AS has_provider
     FROM ops.reservation_items i
     LEFT JOIN LATERAL (
       SELECT da.guide_id
       FROM ops.departure_assignments da
       WHERE da.departure_id = i.departure_id AND da.superseded_at IS NULL
         AND da.assignment_role = 'lead' AND da.assignment_status IN ('accepted','proposed')
       LIMIT 1
     ) lead ON true
     WHERE i.reservation_id = $1 AND i.cancelled_at IS NULL`,
    [reservationId]
  );
  const guideIds = assignment?.guide_ids || [];
  if (guideIds.length === 1 && !assignment?.has_provider) {
    await client.query(
      `UPDATE ops.reservations SET collection_guide_id = $2, cash_to_guide = 'yes' WHERE id = $1`,
      [reservationId, guideIds[0]]
    );
    return;
  }
  await client.query(
    `UPDATE ops.reservations SET collection_guide_id = NULL WHERE id = $1`,
    [reservationId]
  );
}

export async function getReservationBundle(client, id) {
  const header = await client.query(
    `SELECT r.*, c.first_name AS customer_first_name, c.last_name AS customer_last_name,
            c.full_name AS customer_full_name, c.email AS customer_email, c.phone AS customer_phone,
            c.country AS customer_country, ch.code AS channel_code, ch.name AS channel_name
     FROM ops.reservations r
     LEFT JOIN ops.customers c ON c.id = r.customer_id
     LEFT JOIN ops.channels ch ON ch.id = r.channel_id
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
            prov.provider_id AS assigned_provider_id, prov.provider_name AS assigned_provider_name,
            CASE WHEN lead.guide_id IS NOT NULL THEN lead.fee_amount ELSE prov.cost_amount END AS departure_cost_amount,
            CASE WHEN lead.guide_id IS NOT NULL THEN lead.fee_currency ELSE prov.currency END AS departure_cost_currency
     FROM ops.reservation_items i
     JOIN ops.activities a ON a.id = i.activity_id
     LEFT JOIN ops.departures d ON d.id = i.departure_id
     LEFT JOIN LATERAL (
       SELECT da.guide_id, g.display_name, da.fee_amount, da.fee_currency
       FROM ops.departure_assignments da
       JOIN ops.guides g ON g.id = da.guide_id
       WHERE da.departure_id = i.departure_id
         AND da.superseded_at IS NULL
         AND da.assignment_role = 'lead'
         AND da.assignment_status IN ('proposed', 'accepted')
       LIMIT 1
     ) lead ON true
     LEFT JOIN LATERAL (
       SELECT dp.provider_id, p.name AS provider_name, dp.cost_amount, dp.currency
       FROM ops.departure_providers dp
       JOIN ops.providers p ON p.id = dp.provider_id
       WHERE dp.departure_id = i.departure_id AND
         (dp.provider_id = i.responsible_provider_id OR
          dp.is_complementary AND i.responsible_provider_id IS NULL AND
          (i.responsible_kind = 'provider' OR d.requires_guide = false AND i.responsible_kind <> 'none'))
       ORDER BY dp.id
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
       WHERE dp.departure_id = ANY($1::uuid[]) AND (dp.is_complementary OR EXISTS (
         SELECT 1 FROM ops.reservation_items i
         WHERE i.departure_id = dp.departure_id AND i.responsible_provider_id = dp.provider_id
       ))`,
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
    providerCosts.length && providerCosts.every((row) => row.cost_amount != null && row.currency === r.currency)
      ? addMoney(...providerCosts.map((row) => row.cost_amount))
      : providerCosts.length
        ? null
        : null;
  return {
    id: r.id,
    publicCode: r.public_code,
    version: r.row_version,
    channelId: r.channel_id,
    channelCode: r.channel_code || null,
    channelName: r.channel_id ? r.channel_name : CHANNEL_PENDING_LABEL,
    channelPending: !r.channel_id,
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
      operationKind: effectiveOperationKind(item, r.channel_code),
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
      costCurrency: item.cost_currency || item.currency,
      departureCost: item.departure_cost_amount == null ? null : {
        amount: item.departure_cost_amount, currency: item.departure_cost_currency
      },
      commissionAmount: item.commission_amount,
      assignmentOpsStatus: item.assignment_ops_status,
      assignedGuideId: item.assigned_guide_id || null,
      assignedGuideName: item.assigned_guide_name || null,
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

async function assertUniqueExternalCode(client, channelId, externalCode, exceptId = null) {
  if (!channelId || !externalCode || !String(externalCode).trim()) return;
  await client.query(`SELECT id FROM ops.channels WHERE id = $1 FOR UPDATE`, [channelId]);
  const params = [channelId, String(externalCode).trim()];
  let except = "";
  if (exceptId) {
    params.push(exceptId);
    except = ` AND id <> $${params.length}`;
  }
  const dup = await client.query(
    `SELECT id, public_code FROM ops.reservations
     WHERE channel_id = $1 AND external_code = $2 AND btrim(external_code) <> ''${except}`,
    params
  );
  if (dup.rows[0]) {
    throw Object.assign(httpError(409, "Ya existe una reserva con ese código externo en el canal."), {
      existingId: dup.rows[0].id,
      existingCode: dup.rows[0].public_code
    });
  }
}

async function revalidateGroupingAfterChannelChange(client, actor, reservationId, nextChannel) {
  const { rows: items } = await client.query(
    `SELECT i.*, a.slug, a.operation_kind
     FROM ops.reservation_items i
     JOIN ops.activities a ON a.id = i.activity_id
     WHERE i.reservation_id = $1 AND i.cancelled_at IS NULL AND i.departure_id IS NOT NULL`,
    [reservationId]
  );
  for (const item of items) {
    const kind = effectiveOperationKind(item, nextChannel?.code);
    const others = await otherReservationsOnDeparture(client, item.departure_id, reservationId);
    const mustStayIndependent = !kind || kind !== "regular";
    if (mustStayIndependent && others.length) {
      await client.query(
        `UPDATE ops.reservation_items
         SET departure_id = NULL, assignment_ops_status = 'unassigned', row_version = row_version + 1, updated_at = now()
         WHERE id = $1`,
        [item.id]
      );
      await logReservationEvent(client, {
        reservationId,
        itemId: item.id,
        actorUserId: actor.id,
        eventType: "departure_unlinked",
        payload: { reason: "channel_revalidated", channel: nextChannel?.code || CHANNEL_PENDING_FILTER }
      });
      continue;
    }
    await assertDepartureCompatible(client, {
      item: { ...item, channel_code: nextChannel?.code || null, reservation_id: reservationId },
      departureId: item.departure_id,
      exceptItemId: item.id
    });
  }
}

export async function createReservation(client, actor, body) {
  const channel = await loadChannel(client, body.channelId || body.channelCode);
  const externalCode = normalizeOptionalText(body.externalCode);
  if (!channel?.id && externalCode) await lockPendingExternalRef(client, externalCode);
  await assertUniqueExternalCode(client, channel?.id, externalCode);
  const customer = await upsertCustomer(client, body.customer || {});
  await assertPendingCommercialDuplicate(client, {
    channelId: channel?.id || null,
    externalCode,
    customer
  });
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
        cash_to_guide, collection_notes, collection_guide_id, passenger_cash_due, collection_payee, passenger_cash_currency,
        cancelled_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, true, $11, $12, $13, $14, $15, $16, $17, $18)
     RETURNING *`,
    [
      publicCode,
      customer?.id || null,
      channel?.id || null,
      externalCode,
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
      cashCurrency(body.passengerCashCurrency, currency),
      cancelledAtFor(bookingStatus, body.cancelledAt)
    ]
  );
  const reservation = created.rows[0];
  const itemBodies = Array.isArray(body.items) && body.items.length ? body.items : body.activityId ? [body] : [];
  const notificationBefore = await loadOperationalSnapshots(
    client,
    itemBodies.map((raw) => assignmentOptions(raw).departureChoice?.departureId)
  );
  const insertedItems = [];
  for (const raw of itemBodies) {
    insertedItems.push({ row: await insertItem(client, actor, reservation, raw), raw });
  }
  for (const [index, entry] of insertedItems.entries()) {
    if (bookingStatus === "cancelled" || itemIsCancelled(entry.row)) continue;
    const activityMode = await loadActivityMode(client, entry.row.activity_id, channel?.code);
    await withAssignmentConfirmation(body, index, async (flags) => applyItemGuideAssignment(client, actor, reservation.id, {
      ...entry.row,
      operation_kind: activityMode.effectiveOperationKind,
      activity_slug: activityMode.slug,
      channel_code: channel?.code || null,
      guideAssignment: entry.raw.guideAssignment || "pending"
    }, assignmentOptions(flags, entry.raw)));
  }
  await logReservationEvent(client, {
    reservationId: reservation.id,
    actorUserId: actor.id,
    eventType: "created",
    payload: { publicCode, channel: channel?.code || CHANNEL_PENDING_FILTER }
  });
  await syncCollectionResponsible(client, reservation.id);
  await refreshReservationAggregates(client, reservation.id);
  if (body.suppressNotifications !== true && bookingStatus !== "cancelled") {
    await completeNotificationWatch(client, actor, notificationBefore, await departureIdsForReservation(client, reservation.id));
  }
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
        requested_date, requested_time, start_location_kind, ops_status, responsible_kind, cost_currency,
        import_original, cancelled_at
     ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31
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
      item.responsible_kind,
      costCurrency(raw.costCurrency),
      raw.importOriginal && typeof raw.importOriginal === "object" ? raw.importOriginal : null,
      cancelledAtFor(item.ops_status, raw.cancelledAt)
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
  const notificationBefore = await loadOperationalSnapshots(client, await departureIdsForReservation(client, id));
  const channelSpecified = Object.hasOwn(body, "channelId") || Object.hasOwn(body, "channelCode");
  const nextChannel = channelSpecified
    ? await loadChannel(client, body.channelId || body.channelCode)
    : await loadChannel(client, reservation.channel_id);
  const nextChannelId = nextChannel?.id || null;
  const channelChanged = String(nextChannelId || "") !== String(reservation.channel_id || "");
  if (channelChanged && !financeOnly) {
    const { rows: activeItems } = await client.query(
      `SELECT id FROM ops.reservation_items WHERE reservation_id = $1 AND cancelled_at IS NULL`,
      [id]
    );
    const submittedIds = new Set((body.items || []).map((item) => String(item?.id || "")));
    if (!Array.isArray(body.items) || activeItems.some((item) => !submittedIds.has(String(item.id)))) {
      throw httpError(400, "Al cambiar el canal deben reevaluarse todas las experiencias activas de la reserva.");
    }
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
    await completeNotificationWatch(client, actor, notificationBefore, await departureIdsForReservation(client, id));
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
  const nextExternal = body.externalCode !== undefined ? body.externalCode : reservation.external_code;
  if (!nextChannelId && nextExternal) await lockPendingExternalRef(client, nextExternal);
  await assertUniqueExternalCode(client, nextChannelId, nextExternal, id);
  const identityCustomer = body.customer
    ? { ...body.customer, fullName: [body.customer.firstName, body.customer.lastName].filter(Boolean).join(" ") }
    : {
      full_name: reservation.customer_full_name,
      first_name: reservation.customer_first_name,
      last_name: reservation.customer_last_name,
      email: reservation.customer_email
    };
  if (!identityCustomer.full_name && !identityCustomer.fullName && !identityCustomer.email) {
    const loaded = await client.query(
      `SELECT full_name, first_name, last_name, email FROM ops.customers WHERE id = $1`,
      [customerId]
    );
    Object.assign(identityCustomer, loaded.rows[0] || {});
  }
  await assertPendingCommercialDuplicate(client, {
    channelId: nextChannelId,
    externalCode: nextExternal,
    customer: identityCustomer,
    exceptId: id
  });
  const collection = normalizeCollection(body, reservation);
  const nextBooking = body.bookingStatus || reservation.booking_status;
  const cancelledAt =
    nextBooking === "cancelled" ? reservation.cancelled_at || new Date().toISOString() : nextBooking === "cancelled" ? reservation.cancelled_at : null;
  const cancelTs = nextBooking === "cancelled" ? new Date().toISOString() : nextBooking !== "cancelled" ? null : reservation.cancelled_at;
  if (channelChanged) {
    await client.query(`UPDATE ops.reservations SET channel_id = $2 WHERE id = $1`, [id, nextChannelId]);
  }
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
    payload: {
      bookingStatus: nextBooking,
      paymentOpsStatus: body.paymentOpsStatus || reservation.payment_ops_status,
      channel: nextChannel?.code || CHANNEL_PENDING_FILTER
    }
  });
  if (Array.isArray(body.items)) {
    for (const [index, item] of body.items.entries()) {
      if (!item || typeof item !== "object") throw httpError(400, "Experiencia inválida.");
      await withAssignmentConfirmation(body, index, async (flags) => {
        const update = { ...item, ...flags };
        if (item.id) await updateItem(client, actor, id, item.id, update);
        else await addItem(client, actor, id, update);
      });
    }
  }
  if (channelChanged) {
    await revalidateGroupingAfterChannelChange(client, actor, id, nextChannel);
  }
  await syncCollectionResponsible(client, id);
  await refreshReservationAggregates(client, id);
  await completeNotificationWatch(client, actor, notificationBefore, await departureIdsForReservation(client, id));
  return getReservationBundle(client, id);
}

export async function addItem(client, actor, reservationId, body) {
  const current = await client.query(
    `SELECT r.*, ch.code AS channel_code
     FROM ops.reservations r LEFT JOIN ops.channels ch ON ch.id = r.channel_id
     WHERE r.id = $1 FOR UPDATE OF r`,
    [reservationId]
  );
  if (!current.rows[0]) throw httpError(404, "Reserva no encontrada.");
  if (current.rows[0].booking_status === "cancelled") throw httpError(409, "La reserva está cancelada.");
  const joinId = assignmentOptions(body).departureChoice?.departureId;
  const notificationBefore = await loadOperationalSnapshots(client, [
    ...(await departureIdsForReservation(client, reservationId)),
    joinId
  ]);
  const inserted = await insertItem(client, actor, current.rows[0], body);
  if (!itemIsCancelled(inserted) && current.rows[0].booking_status !== "cancelled") {
    const activityMode = await loadActivityMode(client, inserted.activity_id, current.rows[0].channel_code);
    await applyItemGuideAssignment(
      client,
      actor,
      reservationId,
      {
        ...inserted,
        operation_kind: activityMode.effectiveOperationKind,
        activity_slug: activityMode.slug,
        channel_code: current.rows[0].channel_code,
        guideAssignment: body.guideAssignment || "pending"
      },
      assignmentOptions(body)
    );
  }
  await client.query(`UPDATE ops.reservations SET row_version = row_version + 1, updated_at = now() WHERE id = $1`, [
    reservationId
  ]);
  await refreshReservationAggregates(client, reservationId);
  if (body.suppressNotifications !== true) {
    await completeNotificationWatch(client, actor, notificationBefore, await departureIdsForReservation(client, reservationId));
  }
  return getReservationBundle(client, reservationId);
}

export async function updateItem(client, actor, reservationId, itemId, body) {
  const { rows: [reservation] } = await client.query(
    `SELECT r.id, ch.code AS channel_code
     FROM ops.reservations r LEFT JOIN ops.channels ch ON ch.id = r.channel_id
     WHERE r.id = $1 FOR UPDATE OF r`,
    [reservationId]
  );
  if (!reservation) throw httpError(404, "Reserva no encontrada.");
  const itemRes = await client.query(
    `SELECT * FROM ops.reservation_items WHERE id = $1 AND reservation_id = $2 FOR UPDATE`,
    [itemId, reservationId]
  );
  const existing = itemRes.rows[0];
  if (!existing) throw httpError(404, "Experiencia no encontrada.");
  if (body.version != null && Number(body.version) !== existing.row_version) {
    throw httpError(409, "La experiencia fue modificada por otro usuario.");
  }
  const notificationBefore = await loadOperationalSnapshots(
    client,
    await departureIdsForReservation(client, reservationId)
  );
  const options = assignmentOptions(body);
  const reconcileDeparture = options.departureChoice?.mode === "join" || options.departureChoice?.mode === "independent";
  const currentAssignment = body.guideAssignment || options.departureCost || existing.departure_id
    ? await resolveItemResponsible(client, existing) : null;
  const nextAssignment = body.guideAssignment ? parseResponsible(body.guideAssignment) : currentAssignment;
  const changedResponsible = Boolean(body.guideAssignment) && (
    nextAssignment.kind !== currentAssignment.kind ||
    nextAssignment.guideId !== currentAssignment.guideId ||
    nextAssignment.providerId !== currentAssignment.providerId
  );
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
  if (!changedResponsible) merged.responsible_kind = existing.responsible_kind;
  if (body.assignmentOpsStatus && body.assignmentOpsStatus !== existing.assignment_ops_status) {
    assertTransition("assignment", existing.assignment_ops_status, body.assignmentOpsStatus);
  }
  if (!reconcileDeparture && existing.departure_id &&
      (body.requestedStart || body.language || body.activityId || body.adultCount != null || body.childCount != null)) {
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
        start_location_kind = $27, ops_status = $28, responsible_kind = $29, cost_currency = $30,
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
      merged.responsible_kind,
      costCurrency(body.costCurrency, existing.cost_currency || (existing.cost_amount == null ? null : existing.currency))
    ]
  );
  await logReservationEvent(client, {
    reservationId,
    itemId,
    actorUserId: actor.id,
    eventType,
    payload: { assignmentOpsStatus: merged.assignment_ops_status }
  });
  let retainedDeparture = false;
  const previousDepartureId = existing.departure_id;
  if (reconcileDeparture && previousDepartureId && options.departureChoice.mode === "independent") {
    const { rows: [otherItems] } = await client.query(
      `SELECT count(*)::int AS count FROM ops.reservation_items
       WHERE departure_id=$1 AND id<>$2 AND cancelled_at IS NULL`,
      [previousDepartureId, itemId]
    );
    if (!otherItems.count) {
      await client.query(
        `UPDATE ops.departures
         SET activity_id=$2, language=$3, starts_at=$4, starts_at_is_tentative=$5,
             duration_minutes=$6, meeting_point=$7, updated_at=now()
         WHERE id=$1`,
        [previousDepartureId, merged.activity_id, merged.language, merged.requested_start,
          merged.requested_start_is_tentative, merged.duration_minutes, merged.meeting_point]
      );
      retainedDeparture = true;
    }
  }
  if (reconcileDeparture && previousDepartureId && !retainedDeparture) {
    await client.query(`UPDATE ops.reservation_items SET departure_id = NULL, updated_at = now() WHERE id = $1`, [itemId]);
  }
  if (changedResponsible || reconcileDeparture && !retainedDeparture) {
    const activityMode = await loadActivityMode(client, merged.activity_id, reservation.channel_code);
    const latest = await client.query(`SELECT * FROM ops.reservation_items WHERE id = $1`, [itemId]);
    const assignment = body.guideAssignment || (currentAssignment?.guideId
      ? currentAssignment.guideId
      : currentAssignment?.providerId
        ? `provider:${currentAssignment.providerId}`
        : currentAssignment?.kind || "pending");
    await applyItemGuideAssignment(
      client,
      actor,
      reservationId,
      {
        ...latest.rows[0],
        operation_kind: activityMode.effectiveOperationKind,
        activity_slug: activityMode.slug,
        channel_code: reservation.channel_code,
        guideAssignment: assignment
      },
      options
    );
    if (previousDepartureId && !retainedDeparture) {
      const { rows: [remaining] } = await client.query(
        `SELECT count(*)::int AS count FROM ops.reservation_items WHERE departure_id=$1 AND cancelled_at IS NULL`,
        [previousDepartureId]
      );
      if (!remaining.count) {
        await client.query(`UPDATE ops.departures SET status='cancelled', cancelled_at=COALESCE(cancelled_at,now()), updated_at=now() WHERE id=$1`,
          [previousDepartureId]);
        await client.query(
          `UPDATE ops.departure_assignments SET assignment_status='withdrawn', superseded_at=COALESCE(superseded_at,now())
           WHERE departure_id=$1 AND superseded_at IS NULL AND assignment_status IN ('proposed','accepted')`,
          [previousDepartureId]
        );
      }
    }
  } else {
    const changedSchedule = new Date(merged.requested_start).getTime() !== new Date(existing.requested_start).getTime() ||
      merged.requested_start_is_tentative !== existing.requested_start_is_tentative ||
      merged.duration_minutes !== existing.duration_minutes || merged.language !== existing.language ||
      merged.activity_id !== existing.activity_id;
    if ((changedSchedule || body.guideAssignment) && currentAssignment?.guideId && !existing.cancelled_at) {
      const { rows: [guide] } = await client.query(
        `SELECT id, display_name, languages FROM ops.guides WHERE id = $1 AND is_active`,
        [currentAssignment.guideId]
      );
      if (guide) {
        const { rows: [departure] } = await client.query(`SELECT * FROM ops.departures WHERE id = $1`, [existing.departure_id]);
        await checkGuideWarnings(client, guide, departure, merged, options.confirmWarnings);
      }
    }
    if (options.departureCost) {
      await persistDepartureCost(client, { ...currentAssignment, departureId: existing.departure_id },
        options.departureCost, { allowChange: body.version != null && body.replaceDepartureCost === true });
    }
  }
  await client.query(`UPDATE ops.reservations SET row_version = row_version + 1, updated_at = now() WHERE id = $1`, [
    reservationId
  ]);
  await refreshReservationAggregates(client, reservationId);
  await completeNotificationWatch(
    client,
    actor,
    notificationBefore,
    await departureIdsForReservation(client, reservationId)
  );
  return getReservationBundle(client, reservationId);
}

export async function cancelItem(client, actor, reservationId, itemId) {
  const before = await client.query(
    `SELECT * FROM ops.reservation_items WHERE id = $1 AND reservation_id = $2 AND cancelled_at IS NULL FOR UPDATE`,
    [itemId, reservationId]
  );
  if (!before.rows[0]) throw httpError(404, "Experiencia no encontrada o ya cancelada.");
  const notificationBefore = await loadOperationalSnapshots(
    client,
    [before.rows[0].departure_id].filter(Boolean)
  );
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
  await completeNotificationWatch(client, actor, notificationBefore, [before.rows[0].departure_id]);
  return getReservationBundle(client, reservationId);
}

export async function cancelReservation(client, actor, id) {
  const current = await client.query(`SELECT * FROM ops.reservations WHERE id = $1 FOR UPDATE`, [id]);
  if (!current.rows[0]) throw httpError(404, "Reserva no encontrada.");
  assertTransition("booking", current.rows[0].booking_status, "cancelled");
  const notificationBefore = await loadOperationalSnapshots(client, await departureIdsForReservation(client, id));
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
  await completeNotificationWatch(client, actor, notificationBefore, Object.keys(notificationBefore));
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
  const notificationBefore = await loadOperationalSnapshots(client, [item.departure_id, departureId].filter(Boolean));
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
  await completeNotificationWatch(client, actor, notificationBefore, [targetId]);
  return getReservationBundle(client, reservationId);
}

export async function unlinkItemDeparture(client, actor, reservationId, itemId) {
  const current = await client.query(
    `SELECT departure_id FROM ops.reservation_items WHERE id = $1 AND reservation_id = $2 FOR UPDATE`,
    [itemId, reservationId]
  );
  if (!current.rows[0]) throw httpError(404, "Experiencia no encontrada.");
  const notificationBefore = await loadOperationalSnapshots(client, [current.rows[0].departure_id]);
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
  await completeNotificationWatch(client, actor, notificationBefore, Object.keys(notificationBefore));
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
  if (query.pendingChannel === "1" || query.pendingChannel === "true" || query.channel === CHANNEL_PENDING_FILTER) {
    clauses.push(`r.channel_id IS NULL`);
  } else if (query.channel) {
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
     LEFT JOIN ops.channels ch ON ch.id = r.channel_id
     ${where}`,
    params
  );
  const list = await client.query(
    `SELECT r.id, r.public_code, r.external_code, r.booking_status, r.payment_ops_status, r.assignment_ops_status,
            r.currency, r.sale_amount, r.collected_amount, r.is_incomplete, r.updated_at, r.created_at, r.row_version,
            r.channel_id,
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
     LEFT JOIN ops.channels ch ON ch.id = r.channel_id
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
                WHEN lead.display_name IS NOT NULL THEN lead.display_name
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
         WHERE dp.departure_id = i.departure_id AND
           (dp.provider_id = i.responsible_provider_id OR
            dp.is_complementary AND i.responsible_provider_id IS NULL AND
            (i.responsible_kind = 'provider' OR d.requires_guide = false AND i.responsible_kind <> 'none'))
         ORDER BY dp.id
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
    `SELECT id, display_name, first_name, last_name FROM ops.guides WHERE is_active = true ORDER BY display_name`
  );
  return result.rows.map((row) => ({
    id: row.id,
    name: row.display_name,
    first_name: row.first_name,
    last_name: row.last_name,
    kind: "guide"
  }));
}

export async function listActiveProviders(client) {
  const result = await client.query(
    `SELECT id, name, contact_name FROM ops.providers WHERE is_active AND collaboration IN ('service','both') ORDER BY name`
  );
  return result.rows.map((row) => ({
    id: row.id,
    name: row.name,
    contact_name: row.contact_name,
    kind: "provider"
  }));
}

function guideCollectionInstruction(reservation, guideId) {
  const assignedToThisGuide =
    reservation.collection_payee === "guide" &&
    reservation.collection_guide_id &&
    String(reservation.collection_guide_id) === String(guideId);
  if (reservation.collection_payee === "undecided" || reservation.cash_to_guide === "undecided") {
    return { kind: "undefined", message: "Consultar con administración", amount: null, currency: null };
  }
  if (!assignedToThisGuide) {
    return { kind: "none", message: "No debés cobrarle al pasajero", amount: null, currency: null };
  }
  if (reservation.passenger_cash_due == null) {
    return {
      kind: "undefined",
      message: "Consultar con administración",
      amount: null,
      currency: null
    };
  }
  const currency = reservation.passenger_cash_currency || reservation.currency || "USD";
  return {
    kind: "charge",
    message: "Debés cobrarle al pasajero",
    amount: reservation.passenger_cash_due,
    currency
  };
}

// Privacy boundary for the guide role. Keep this as an explicit allowlist: never spread
// reservation, customer, channel or finance rows into a guide-facing response.
export function projectGuideAssignment(row, guideId) {
  const ops = derivedOpsStatus(row);
  return {
    itemId: row.id,
    reservationId: row.reservation_id,
    customerFirstName: row.customer_first_name || null,
    customerLastName: row.customer_last_name || null,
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

// Read permissions follow the current departure relation, not an item snapshot.
function guideParticipation(departure, id, { leadOnly = false } = {}) {
  return `EXISTS (
    SELECT 1 FROM ops.departure_assignments ga
    WHERE ga.departure_id = ${departure} AND ga.guide_id = ${id} AND ga.superseded_at IS NULL
      ${leadOnly ? "AND ga.assignment_role = 'lead'" : ""}
      AND (ga.assignment_status IN ('proposed', 'accepted') ${leadOnly ? "" : `OR
        ga.assignment_status = 'completed' AND (
          ga.assignment_role <> 'lead' OR NOT EXISTS (
            SELECT 1 FROM ops.departure_assignments live
            WHERE live.departure_id = ga.departure_id AND live.assignment_role = 'lead'
              AND live.superseded_at IS NULL AND live.assignment_status IN ('proposed', 'accepted')
          )
        )`})
  )`;
}

export function normalizeOpsObservation(value) {
  if (value == null || value === "") return null;
  const text = String(value).trim();
  if (!text) return null;
  if (text.length > 500) throw httpError(400, "La observación es demasiado larga.");
  return text;
}

export function canGuideRecordResult(item, now = Date.now()) {
  if (item?.cancelled_at || item?.ops_status === "cancelled") return false;
  const start = item?.departure_starts_at || item?.requested_start || item?.startsAt;
  if (!start) return true;
  const at = new Date(start).getTime();
  return !Number.isNaN(at) && at <= now;
}

export function assertGuideCanRecordResult(item, opsStatus, now = Date.now()) {
  if (!GUIDE_OPS_STATUSES.includes(opsStatus)) {
    throw httpError(403, "El guía solo puede marcar Realizada o No show.");
  }
  if (item?.cancelled_at || item?.ops_status === "cancelled") {
    throw httpError(409, "No se puede registrar el resultado de una actividad cancelada.");
  }
  if (!canGuideRecordResult(item, now)) {
    throw httpError(409, "No se puede marcar Realizada ni No show en una actividad futura.");
  }
}

export async function getGuideActivityDetail(client, guideId, activityId) {
  const { rows: [departure] } = await client.query(
    `SELECT d.id, d.starts_at, d.starts_at_is_tentative, d.duration_minutes, d.language, d.status,
            d.meeting_point, a.id AS activity_id, a.name AS activity_name, a.slug AS activity_slug,
            a.operation_kind, a.default_duration_minutes, a.is_public_catalog,
            notice.message AS notice_message,
            EXISTS (
              SELECT 1
              FROM ops.reservation_items viator_item
              JOIN ops.reservations viator_reservation ON viator_reservation.id = viator_item.reservation_id
              JOIN ops.channels viator_channel ON viator_channel.id = viator_reservation.channel_id
              WHERE viator_item.departure_id = d.id AND viator_item.cancelled_at IS NULL
                AND viator_channel.code = 'viator'
            ) AS has_viator
     FROM ops.departures d
     JOIN ops.activities a ON a.id = d.activity_id
     LEFT JOIN LATERAL (
       SELECT n.message
       FROM ops.activity_ops_notices n
       WHERE n.activity_id = a.id AND n.is_active = true
       ORDER BY n.updated_at DESC, n.id
       LIMIT 1
     ) notice ON true
     WHERE d.id = $2::uuid AND ${guideParticipation("d.id", "$1")}
     LIMIT 1`,
    [guideId, activityId]
  );
  if (!departure) return null;
  const { rows } = await client.query(
    `SELECT i.id, i.language, i.requested_start, i.requested_start_is_tentative, i.duration_minutes,
            i.adult_count, i.child_count, i.passenger_count, i.start_location_kind,
            i.meeting_point, i.pickup_point, i.ops_status, i.cancelled_at, i.row_version,
            last_ops.observation AS last_observation,
            r.id AS reservation_id, r.booking_status, r.cash_to_guide, r.collection_payee,
            r.collection_guide_id, r.passenger_cash_due, r.passenger_cash_currency, r.currency,
            c.first_name AS customer_first_name, c.last_name AS customer_last_name
     FROM ops.reservation_items i
     JOIN ops.reservations r ON r.id = i.reservation_id
     LEFT JOIN ops.customers c ON c.id = r.customer_id
     LEFT JOIN LATERAL (
       SELECT e.payload->>'observation' AS observation
       FROM ops.reservation_events e
       WHERE e.item_id = i.id AND e.event_type = 'ops_status_changed'
         AND COALESCE(e.payload->>'observation', '') <> ''
       ORDER BY e.created_at DESC
       LIMIT 1
     ) last_ops ON true
     WHERE i.departure_id = $1 AND i.cancelled_at IS NULL AND r.booking_status <> 'cancelled'
     ORDER BY i.created_at, i.id`,
    [departure.id]
  );
  const statuses = rows.map((row) => derivedOpsStatus({
    ...row,
    requested_start: departure.starts_at || row.requested_start,
    requested_start_is_tentative: departure.starts_at
      ? departure.starts_at_is_tentative
      : row.requested_start_is_tentative,
    duration_minutes: departure.duration_minutes ?? row.duration_minutes
  }));
  const uniqueStatuses = [...new Set(statuses)];
  const opsStatus = uniqueStatuses.length === 1 ? uniqueStatuses[0] : "mixed";
  const resultTiming = {
    requested_start: departure.starts_at,
    cancelled_at: null,
    ops_status: null
  };
  const activityCanRecord = canGuideRecordResult(resultTiming);
  const reservations = rows.map((row) => {
    const passengerCount = row.adult_count != null || row.child_count != null
      ? Number(row.adult_count || 0) + Number(row.child_count || 0)
      : row.passenger_count;
    const derived = derivedOpsStatus({
      ...row,
      requested_start: departure.starts_at || row.requested_start,
      requested_start_is_tentative: departure.starts_at
        ? departure.starts_at_is_tentative
        : row.requested_start_is_tentative,
      duration_minutes: departure.duration_minutes ?? row.duration_minutes
    });
    return {
      itemId: row.id,
      version: row.row_version,
      customerName: [row.customer_first_name, row.customer_last_name].filter(Boolean).join(" ") || "Pasajero",
      passengerCount,
      startLocationKind: row.start_location_kind || "unset",
      meetingPoint: row.start_location_kind === "meeting" ? row.meeting_point || MEETING_POINT_LABEL : null,
      pickupPoint: row.start_location_kind === "pickup" ? row.pickup_point : null,
      opsStatus: derived,
      opsStatusLabel: ITEM_OPS_LABELS[derived] || derived,
      opsStatusColor: ITEM_OPS_COLORS[derived] || null,
      canRecordResult: canGuideRecordResult({
        ...row,
        requested_start: departure.starts_at || row.requested_start
      }),
      lastObservation: row.last_observation || null,
      collection: guideCollectionInstruction(row, guideId)
    };
  });
  const locations = [...new Set(reservations.map((reservation) =>
    reservation.startLocationKind === "meeting" ? reservation.meetingPoint
      : reservation.startLocationKind === "pickup" ? reservation.pickupPoint : null
  ).filter(Boolean))];
  const durationMinutes = departure.duration_minutes ?? departure.default_duration_minutes;
  const operationKind = departure.operation_kind === "regular" &&
    departure.activity_slug === REGULAR_WALKING_SLUG && departure.has_viator ? "private" : departure.operation_kind;
  return {
    id: departure.id,
    activityName: departure.activity_name,
    activitySlug: departure.activity_slug,
    startsAt: departure.starts_at,
    startsAtIsTentative: departure.starts_at_is_tentative,
    durationMinutes,
    language: departure.language || rows[0]?.language || null,
    operationKind,
    passengerCount: reservations.some((reservation) => reservation.passengerCount == null)
      ? null
      : reservations.reduce((sum, reservation) => sum + Number(reservation.passengerCount), 0),
    startLocation: locations.length === 1 ? locations[0] : locations.length > 1 ? "Múltiples lugares de inicio" : null,
    opsStatus,
    opsStatusLabel: opsStatus === "mixed" ? "Estados mixtos" : ITEM_OPS_LABELS[opsStatus] || opsStatus,
    opsStatusColor: opsStatus === "mixed" ? null : ITEM_OPS_COLORS[opsStatus] || null,
    notice: departure.notice_message || null,
    publicUrl: departure.is_public_catalog ? publicExperienceUrlEs(departure.activity_slug) : null,
    canRecordResult: activityCanRecord,
    reservations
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
            r.public_code, r.payment_ops_status, r.cash_to_guide, r.collection_payee, r.collection_guide_id,
            r.passenger_cash_due, r.passenger_cash_currency, r.currency,
            c.first_name AS customer_first_name, c.last_name AS customer_last_name,
            n.message AS notice_message
     FROM ops.reservation_items i
     JOIN ops.reservations r ON r.id = i.reservation_id
     JOIN ops.activities a ON a.id = i.activity_id
     LEFT JOIN ops.customers c ON c.id = r.customer_id
     LEFT JOIN ops.activity_ops_notices n ON n.activity_id = i.activity_id AND n.is_active = true
     WHERE i.cancelled_at IS NULL AND ${guideParticipation("i.departure_id", "$1", { leadOnly: true })}
     ORDER BY i.requested_start NULLS LAST, i.created_at`,
    [guideId]
  );
  const items = result.rows.map((row) => projectGuideAssignment(row, guideId));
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

export async function updateItemOpsStatus(
  client,
  actor,
  reservationId,
  itemId,
  opsStatus,
  { asGuideId = null, observation = null, version = undefined, now = Date.now() } = {}
) {
  if (!ITEM_OPS_STATUSES.includes(opsStatus)) throw httpError(400, "Estado operativo inválido.");
  const note = normalizeOpsObservation(observation);
  const itemRes = await client.query(
    `SELECT i.*, d.starts_at AS departure_starts_at
     FROM ops.reservation_items i
     LEFT JOIN ops.departures d ON d.id = i.departure_id
     WHERE i.id = $1 AND i.reservation_id = $2
     FOR UPDATE OF i`,
    [itemId, reservationId]
  );
  const existing = itemRes.rows[0];
  if (!existing) throw httpError(404, "Experiencia no encontrada.");
  if (version != null && Number(version) !== Number(existing.row_version)) {
    throw httpError(409, "La actividad fue modificada por otro usuario. Actualizá e intentá de nuevo.");
  }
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
    assertGuideCanRecordResult(existing, opsStatus, now);
  }
  const from = existing.ops_status || "pending_confirmation";
  if (from === opsStatus && !note) return getReservationBundle(client, reservationId);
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
    payload: { from, to: opsStatus, observation: note, actorRole: asGuideId ? "guide" : actor.role || "admin" }
  });
  await client.query(`UPDATE ops.reservations SET row_version = row_version + 1, updated_at = now() WHERE id = $1`, [
    reservationId
  ]);
  if (asGuideId && GUIDE_OPS_STATUSES.includes(opsStatus)) {
    const { rows: [activity] } = await client.query(`SELECT name FROM ops.activities WHERE id = $1`, [existing.activity_id]);
    await notifyOpsResult(client, actor, {
      activityName: activity?.name,
      startsAt: existing.departure_starts_at || existing.requested_start,
      departureId: existing.departure_id,
      result: opsStatus
    });
  }
  return getReservationBundle(client, reservationId);
}

export async function recordGuideActivityResults(client, actor, guideId, activityId, body = {}, { now = Date.now() } = {}) {
  const owned = await getGuideActivityDetail(client, guideId, activityId);
  if (!owned) throw httpError(404, "La actividad ya no está disponible en tu agenda.");
  const markAll = body.markAll === "completed" || body.markAll === true;
  if (!markAll && !body.itemId) throw httpError(400, "Indicá la reserva a actualizar.");
  const opsStatus = markAll ? "completed" : body.opsStatus;
  const { rows } = await client.query(
    `SELECT i.id, i.reservation_id, i.row_version, i.ops_status, i.cancelled_at, i.requested_start,
            d.starts_at AS departure_starts_at
     FROM ops.reservation_items i
     JOIN ops.reservations r ON r.id = i.reservation_id
     JOIN ops.departures d ON d.id = i.departure_id
     WHERE i.departure_id = $1 AND i.cancelled_at IS NULL AND r.booking_status <> 'cancelled'
     FOR UPDATE OF i`,
    [activityId]
  );
  const selected = markAll ? rows : rows.filter((row) => String(row.id) === String(body.itemId));
  if (!selected.length) throw httpError(404, "La reserva no pertenece a esta actividad.");
  for (const row of selected) {
    if (markAll && row.ops_status === "completed") continue;
    const expected = markAll
      ? body.versions?.[row.id]
      : body.version;
    await updateItemOpsStatus(client, actor, row.reservation_id, row.id, opsStatus, {
      asGuideId: guideId,
      observation: body.observation,
      version: expected,
      now
    });
  }
  return getGuideActivityDetail(client, guideId, activityId);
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

function mapAgendaRow(row, now) {
  const cancelled = Boolean(row.cancelled_at) || row.ops_status === "cancelled" ||
    row.booking_status === "cancelled" || row.departure_status === "cancelled";
  const ops = cancelled ? "cancelled" : derivedOpsStatus({
    ...row,
    requested_start: row.departure_starts_at || row.requested_start,
    duration_minutes: row.departure_duration_minutes ?? row.duration_minutes,
    requested_start_is_tentative: row.departure_starts_at
      ? row.departure_starts_at_is_tentative : row.requested_start_is_tentative
  }, now);
  const assignedGuideName = row.assigned_guide_name || null;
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
    channelCode: row.channel_code || null,
    channelName: row.channel_name || CHANNEL_PENDING_LABEL,
    customerName: [row.customer_first_name, row.customer_last_name].filter(Boolean).join(" ") || null,
    activityName: row.activity_name,
    activitySlug: row.activity_slug,
    requestedStart: row.requested_start,
    requestedDate: row.departure_starts_at ? ymdInOpsTz(row.departure_starts_at) : localDateForItem(row),
    localTime: localTimeForItem(row),
    durationMinutes: row.duration_minutes,
    language: row.departure_language || row.language || null,
    passengerCount: paxFromItem(row),
    startLocationKind: row.start_location_kind || "unset",
    meetingPoint: row.start_location_kind === "meeting" ? row.meeting_point || MEETING_POINT_LABEL : null,
    pickupPoint: row.start_location_kind === "pickup" ? row.pickup_point : null,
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
    scheduledStart: (row.departure_starts_at ? !row.departure_starts_at_is_tentative : !row.requested_start_is_tentative)
      ? row.departure_starts_at || row.requested_start : null,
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
    const channels = [...new Set(members.map((item) => item.channelName).filter(Boolean))];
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
      channelLabel: channels.length > 1 ? "Varios canales" : channels[0] || null,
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

export async function listAgendaItems(client, query = {}, { owner, now } = {}) {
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
  if (owner) {
    params.push(owner.id);
    const ref = `$${params.length}`;
    clauses.push(owner.kind === "guide" ? guideParticipation("i.departure_id", ref) : `(
      i.departure_id IS NULL AND i.responsible_provider_id = ${ref}
      OR EXISTS (
        SELECT 1 FROM ops.departure_providers dp
        WHERE dp.departure_id = i.departure_id AND dp.provider_id = ${ref} AND dp.is_complementary
      )
      OR EXISTS (
        SELECT 1 FROM ops.reservation_items primary_item
        WHERE primary_item.departure_id = i.departure_id AND primary_item.responsible_provider_id = ${ref}
          AND (primary_item.cancelled_at IS NULL OR NOT EXISTS (
            SELECT 1 FROM ops.reservation_items active_item
            WHERE active_item.departure_id = i.departure_id AND active_item.cancelled_at IS NULL
          ))
      )
    )`);
  }
  const result = await client.query(
    `SELECT i.*, a.slug AS activity_slug, a.name AS activity_name,
            r.public_code, r.payment_ops_status, r.booking_status,
            ch.code AS channel_code, ch.name AS channel_name,
            d.starts_at AS departure_starts_at, d.status AS departure_status, d.language AS departure_language,
            d.duration_minutes AS departure_duration_minutes, d.starts_at_is_tentative AS departure_starts_at_is_tentative,
            c.first_name AS customer_first_name, c.last_name AS customer_last_name,
            lead.guide_id AS assigned_guide_id, lead.display_name AS assigned_guide_name,
            prov.provider_id AS assigned_provider_id, prov.provider_name AS assigned_provider_name
     FROM ops.reservation_items i
     JOIN ops.activities a ON a.id = i.activity_id
     JOIN ops.reservations r ON r.id = i.reservation_id
     LEFT JOIN ops.channels ch ON ch.id = r.channel_id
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
       WHERE dp.departure_id = i.departure_id AND
         (dp.provider_id = i.responsible_provider_id OR
          dp.is_complementary AND i.responsible_provider_id IS NULL AND
          (i.responsible_kind = 'provider' OR d.requires_guide = false AND i.responsible_kind <> 'none'))
       ORDER BY dp.id
       LIMIT 1
     ) prov ON true
     WHERE (${clauses.join(") AND (")})
     ORDER BY COALESCE(d.starts_at, i.requested_start) NULLS LAST, i.created_at, i.id
     ${bounded || owner ? "" : "LIMIT 500"}`,
    params
  );
  return result.rows.map((row) => mapAgendaRow(row, now));
}

// Separate projection for the future guide calendar. Administrative additions to the
// Agenda DTO must never become visible to guides unless explicitly allowed here.
export function projectGuideScheduleActivity(row) {
  return {
    id: row.slotKey,
    departureId: row.departureId,
    activityName: row.activityName,
    activitySlug: row.activitySlug,
    requestedDate: row.requestedDate,
    localTime: row.localTime,
    date: row.requestedDate,
    time: row.localTime,
    language: row.language,
    passengerCount: row.passengerCount,
    startLocationKind: row.startLocationKind,
    meetingPoint: row.meetingPoint,
    pickupPoint: row.pickupPoint,
    opsStatus: row.opsStatus,
    opsStatusLabel: row.opsStatusLabel,
    opsStatusColor: row.opsStatusColor,
    customers: [...new Set(row.reservations.map(({ customerName }) => customerName).filter(Boolean))]
  };
}

export async function listResponsibleActivities(client, owner, query = {}, { now = Date.now(), administrative = false } = {}) {
  const { period = "upcoming", from, to, status } = query;
  if (!["upcoming", "past", "all"].includes(period)) throw httpError(400, "Período inválido.");
  if (status !== undefined && status !== "mixed" && !ITEM_OPS_STATUSES.includes(status)) {
    throw httpError(400, "Estado operativo inválido.");
  }
  if (from !== undefined) validateAgendaDate(from);
  if (to !== undefined) validateAgendaDate(to);
  if (from && to && from > to) throw httpError(400, "La fecha final debe ser posterior o igual a la inicial.");

  // Query complete departures first, so filters never remove members or skew passenger totals.
  const raw = await listAgendaItems(client, {}, { owner, now });
  const groups = groupAgendaItems(raw);
  const statuses = new Map();
  for (const row of raw) {
    if (!statuses.has(row.slotKey)) statuses.set(row.slotKey, new Set());
    if (!row.cancelled) statuses.get(row.slotKey).add(row.opsStatus);
  }
  const needsReview = (row) => statuses.get(row.slotKey).has("pending_review");
  const today = ymdInOpsTz(now);
  const inFuture = (row) => row.scheduledStart ? new Date(row.scheduledStart).getTime() >= now
    : Boolean(row.requestedDate && row.requestedDate >= today);
  const isUpcoming = (row) => inFuture(row) && !["cancelled", "completed", "no_show", "pending_review"].includes(row.opsStatus)
    && !needsReview(row);
  const summary = groups.reduce((acc, row) => {
    if (isUpcoming(row)) { acc.upcoming++; acc.upcomingPassengers += Number(row.passengerCount || 0); }
    if (row.opsStatus === "completed") acc.completed++;
    if (needsReview(row)) acc.pendingReview++;
    return acc;
  }, { upcoming: 0, completed: 0, upcomingPassengers: 0, pendingReview: 0 });
  const items = groups.filter((row) =>
    (period === "all" || (period === "upcoming" ? isUpcoming(row) :
      row.requestedDate && (!inFuture(row) || needsReview(row) || ["completed", "no_show"].includes(row.opsStatus)))) &&
    (!from || row.requestedDate && row.requestedDate >= from) &&
    (!to || row.requestedDate && row.requestedDate <= to) &&
    (!status || row.opsStatus === status || row.opsStatus === "mixed" && statuses.get(row.slotKey).has(status))
  ).map((row) => {
    if (owner.kind === "guide" && !administrative) return projectGuideScheduleActivity(row);
    return {
      id: row.slotKey, departureId: row.departureId, date: row.requestedDate, time: row.localTime,
      activityName: row.activityName, activitySlug: row.activitySlug,
      requestedDate: row.requestedDate, localTime: row.localTime,
      language: row.language, passengerCount: row.passengerCount,
      opsStatus: row.opsStatus, opsStatusLabel: row.opsStatusLabel,
      opsStatusColor: row.opsStatusColor, channelLabel: row.channelLabel,
      ...(administrative && {
        reservations: [...new Map(row.reservations.map(({ reservationId, itemId, publicCode }) =>
          [reservationId, { reservationId, itemId, publicCode }])).values()]
      })
    };
  });
  if (owner.kind !== "guide") delete summary.pendingReview;
  return { items, summary };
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

export async function createOpsNotice(client, body, actor = null) {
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
  if (created.rows[0]?.is_active) await notifyNoticeChange(client, actor, body.activityId);
  return created.rows[0];
}

export async function updateOpsNotice(client, id, body, actor = null) {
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
  if (message !== existing.rows[0].message || isActive !== existing.rows[0].is_active) {
    await notifyNoticeChange(client, actor, existing.rows[0].activity_id);
  }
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

export async function findCompatibleDepartures(client, raw, { exceptItemId = null } = {}) {
  if (!raw?.activityId && !raw?.activity_id) return [];
  const activityId = raw.activityId || raw.activity_id;
  const { rows: [activity] } = await client.query(`SELECT * FROM ops.activities WHERE id = $1`, [activityId]);
  const channelCode = raw.channelCode || raw.channel_code;
  if (!activity || effectiveOperationKind(activity, channelCode) !== "regular") return [];
  const item = raw.activity_id ? raw : itemFromBody({ ...raw, activityId }, {
    currency: raw.currency || activity.default_currency,
    pricingKind: raw.pricingKind || activity.pricing_kind
  });
  if (!item.requested_start || item.requested_start_is_tentative || !item.language) return [];
  let excludedDepartureId = null;
  if (exceptItemId) {
    const own = await client.query(`SELECT departure_id FROM ops.reservation_items WHERE id = $1`, [exceptItemId]);
    excludedDepartureId = own.rows[0]?.departure_id || null;
  }
  const result = await client.query(
    `SELECT d.*, a.name AS activity_name,
            lead.guide_id, lead.guide_name, lead.guide_active, lead.guide_languages, lead.guide_activity_ok,
            primary_provider.provider_id, primary_provider.provider_name,
            primary_provider.provider_active, primary_provider.provider_collaboration,
            COALESCE(occupancy.passengers, 0)::int AS occupied,
            COALESCE(occupancy.reservations, 0)::int AS reservation_count,
            locations.meeting_points, locations.pickup_points
     FROM ops.departures d
     JOIN ops.activities a ON a.id = d.activity_id
     LEFT JOIN LATERAL (
       SELECT da.guide_id, g.display_name AS guide_name, g.is_active AS guide_active,
              g.languages AS guide_languages,
              EXISTS (
                SELECT 1 FROM ops.guide_activities ga
                WHERE ga.guide_id = g.id AND ga.activity_id = d.activity_id
              ) AS guide_activity_ok
       FROM ops.departure_assignments da JOIN ops.guides g ON g.id = da.guide_id
       WHERE da.departure_id = d.id AND da.superseded_at IS NULL AND da.assignment_role = 'lead'
         AND da.assignment_status IN ('proposed', 'accepted') LIMIT 1
     ) lead ON true
     LEFT JOIN LATERAL (
       SELECT dp.provider_id, p.name AS provider_name, p.is_active AS provider_active,
              p.collaboration AS provider_collaboration
       FROM ops.departure_providers dp JOIN ops.providers p ON p.id = dp.provider_id
       WHERE dp.departure_id = d.id AND (
         dp.is_complementary = false OR EXISTS (
           SELECT 1 FROM ops.reservation_items primary_item
           WHERE primary_item.departure_id=d.id AND primary_item.cancelled_at IS NULL
             AND primary_item.responsible_provider_id=dp.provider_id
         )
       )
       ORDER BY dp.is_complementary, dp.id LIMIT 1
     ) primary_provider ON true
     LEFT JOIN LATERAL (
       SELECT COALESCE(SUM(CASE WHEN i.adult_count IS NOT NULL OR i.child_count IS NOT NULL
                    THEN COALESCE(i.adult_count,0)+COALESCE(i.child_count,0)
                    ELSE COALESCE(i.passenger_count,0) END),0) AS passengers,
              count(DISTINCT i.reservation_id) AS reservations
       FROM ops.reservation_items i JOIN ops.reservations r ON r.id = i.reservation_id
       WHERE i.departure_id = d.id AND i.cancelled_at IS NULL AND r.booking_status <> 'cancelled'
         AND ($4::uuid IS NULL OR i.id <> $4)
     ) occupancy ON true
     LEFT JOIN LATERAL (
       SELECT array_remove(array_agg(DISTINCT NULLIF(btrim(i.meeting_point),'')), NULL) AS meeting_points,
              array_remove(array_agg(DISTINCT NULLIF(btrim(i.pickup_point),'')), NULL) AS pickup_points,
              array_remove(array_agg(DISTINCT i.start_location_kind), NULL) AS start_kinds
       FROM ops.reservation_items i
       WHERE i.departure_id = d.id AND i.cancelled_at IS NULL AND ($4::uuid IS NULL OR i.id <> $4)
     ) locations ON true
     WHERE d.activity_id = $1 AND d.language = $2 AND d.starts_at = $3::timestamptz
       AND d.starts_at_is_tentative = false AND d.status IN ('scheduled', 'confirmed')
       AND d.starts_at >= now()
       AND ($5::uuid IS NULL OR d.id <> $5)
       AND (
         NOT EXISTS (SELECT 1 FROM ops.reservation_items any_item WHERE any_item.departure_id=d.id)
         OR EXISTS (
           SELECT 1 FROM ops.reservation_items active_item
           JOIN ops.reservations active_reservation ON active_reservation.id=active_item.reservation_id
           WHERE active_item.departure_id=d.id AND active_item.cancelled_at IS NULL
             AND active_reservation.booking_status <> 'cancelled'
             AND active_item.ops_status NOT IN ('completed','no_show','cancelled')
         )
       )
       AND NOT EXISTS (
         SELECT 1 FROM ops.reservation_items closed
         WHERE closed.departure_id = d.id AND closed.cancelled_at IS NULL
           AND closed.ops_status IN ('completed', 'no_show', 'cancelled')
       )
       AND NOT EXISTS (
         SELECT 1
         FROM ops.reservation_items private_item
         JOIN ops.reservations private_reservation ON private_reservation.id = private_item.reservation_id
         JOIN ops.channels private_channel ON private_channel.id = private_reservation.channel_id
         WHERE private_item.departure_id = d.id AND private_item.cancelled_at IS NULL
           AND a.slug = $6 AND private_channel.code = 'viator'
       )
     ORDER BY d.created_at, d.id`,
    [activityId, item.language, item.requested_start, exceptItemId, excludedDepartureId, REGULAR_WALKING_SLUG]
  );
  return shapeCompatibleDepartures(result.rows, item);
}

const COMPATIBLE_DEPARTURES_SELECT = `SELECT d.*, a.name AS activity_name,
            lead.guide_id, lead.guide_name, lead.guide_active, lead.guide_languages, lead.guide_activity_ok,
            primary_provider.provider_id, primary_provider.provider_name,
            primary_provider.provider_active, primary_provider.provider_collaboration,
            COALESCE(occupancy.passengers, 0)::int AS occupied,
            COALESCE(occupancy.reservations, 0)::int AS reservation_count,
            locations.meeting_points, locations.pickup_points, locations.start_kinds
     FROM ops.departures d
     JOIN ops.activities a ON a.id = d.activity_id
     LEFT JOIN LATERAL (
       SELECT da.guide_id, g.display_name AS guide_name, g.is_active AS guide_active,
              g.languages AS guide_languages,
              EXISTS (
                SELECT 1 FROM ops.guide_activities ga
                WHERE ga.guide_id = g.id AND ga.activity_id = d.activity_id
              ) AS guide_activity_ok
       FROM ops.departure_assignments da JOIN ops.guides g ON g.id = da.guide_id
       WHERE da.departure_id = d.id AND da.superseded_at IS NULL AND da.assignment_role = 'lead'
         AND da.assignment_status IN ('proposed', 'accepted') LIMIT 1
     ) lead ON true
     LEFT JOIN LATERAL (
       SELECT dp.provider_id, p.name AS provider_name, p.is_active AS provider_active,
              p.collaboration AS provider_collaboration
       FROM ops.departure_providers dp JOIN ops.providers p ON p.id = dp.provider_id
       WHERE dp.departure_id = d.id AND (
         dp.is_complementary = false OR EXISTS (
           SELECT 1 FROM ops.reservation_items primary_item
           WHERE primary_item.departure_id=d.id AND primary_item.cancelled_at IS NULL
             AND primary_item.responsible_provider_id=dp.provider_id
         )
       )
       ORDER BY dp.is_complementary, dp.id LIMIT 1
     ) primary_provider ON true
     LEFT JOIN LATERAL (
       SELECT COALESCE(SUM(CASE WHEN i.adult_count IS NOT NULL OR i.child_count IS NOT NULL
                    THEN COALESCE(i.adult_count,0)+COALESCE(i.child_count,0)
                    ELSE COALESCE(i.passenger_count,0) END),0) AS passengers,
              count(DISTINCT i.reservation_id) AS reservations
       FROM ops.reservation_items i JOIN ops.reservations r ON r.id = i.reservation_id
       WHERE i.departure_id = d.id AND i.cancelled_at IS NULL AND r.booking_status <> 'cancelled'
     ) occupancy ON true
     LEFT JOIN LATERAL (
       SELECT array_remove(array_agg(DISTINCT NULLIF(btrim(i.meeting_point),'')), NULL) AS meeting_points,
              array_remove(array_agg(DISTINCT NULLIF(btrim(i.pickup_point),'')), NULL) AS pickup_points,
              array_remove(array_agg(DISTINCT i.start_location_kind), NULL) AS start_kinds
       FROM ops.reservation_items i
       WHERE i.departure_id = d.id AND i.cancelled_at IS NULL
     ) locations ON true`;

const COMPATIBLE_DEPARTURES_PREDICATE = `d.starts_at_is_tentative = false AND d.status IN ('scheduled', 'confirmed')
       AND d.starts_at >= now()
       AND (
         NOT EXISTS (SELECT 1 FROM ops.reservation_items any_item WHERE any_item.departure_id=d.id)
         OR EXISTS (
           SELECT 1 FROM ops.reservation_items active_item
           JOIN ops.reservations active_reservation ON active_reservation.id=active_item.reservation_id
           WHERE active_item.departure_id=d.id AND active_item.cancelled_at IS NULL
             AND active_reservation.booking_status <> 'cancelled'
             AND active_item.ops_status NOT IN ('completed','no_show','cancelled')
         )
       )
       AND NOT EXISTS (
         SELECT 1 FROM ops.reservation_items closed
         WHERE closed.departure_id = d.id AND closed.cancelled_at IS NULL
           AND closed.ops_status IN ('completed', 'no_show', 'cancelled')
       )
       AND NOT EXISTS (
         SELECT 1
         FROM ops.reservation_items private_item
         JOIN ops.reservations private_reservation ON private_reservation.id = private_item.reservation_id
         JOIN ops.channels private_channel ON private_channel.id = private_reservation.channel_id
         WHERE private_item.departure_id = d.id AND private_item.cancelled_at IS NULL
           AND a.slug = $4 AND private_channel.code = 'viator'
       )`;

function shapeCompatibleDepartures(rows, item) {
  const added = paxFromItem(item);
  if (added == null) return [];
  return rows.filter((departure) => {
    if (departure.capacity != null && departure.occupied + added > departure.capacity) return false;
    if (departure.guide_id && !departure.guide_active) return false;
    if (departure.guide_id && (!departure.guide_activity_ok ||
        !Array.isArray(departure.guide_languages) || !departure.guide_languages.includes(item.language))) return false;
    if (departure.provider_id &&
        (!departure.provider_active || !["service", "both"].includes(departure.provider_collaboration))) return false;
    return true;
  }).map((departure) => {
    const warnings = [];
    const meeting = normalizeOptionalText(item.meeting_point);
    const pickup = normalizeOptionalText(item.pickup_point);
    const kinds = departure.start_kinds || [];
    if (kinds.length && !kinds.includes(item.start_location_kind)) {
      warnings.push("La modalidad del lugar de inicio difiere de otras reservas de la salida.");
    }
    if (departure.meeting_points?.length && (!meeting || !departure.meeting_points.includes(meeting))) {
      warnings.push("El punto de encuentro difiere del de otras reservas de la salida.");
    }
    if (departure.pickup_points?.length && (!pickup || !departure.pickup_points.includes(pickup))) {
      warnings.push("El lugar de recogida difiere del de otras reservas de la salida.");
    }
    return {
      departureId: departure.id,
      activityId: departure.activity_id,
      activityName: departure.activity_name,
      startsAt: departure.starts_at,
      language: departure.language,
      capacity: departure.capacity,
      currentPassengers: departure.occupied,
      newPassengers: added,
      totalPassengers: departure.occupied + added,
      reservationCount: departure.reservation_count,
      responsibleKind: departure.guide_id ? "guide" : departure.provider_id ? "provider" : "pending",
      responsibleId: departure.guide_id || departure.provider_id || null,
      responsibleName: departure.guide_name || departure.provider_name || null,
      warnings
    };
  });
}

function slotKey(activityId, language, startsAt) {
  const ms = startsAt instanceof Date ? startsAt.getTime() : Date.parse(startsAt);
  return `${activityId}|${language}|${Number.isFinite(ms) ? ms : String(startsAt)}`;
}

/** One Neon round-trip for many import rows. Same filters as findCompatibleDepartures without exceptItemId. */
export async function findCompatibleDeparturesMany(client, raws = [], catalog = []) {
  if (!raws.length) return [];
  const catalogById = new Map((catalog || []).map((item) => [String(item.id), item]));
  const missingIds = [...new Set(raws.map((raw) => raw?.activityId || raw?.activity_id).filter(Boolean))]
    .filter((id) => !catalogById.has(String(id)))
    .filter((id) => /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(String(id)));
  if (missingIds.length) {
    const { rows } = await client.query(`SELECT * FROM ops.activities WHERE id = ANY($1::uuid[])`, [missingIds]);
    for (const row of rows) catalogById.set(String(row.id), row);
  }
  const prepared = raws.map((raw) => {
    const activityId = raw?.activityId || raw?.activity_id;
    const activity = catalogById.get(String(activityId));
    const channelCode = raw?.channelCode || raw?.channel_code;
    if (!activity || effectiveOperationKind(activity, channelCode) !== "regular") return { hits: [] };
    const item = raw?.activity_id ? raw : {
      activity_id: activityId,
      language: raw.language,
      requested_start: raw.requested_start,
      requested_start_is_tentative: raw.requested_start_is_tentative,
      passenger_count: raw.passenger_count,
      meeting_point: raw.meeting_point,
      pickup_point: raw.pickup_point,
      start_location_kind: raw.start_location_kind
    };
    if (!item.requested_start || item.requested_start_is_tentative || !item.language) return { hits: [] };
    return { item, activityId: activity.id };
  });
  const needed = prepared.filter((entry) => entry.item);
  if (!needed.length) return prepared.map((entry) => entry.hits || []);
  const activityIds = needed.map((entry) => entry.activityId);
  const languages = needed.map((entry) => entry.item.language);
  const starts = needed.map((entry) => entry.item.requested_start);
  const result = await client.query(
    `${COMPATIBLE_DEPARTURES_SELECT}
     WHERE (d.activity_id, d.language, d.starts_at) IN (
       SELECT u.activity_id, u.language, u.starts_at
       FROM unnest($1::uuid[], $2::text[], $3::timestamptz[]) AS u(activity_id, language, starts_at)
     )
       AND ${COMPATIBLE_DEPARTURES_PREDICATE}
     ORDER BY d.created_at, d.id`,
    [activityIds, languages, starts, REGULAR_WALKING_SLUG]
  );
  const grouped = new Map();
  for (const row of result.rows) {
    const key = slotKey(row.activity_id, row.language, row.starts_at);
    const list = grouped.get(key) || [];
    list.push(row);
    grouped.set(key, list);
  }
  return prepared.map((entry) => {
    if (!entry.item) return entry.hits || [];
    const rows = grouped.get(slotKey(entry.activityId, entry.item.language, entry.item.requested_start)) || [];
    return shapeCompatibleDepartures(rows, entry.item);
  });
}

export async function findGuideRecommendations(client, raw, { exceptItemId = null } = {}) {
  if (!raw?.activityId && !raw?.activity_id) return { selectedGuideId: null, selectedIssues: [], alternatives: [] };
  const activityId = raw.activityId || raw.activity_id;
  const { rows: [activity] } = await client.query(
    `SELECT id, default_duration_minutes FROM ops.activities WHERE id = $1`,
    [activityId]
  );
  if (!activity) return { selectedGuideId: null, selectedIssues: ["La experiencia no existe."], alternatives: [] };
  const item = raw.activity_id ? raw : itemFromBody({ ...raw, activityId }, {});
  const selected = parseResponsible(raw.guideAssignment || raw.responsible || "pending");
  const selectedGuideId = selected.guideId || null;
  const scheduled = item.requested_start_is_tentative ? null : item.requested_start;
  const durationMinutes = item.duration_minutes ?? activity.default_duration_minutes;
  let excludedDepartureId = null;
  if (exceptItemId) {
    const { rows: [own] } = await client.query(
      `SELECT departure_id FROM ops.reservation_items WHERE id = $1`,
      [exceptItemId]
    );
    excludedDepartureId = own?.departure_id || null;
  }
  const canCheckAvailability = Boolean(
    scheduled && Number.isSafeInteger(Number(durationMinutes)) && Number(durationMinutes) > 0
  );
  const { rows: guides } = await client.query(
    `SELECT g.id, g.display_name, g.is_active, g.usual_availability,
            COALESCE((
              SELECT jsonb_agg(jsonb_build_object('kind', b.kind, 'startsAt', b.starts_at, 'endsAt', b.ends_at))
              FROM ops.guide_availability b WHERE b.guide_id = g.id
            ), '[]'::jsonb) AS exceptions,
            EXISTS (
              SELECT 1 FROM ops.guide_activities ga
              WHERE ga.guide_id = g.id AND ga.activity_id = $1
            ) AS activity_ok,
            ($2::text = ANY(COALESCE(g.languages, ARRAY[]::text[]))) AS language_ok,
            CASE WHEN $3::timestamptz IS NULL OR COALESCE($4::int, 0) <= 0 THEN false ELSE NOT EXISTS (
              SELECT 1
              FROM ops.departure_assignments da
              JOIN ops.departures d ON d.id = da.departure_id
              JOIN ops.activities assigned_activity ON assigned_activity.id = d.activity_id
              WHERE da.guide_id = g.id AND da.superseded_at IS NULL
                AND da.assignment_status IN ('accepted','proposed')
                AND d.status NOT IN ('cancelled','completed')
                AND d.id IS DISTINCT FROM $5::uuid
                AND d.starts_at IS NOT NULL
                AND (
                  COALESCE(d.duration_minutes, assigned_activity.default_duration_minutes) IS NULL
                  AND (d.starts_at AT TIME ZONE 'America/Montevideo')::date =
                      ($3::timestamptz AT TIME ZONE 'America/Montevideo')::date
                  OR COALESCE(d.duration_minutes, assigned_activity.default_duration_minutes) IS NOT NULL
                  AND d.starts_at < $3::timestamptz + $4::int * interval '1 minute'
                  AND d.starts_at + COALESCE(d.duration_minutes, assigned_activity.default_duration_minutes) *
                      interval '1 minute' > $3::timestamptz
                )
            ) END AS no_overlap
     FROM ops.guides g
     ORDER BY g.display_name, g.id`,
    [activityId, item.language || "", scheduled, durationMinutes, excludedDepartureId]
  );
  const withAvailability = guides.map((guide) => {
    if (!canCheckAvailability) return { ...guide, availability_ok: false };
    const result = availabilityForInterval(guide.usual_availability, guide.exceptions, scheduled, durationMinutes);
    return { ...guide, availability_ok: result.state !== "unavailable" };
  });
  return {
    responsibleKind: selected.kind,
    ...buildGuideAdvice(withAvailability, {
      selectedGuideId,
      language: item.language,
      availabilityKnown: canCheckAvailability
    })
  };
}

async function resolveItemResponsible(client, item) {
  if (item.departure_id) {
    const lead = await liveLead(client, item.departure_id);
    if (lead) return parseResponsible(lead.guide_id);
    if (item.responsible_provider_id) return parseResponsible(`provider:${item.responsible_provider_id}`);
    if (item.responsible_kind !== "none") {
      const { rows: [provider] } = await client.query(
        `SELECT dp.provider_id, d.requires_guide FROM ops.departures d
         LEFT JOIN ops.departure_providers dp ON dp.departure_id = d.id AND dp.is_complementary
         WHERE d.id = $1 ORDER BY dp.id LIMIT 1`, [item.departure_id]);
      if (item.responsible_kind === "provider" || provider?.requires_guide === false) {
        return parseResponsible(provider?.provider_id ? `provider:${provider.provider_id}` : "provider");
      }
    }
  }
  return parseResponsible(item.responsible_kind === "none" || item.responsible_kind === "provider" ? item.responsible_kind : "pending");
}

function itemScheduleState(item, departure, now = Date.now()) {
  const tentative = Boolean(departure?.starts_at_is_tentative || item.requested_start_is_tentative);
  const startIso = tentative
    ? null
    : departure?.starts_at || item.requested_start || item.requestedStart || null;
  return classifyActivitySchedule({
    startIso,
    activityDate: item.requested_date || item.requestedDate || item.activityDate,
    activityTime: toHm(item.requested_time || item.requestedTime || item.activityTime),
    durationMinutes: departure?.duration_minutes ?? item.duration_minutes ?? item.durationMinutes,
    tentative
  }, now);
}

async function checkGuideWarnings(client, guide, departure, item, confirmed, policy = null) {
  const rules = policy || {
    skipCompatibility: false,
    requireCapability: true,
    requireLanguage: true,
    requireSchedule: true
  };
  const timeline = itemScheduleState(item, departure);
  const elapsed = timeline.kind === "past" || timeline.kind === "in_progress" || timeline.kind === "elapsed_date";
  if (rules.skipCompatibility || elapsed) return [];
  const scheduled = departure?.starts_at_is_tentative ? null : departure?.starts_at ||
    (item.requested_start_is_tentative ? null : item.requested_start);
  const qualification = await guideQualification(
    client,
    guide,
    item.activity_id,
    item.language || departure?.language
  );
  const issues = [];
  if (rules.requireCapability !== false && !qualification.activityOk) {
    issues.push("La experiencia no figura entre las capacidades del guía.");
  }
  if (rules.requireLanguage !== false && qualification.issues.some((issue) => /idioma/i.test(issue))) {
    issues.push("El idioma requerido no figura entre los idiomas del guía.");
  }
  if (issues.length) {
    throw Object.assign(httpError(409, "El guía seleccionado no es compatible con la actividad."), {
      code: "GUIDE_INCOMPATIBLE",
      warnings: issues
    });
  }
  if (rules.requireSchedule === false) return [];
  const warnings = await guideAssignmentWarnings(client, guide, departure, item, { scheduled });
  if (warnings.length && !confirmed) {
    throw Object.assign(httpError(409, "La asignación del guía requiere confirmar una excepción."), {
      code: "GUIDE_WARNINGS_CONFIRM", warnings
    });
  }
  return warnings;
}

async function assertActiveProvider(client, providerId) {
  const { rowCount } = await client.query(
    `SELECT id FROM ops.providers WHERE id::text = $1 AND is_active AND collaboration IN ('service','both') FOR SHARE`, [providerId]
  );
  if (!rowCount) throw httpError(400, "El proveedor no está activo para asignaciones operativas.");
}

export async function applyItemGuideAssignment(client, actor, reservationId, item, {
  confirmShared = false, confirmWarnings = false, departureCost = null, departureChoice = null,
  allowInactiveGuide = false, guidePolicy = null
} = {}) {
  if (itemIsCancelled(item)) return { ok: true, skipped: "cancelled" };
  let parsed = parseResponsible(item.guideAssignment || "pending");
  let assignmentCost = departureCost;
  let departureId = item.departure_id;
  if (!departureId && departureChoice?.mode === "join") {
    if (!departureChoice.departureId) throw httpError(400, "Elegí la salida compatible.");
    await client.query(
      `SELECT i.id FROM ops.reservation_items i
       WHERE i.departure_id=$1 AND i.cancelled_at IS NULL
       ORDER BY i.id FOR SHARE`,
      [departureChoice.departureId]
    );
    await client.query(`SELECT id FROM ops.departures WHERE id = $1 FOR UPDATE`, [departureChoice.departureId]);
    const compatible = await findCompatibleDepartures(client, { ...item, guideAssignment: item.guideAssignment }, {
      exceptItemId: item.id
    });
    const target = compatible.find((candidate) => String(candidate.departureId) === String(departureChoice.departureId));
    if (!target) {
      throw Object.assign(httpError(409, "La salida dejó de ser compatible. Revisá las coincidencias y volvé a confirmar."), {
        code: "DEPARTURE_NO_LONGER_COMPATIBLE"
      });
    }
    departureId = target.departureId;
    assignmentCost = null;
    if (target.responsibleKind === "guide") parsed = parseResponsible(target.responsibleId);
    else if (target.responsibleKind === "provider") parsed = parseResponsible(`provider:${target.responsibleId}`);
    await client.query(`UPDATE ops.reservation_items SET departure_id = $2, updated_at = now() WHERE id = $1`, [item.id, departureId]);
    await logReservationEvent(client, {
      reservationId, itemId: item.id, actorUserId: actor.id, eventType: "departure_linked",
      payload: { departureId, source: "compatible_suggestion" }
    });
  } else if (!departureId && departureChoice && departureChoice.mode !== "independent") {
    throw httpError(400, "La decisión sobre la salida compatible no es válida.");
  }
  if (assignmentCost && !parsed.guideId && !parsed.providerId) throw httpError(400, "Seleccioná un responsable para definir un costo por salida.");
  if (parsed.providerId !== null) await assertActiveProvider(client, parsed.providerId);
  if (item.id) {
    await client.query(`UPDATE ops.reservation_items SET responsible_kind = $2, responsible_provider_id = $3, updated_at = now() WHERE id = $1`, [
      item.id,
      parsed.kind,
      parsed.providerId
    ]);
  }
  if (parsed.kind === "pending" && departureChoice?.mode !== "join") {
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
  if (parsed.kind === "pending" && departureId) {
    await client.query(
      `UPDATE ops.reservation_items SET assignment_ops_status = 'unassigned', updated_at = now() WHERE id = $1`,
      [item.id]
    );
    return { ok: true, departureId };
  }

  if (!departureId) {
    const { rows: [activity] } = await client.query(
      `SELECT slug, operation_kind, default_capacity FROM ops.activities WHERE id = $1`, [item.activity_id]
    );
    const operationKind = item.operation_kind || effectiveOperationKind(activity, item.channel_code);
    const created = await createDeparture(client, {
      activityId: item.activity_id,
      language: item.language,
      startsAt: item.requested_start,
      startsAtIsTentative: item.requested_start_is_tentative,
      durationMinutes: item.duration_minutes,
      meetingPoint: item.meeting_point,
      capacity: operationKind === "private" ? paxFromItem(item) || activity.default_capacity || 4
        : activity?.default_capacity,
      currency: item.currency,
      requiresGuide: parsed.kind === "guide"
    });
    departureId = created.id;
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
      await client.query(
        `INSERT INTO ops.departure_providers (departure_id, provider_id, currency, is_complementary)
         VALUES ($1, $2, $3, false)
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
    await persistDepartureCost(client, { departureId, providerId: parsed.providerId }, assignmentCost);
    return { ok: true, departureId };
  }

  const guideId = parsed.guideId;
  const guide = await client.query(
    `SELECT id, display_name, languages, is_active FROM ops.guides WHERE id::text = $1 FOR UPDATE`,
    [guideId]
  );
  if (!guide.rows[0]) throw httpError(400, "Guía inválido.");
  if (!guide.rows[0].is_active && !allowInactiveGuide) throw httpError(400, "Guía inválido.");
  const { rows: [departure] } = await client.query(`SELECT * FROM ops.departures WHERE id = $1 FOR UPDATE`, [departureId]);
  const warnings = await checkGuideWarnings(client, guide.rows[0], departure, item, confirmWarnings, guidePolicy);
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
  await persistDepartureCost(client, { departureId, guideId }, assignmentCost);
  await client.query(
    `UPDATE ops.reservation_items SET assignment_ops_status = 'assigned', updated_at = now() WHERE id = $1`,
    [item.id]
  );
  await logReservationEvent(client, {
    reservationId,
    itemId: item.id,
    actorUserId: actor.id,
    eventType: "assignment_updated",
    payload: { guideId, departureId, availabilityException: warnings.length > 0 }
  });
  return { ok: true, departureId, guideId };
}

export { httpError };
