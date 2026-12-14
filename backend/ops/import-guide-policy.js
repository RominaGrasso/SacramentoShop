import {
  classifyActivitySchedule,
  durationMinutesFromRange,
  montevideoInstant,
  parseOpsDateTime
} from "./guide-availability.js";

const HISTORICAL_OPS = new Set(["completed", "no_show"]);
const INFORMED_OPS = new Set(["completed", "no_show", "cancelled", "pending_review"]);

export function isCancelledRecord(record = {}) {
  return record.bookingStatus === "cancelled" || record.opsStatus === "cancelled";
}

export function hasHistoricalOpsResult(record = {}) {
  return HISTORICAL_OPS.has(record.opsStatus) || HISTORICAL_OPS.has(record.bookingStatus);
}

export function isHistoricalRecord(record = {}) {
  return hasHistoricalOpsResult(record);
}

export function isPublicCatalogRecord(record = {}) {
  if (record.pendingOperational) return false;
  return record.isPublicCatalog === true;
}

export function parsePositiveMinutes(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 && n <= 24 * 60 ? n : null;
}

export function resolveImportDuration(record = {}, catalogMinutes = null) {
  const explicit = parsePositiveMinutes(record.durationMinutes ?? record.duration_minutes);
  if (explicit) return explicit;
  if (record.activityDate && record.activityTime && record.activityEndTime) {
    const fromRange = durationMinutesFromRange(
      record.activityDate,
      record.activityTime,
      record.activityEndTime,
      record.activityEndDate || null
    );
    if (fromRange) return fromRange;
  }
  return parsePositiveMinutes(catalogMinutes ?? record.catalogDurationMinutes);
}

function durationMinutesOf(record = {}) {
  return resolveImportDuration(record);
}

export function importActivitySchedule(record = {}, now = Date.now()) {
  return classifyActivitySchedule({
    startIso: record.requestedStart || null,
    activityDate: record.activityDate,
    activityTime: record.activityTime,
    durationMinutes: durationMinutesOf(record),
    tentative: Boolean(record.requestedStartIsTentative) || Boolean(record.activityDate && !record.activityTime)
  }, now);
}

export function isElapsedAssignment(record = {}, now = Date.now()) {
  const kind = importActivitySchedule(record, now).kind;
  return kind === "past" || kind === "in_progress" || kind === "elapsed_date";
}

export function importGuidePolicy(record = {}, now = Date.now()) {
  const cancelled = isCancelledRecord(record);
  const opsHistorical = hasHistoricalOpsResult(record);
  const schedule = importActivitySchedule(record, now);
  const elapsed = schedule.kind === "past" || schedule.kind === "in_progress" || schedule.kind === "elapsed_date";
  const publicCatalog = isPublicCatalogRecord(record);
  const scheduled = Boolean(record.activityDate && record.activityTime) || Boolean(parseOpsDateTime(record.requestedStart));
  if (cancelled) {
    return {
      skipAssignment: true,
      skipCompatibility: true,
      requireCapability: false,
      requireLanguage: false,
      requireSchedule: false,
      allowInactiveGuide: false,
      suppressNotifications: true,
      preserveGuide: false,
      elapsed: false,
      opsHistorical: false,
      scheduleKind: schedule.kind
    };
  }
  if (elapsed || opsHistorical) {
    return {
      skipAssignment: false,
      skipCompatibility: true,
      requireCapability: false,
      requireLanguage: false,
      requireSchedule: false,
      allowInactiveGuide: true,
      suppressNotifications: true,
      preserveGuide: true,
      elapsed,
      opsHistorical,
      scheduleKind: schedule.kind
    };
  }
  return {
    skipAssignment: false,
    skipCompatibility: false,
    requireCapability: publicCatalog,
    requireLanguage: Boolean(record.language),
    requireSchedule: scheduled && schedule.kind === "future",
    allowInactiveGuide: false,
    suppressNotifications: false,
    preserveGuide: true,
    elapsed: false,
    opsHistorical: false,
    scheduleKind: schedule.kind
  };
}

export function importOpsStatus(record = {}, policy = importGuidePolicy(record)) {
  if (isCancelledRecord(record)) return "cancelled";
  if (record.opsStatus && INFORMED_OPS.has(record.opsStatus)) return record.opsStatus;
  if (policy.elapsed && !hasHistoricalOpsResult(record)) return "pending_review";
  return record.opsStatus;
}

export function formatImportAssignmentError(err, row = {}) {
  const record = row.record || {};
  const reasons = [...new Set([
    ...(Array.isArray(err?.warnings) ? err.warnings : []),
    ...(Array.isArray(err?.reasons) ? err.reasons : []),
    err?.detail,
    !err?.warnings?.length && !err?.reasons?.length ? err?.message : null
  ].filter(Boolean))];
  const guide = row.responsible?.explicit?.name || record.assignee?.name || "sin guía";
  const activity = record.activityName || record.experienceRaw || "actividad";
  const customer = record.customerName || "cliente";
  const line = row.line != null ? row.line : "?";
  const message = `Fila ${line}: ${customer} — ${activity} — guía ${guide}: ${reasons.join(" ")}`;
  return Object.assign(err || new Error(message), {
    statusCode: err?.statusCode || 409,
    code: err?.code || "GUIDE_INCOMPATIBLE",
    message,
    line,
    customerName: customer,
    activityName: activity,
    guideName: guide,
    reasons
  });
}

export { montevideoInstant };
