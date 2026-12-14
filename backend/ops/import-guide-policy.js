const HISTORICAL_OPS = new Set(["completed", "no_show"]);

export function isCancelledRecord(record = {}) {
  return record.bookingStatus === "cancelled" || record.opsStatus === "cancelled";
}

export function isHistoricalRecord(record = {}) {
  return HISTORICAL_OPS.has(record.opsStatus) || HISTORICAL_OPS.has(record.bookingStatus);
}

export function isPublicCatalogRecord(record = {}) {
  if (record.pendingOperational) return false;
  return record.isPublicCatalog === true;
}

export function importGuidePolicy(record = {}) {
  const cancelled = isCancelledRecord(record);
  const historical = isHistoricalRecord(record);
  const publicCatalog = isPublicCatalogRecord(record);
  const scheduled = Boolean(record.activityDate && record.activityTime);
  if (cancelled) {
    return {
      skipAssignment: true,
      skipCompatibility: true,
      requireCapability: false,
      requireLanguage: false,
      requireSchedule: false,
      allowInactiveGuide: false,
      suppressNotifications: true,
      preserveGuide: false
    };
  }
  if (historical) {
    return {
      skipAssignment: false,
      skipCompatibility: true,
      requireCapability: false,
      requireLanguage: false,
      requireSchedule: false,
      allowInactiveGuide: true,
      suppressNotifications: true,
      preserveGuide: true
    };
  }
  return {
    skipAssignment: false,
    skipCompatibility: false,
    requireCapability: publicCatalog,
    requireLanguage: Boolean(record.language),
    requireSchedule: scheduled,
    allowInactiveGuide: false,
    suppressNotifications: false,
    preserveGuide: true
  };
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
