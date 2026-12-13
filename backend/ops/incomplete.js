/**
 * Incomplete ops records must keep NULL / pending flags.
 * Never coerce empty strings into fake names, 0 pax, or "now" as a date.
 */

export function normalizeOptionalText(value) {
  if (value == null) return null;
  const text = String(value).replace(/\u0000/g, "").trim();
  return text === "" ? null : text;
}

export function normalizeOptionalCount(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error("passenger_count must be a non-negative integer or omitted");
  }
  return n;
}

export function reservationItemWriteModel(input = {}) {
  const passengerCount = normalizeOptionalCount(input.passenger_count);
  const requestedStart = input.requested_start ? new Date(input.requested_start) : null;
  if (input.requested_start && Number.isNaN(requestedStart?.getTime())) {
    throw new Error("requested_start is not a valid datetime");
  }
  return {
    language: normalizeOptionalText(input.language),
    requested_start: input.requested_start ? requestedStart.toISOString() : null,
    requested_start_is_tentative: Boolean(input.requested_start_is_tentative) || !input.requested_start,
    duration_minutes: input.duration_minutes == null || input.duration_minutes === "" ? null : Number(input.duration_minutes),
    passenger_count: passengerCount,
    passenger_count_pending: passengerCount == null,
    meeting_point: normalizeOptionalText(input.meeting_point),
    notes: normalizeOptionalText(input.notes)
  };
}

export function customerWriteModel(input = {}) {
  const fullName = normalizeOptionalText(input.full_name);
  const email = normalizeOptionalText(input.email);
  const phone = normalizeOptionalText(input.phone);
  const identified = Boolean(fullName);
  return {
    identification_status: identified ? "identified" : "pending",
    full_name: fullName,
    email,
    phone,
    notes: normalizeOptionalText(input.notes)
  };
}
