import { notifyAvailabilityChange } from "./notification-service.js";

export const AVAILABILITY_TIMEZONE = "America/Montevideo";
export const WEEKDAY_IDS = ["1", "2", "3", "4", "5", "6", "7"];
export const WEEKDAY_LABELS = {
  1: "Lunes",
  2: "Martes",
  3: "Miércoles",
  4: "Jueves",
  5: "Viernes",
  6: "Sábado",
  7: "Domingo"
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const OFFSET = "-03:00";

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function emptyWeek() {
  return Object.fromEntries(WEEKDAY_IDS.map((day) => [day, []]));
}

export function minutesFromHm(value) {
  const match = TIME.exec(String(value || ""));
  if (!match) return null;
  return Number(match[1]) * 60 + Number(String(value).slice(3, 5));
}

export function hmFromMinutes(value) {
  const hours = Math.floor(value / 60);
  const minutes = value % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function montevideoInstant(ymd, hm = "00:00") {
  const ms = Date.parse(`${ymd}T${hm}:00${OFFSET}`);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function parseOpsDateTime(value) {
  if (value == null || value === "") return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const text = String(value).trim();
  if (!text) return null;
  const naive = text.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2})(?::\d{2})?(?:\.\d+)?$/);
  if (naive) {
    const hm = naive[2].length === 4 ? `0${naive[2]}` : naive[2];
    return montevideoInstant(naive[1], hm.slice(0, 5));
  }
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function addDurationIso(startIso, durationMinutes) {
  const start = Date.parse(startIso);
  const minutes = Number(durationMinutes);
  if (!Number.isFinite(start) || !Number.isSafeInteger(minutes) || minutes <= 0) return null;
  return new Date(start + minutes * 60000).toISOString();
}

export function durationMinutesFromRange(startYmd, startHm, endHm, endYmd = null) {
  const start = montevideoInstant(startYmd, startHm);
  if (!start || !endHm) return null;
  let end = montevideoInstant(endYmd || startYmd, endHm);
  if (!end) return null;
  let minutes = Math.round((Date.parse(end) - Date.parse(start)) / 60000);
  if (minutes <= 0 && !endYmd) {
    const [year, month, day] = String(startYmd).split("-").map(Number);
    const next = new Date(Date.UTC(year, month - 1, day + 1));
    const nextYmd = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(next.getUTCDate()).padStart(2, "0")}`;
    end = montevideoInstant(nextYmd, endHm);
    minutes = end ? Math.round((Date.parse(end) - Date.parse(start)) / 60000) : 0;
  }
  return minutes > 0 && minutes <= 24 * 60 ? minutes : null;
}

export function opsLocalParts(value) {
  const parts = ymdParts(value);
  if (!parts) return null;
  return { date: parts.ymd, time: hmFromMinutes(parts.minutes), weekday: parts.weekday };
}

export function classifyActivitySchedule(input = {}, now = Date.now()) {
  const at = Number(now);
  if (input.tentative === true && !(input.activityDate && !input.activityTime && !input.startIso)) {
    return { kind: "unknown", startIso: null, endIso: null };
  }
  const startIso = input.startIso
    ? parseOpsDateTime(input.startIso)
    : (input.activityDate && input.activityTime ? montevideoInstant(input.activityDate, input.activityTime) : null);
  const duration = Number(input.durationMinutes);
  const knownDuration = Number.isSafeInteger(duration) && duration > 0 ? duration : null;
  const endIso = startIso && knownDuration ? addDurationIso(startIso, knownDuration) : null;
  if (!startIso && input.activityDate) {
    const today = opsLocalParts(new Date(at))?.date;
    if (today && input.activityDate < today) return { kind: "elapsed_date", startIso: null, endIso: null };
    if (today && input.activityDate > today) return { kind: "future", startIso: null, endIso: null };
    return { kind: "unknown", startIso: null, endIso: null };
  }
  const startMs = startIso ? Date.parse(startIso) : NaN;
  const endMs = endIso ? Date.parse(endIso) : NaN;
  if (!Number.isFinite(startMs)) return { kind: "unknown", startIso, endIso };
  if (Number.isFinite(endMs)) {
    if (at >= endMs) return { kind: "past", startIso, endIso };
    if (at >= startMs) return { kind: "in_progress", startIso, endIso };
    return { kind: "future", startIso, endIso };
  }
  if (at < startMs) return { kind: "future", startIso, endIso: null };
  return { kind: "in_progress", startIso, endIso: null };
}

function ymdParts(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: AVAILABILITY_TIMEZONE,
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }).formatToParts(date).map((part) => [part.type, part.value])
  );
  const weekday = { Mon: "1", Tue: "2", Wed: "3", Thu: "4", Fri: "5", Sat: "6", Sun: "7" }[parts.weekday];
  return {
    weekday,
    ymd: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute)
  };
}

function nextYmd(ymd) {
  const [year, month, day] = ymd.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function normalizeSlots(slots) {
  if (!Array.isArray(slots)) throw httpError(400, "Los intervalos del día deben ser una lista.");
  const normalized = [];
  for (const slot of slots) {
    const start = typeof slot === "string" ? slot : slot?.start;
    const end = typeof slot === "string" ? null : slot?.end;
    const startMinutes = minutesFromHm(start);
    const endMinutes = minutesFromHm(end);
    if (startMinutes == null || endMinutes == null) throw httpError(400, "Usá horarios de 24 horas, por ejemplo 09:30.");
    if (endMinutes <= startMinutes) throw httpError(400, "La hora de finalización debe ser posterior a la de inicio.");
    normalized.push({ start: hmFromMinutes(startMinutes), end: hmFromMinutes(endMinutes), startMinutes, endMinutes });
  }
  normalized.sort((a, b) => a.startMinutes - b.startMinutes);
  for (let index = 1; index < normalized.length; index += 1) {
    if (normalized[index].startMinutes < normalized[index - 1].endMinutes) {
      throw httpError(400, "Los intervalos de un mismo día no pueden superponerse.");
    }
  }
  return normalized.map(({ start, end }) => ({ start, end }));
}

export function parseUsualAvailability(value) {
  if (value == null || value === "") {
    return { configured: false, week: emptyWeek(), note: null, timezone: AVAILABILITY_TIMEZONE };
  }
  if (typeof value === "object" && !Array.isArray(value)) return normalizeUsual(value);
  const text = String(value).trim();
  if (!text) return { configured: false, week: emptyWeek(), note: null, timezone: AVAILABILITY_TIMEZONE };
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && (parsed.v === 1 || parsed.week)) {
      return normalizeUsual(parsed);
    }
  } catch {
    /* legacy free text */
  }
  return { configured: false, week: emptyWeek(), note: text, timezone: AVAILABILITY_TIMEZONE };
}

function normalizeUsual(value) {
  const week = emptyWeek();
  const source = value.week && typeof value.week === "object" ? value.week : {};
  let configured = value.configured === true || Boolean(value.week);
  for (const day of WEEKDAY_IDS) {
    week[day] = source[day] == null ? [] : normalizeSlots(source[day]);
  }
  if (configured && WEEKDAY_IDS.every((day) => week[day].length === 0) && value.configured !== true) {
    configured = Boolean(value.v === 1);
  }
  return {
    configured,
    week,
    note: typeof value.note === "string" && value.note.trim() ? value.note.trim() : null,
    timezone: AVAILABILITY_TIMEZONE,
    updatedAt: value.updatedAt || null,
    updatedByName: value.updatedByName || null
  };
}

export function serializeUsualAvailability(usual, { actorName = null, at = new Date().toISOString() } = {}) {
  const parsed = usual?.week || usual?.configured != null
    ? normalizeUsual({ ...usual, v: 1 })
    : parseUsualAvailability(usual);
  return JSON.stringify({
    v: 1,
    tz: AVAILABILITY_TIMEZONE,
    configured: parsed.configured,
    week: parsed.week,
    note: parsed.note,
    updatedAt: at,
    updatedByName: actorName
  });
}

export function validateUsualWeek(input) {
  const parsed = parseUsualAvailability({ v: 1, configured: true, week: input?.week || input });
  return { ...parsed, configured: true };
}

export function rangesOverlap(startA, endA, startB, endB) {
  return new Date(startA).getTime() < new Date(endB).getTime() && new Date(startB).getTime() < new Date(endA).getTime();
}

export function rangeCovers(startA, endA, startB, endB) {
  return new Date(startA).getTime() <= new Date(startB).getTime() && new Date(endA).getTime() >= new Date(endB).getTime();
}

function localSegments(start, end) {
  const segments = [];
  let cursor = new Date(start).getTime();
  const finish = new Date(end).getTime();
  if (!Number.isFinite(cursor) || !Number.isFinite(finish) || finish <= cursor) return segments;
  while (cursor < finish) {
    const parts = ymdParts(new Date(cursor));
    const dayEnd = Date.parse(`${nextYmd(parts.ymd)}T00:00:00${OFFSET}`);
    const segmentEnd = Math.min(finish, dayEnd);
    const from = ymdParts(new Date(cursor)).minutes;
    const endParts = ymdParts(new Date(segmentEnd));
    const to = segmentEnd === dayEnd ? 24 * 60 : endParts.minutes;
    segments.push({ weekday: parts.weekday, ymd: parts.ymd, from, to });
    cursor = segmentEnd;
  }
  return segments;
}

function slotsCover(slots, from, to) {
  return (slots || []).some((slot) => {
    const start = minutesFromHm(slot.start);
    const end = minutesFromHm(slot.end);
    return start != null && end != null && start <= from && end >= to;
  });
}

export function availabilityForInterval(usual, exceptions, start, durationMinutes) {
  const minutes = Number(durationMinutes);
  const from = new Date(start).getTime();
  if (!Number.isFinite(from) || !Number.isSafeInteger(minutes) || minutes <= 0) {
    return { state: "unknown", reason: "missing_interval" };
  }
  const to = from + minutes * 60000;
  const rows = Array.isArray(exceptions) ? exceptions : [];
  const blocked = rows.filter((row) => row.kind === "blocked" && rangesOverlap(row.startsAt || row.starts_at, row.endsAt || row.ends_at, start, new Date(to).toISOString()));
  if (blocked.length) return { state: "unavailable", reason: "blocked_exception", exceptions: blocked };
  const extras = rows.filter((row) => row.kind === "available");
  if (extras.some((row) => rangeCovers(row.startsAt || row.starts_at, row.endsAt || row.ends_at, start, new Date(to).toISOString()))) {
    return { state: "available", reason: "available_exception" };
  }
  const parsed = parseUsualAvailability(usual);
  if (!parsed.configured) return { state: "unknown", reason: "unconfigured" };
  const uncovered = localSegments(start, new Date(to).toISOString()).filter((segment) => {
    const segmentStart = montevideoInstant(segment.ymd, hmFromMinutes(segment.from));
    const segmentEnd = segment.to === 24 * 60
      ? montevideoInstant(nextYmd(segment.ymd), "00:00")
      : montevideoInstant(segment.ymd, hmFromMinutes(segment.to));
    return !slotsCover(parsed.week[segment.weekday], segment.from, segment.to) &&
      !extras.some((extra) => rangeCovers(
        extra.startsAt || extra.starts_at,
        extra.endsAt || extra.ends_at,
        segmentStart,
        segmentEnd
      ));
  });
  if (uncovered.length) return { state: "unavailable", reason: "outside_usual" };
  return { state: "available", reason: "usual" };
}

export function parseException(input) {
  const kind = input?.kind === "available" ? "available" : input?.kind === "blocked" ? "blocked" : null;
  if (!kind) throw httpError(400, "Indicá si el período es de disponibilidad o de indisponibilidad.");
  const startsAt = Date.parse(input.startsAt || input.starts_at);
  const endsAt = Date.parse(input.endsAt || input.ends_at);
  if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt)) throw httpError(400, "La fecha u hora del período no es válida.");
  if (endsAt <= startsAt) throw httpError(400, "El período debe terminar después de su inicio.");
  const notes = input.notes == null || input.notes === "" ? null : String(input.notes).trim();
  if (notes && notes.length > 500) throw httpError(400, "El motivo es demasiado largo.");
  return {
    id: input.id || null,
    kind,
    startsAt: new Date(startsAt).toISOString(),
    endsAt: new Date(endsAt).toISOString(),
    notes
  };
}

export function publicException(row) {
  return {
    id: row.id,
    kind: row.kind,
    startsAt: row.starts_at || row.startsAt,
    endsAt: row.ends_at || row.endsAt,
    notes: row.notes || null,
    updatedAt: row.updated_at || row.updatedAt || null,
    createdAt: row.created_at || row.createdAt || null,
    actorName: row.actor_name || row.actorName || null
  };
}

export async function loadAssignedActivities(client, guideId) {
  const { rows } = await client.query(
    `SELECT d.id, d.starts_at, COALESCE(d.duration_minutes, a.default_duration_minutes) AS duration_minutes,
            a.name AS activity_name
     FROM ops.departure_assignments x
     JOIN ops.departures d ON d.id = x.departure_id
     JOIN ops.activities a ON a.id = d.activity_id
     WHERE x.guide_id = $1 AND x.superseded_at IS NULL
       AND x.assignment_status IN ('accepted', 'proposed')
       AND d.status NOT IN ('cancelled', 'completed')
       AND d.starts_at IS NOT NULL
     ORDER BY d.starts_at, d.id`,
    [guideId]
  );
  return rows;
}

export async function loadGuideExceptions(client, guideId) {
  const { rows } = await client.query(
    `SELECT b.id, b.kind, b.starts_at, b.ends_at, b.notes
     FROM ops.guide_availability b
     WHERE b.guide_id = $1
     ORDER BY b.starts_at, b.ends_at, b.id`,
    [guideId]
  );
  return rows.map(publicException);
}

export function describeConflicts(activities, ranges, usual, exceptions) {
  const conflicts = [];
  for (const activity of activities) {
    const minutes = Number(activity.duration_minutes ?? activity.durationMinutes);
    const start = activity.starts_at || activity.startsAt;
    const end = Number.isFinite(minutes) && minutes > 0
      ? new Date(new Date(start).getTime() + minutes * 60000).toISOString()
      : start;
    const overlappingRange = (ranges || []).some((range) =>
      rangesOverlap(range.startsAt || range.starts_at, range.endsAt || range.ends_at, start, end)
    );
    const result = usual || exceptions
      ? availabilityForInterval(usual, exceptions || [], start, minutes)
      : { state: overlappingRange ? "unavailable" : "available" };
    if (!overlappingRange && result.state === "available") continue;
    if (!overlappingRange && result.state !== "unavailable") continue;
    conflicts.push({
      activityName: activity.activity_name || activity.activityName,
      startsAt: start,
      durationMinutes: Number.isFinite(minutes) && minutes > 0 ? minutes : null,
      incompleteDuration: !Number.isFinite(minutes) || minutes <= 0
    });
  }
  return conflicts;
}

export async function listAssignmentConflicts(client, guideId, { ranges = [], usual = null, exceptions = null } = {}) {
  const activities = await loadAssignedActivities(client, guideId);
  return describeConflicts(activities, ranges, usual, exceptions);
}

export async function getGuideAvailability(client, guideId) {
  const { rows: [guide] } = await client.query(
    `SELECT id, usual_availability FROM ops.guides WHERE id = $1`,
    [guideId]
  );
  if (!guide) return null;
  const usual = parseUsualAvailability(guide.usual_availability);
  const exceptions = await loadGuideExceptions(client, guideId);
  const conflicts = await listAssignmentConflicts(client, guideId, {
    ranges: exceptions.filter((row) => row.kind === "blocked"),
    usual,
    exceptions
  });
  return {
    timezone: AVAILABILITY_TIMEZONE,
    usual,
    exceptions,
    conflicts
  };
}

export async function saveGuideUsualAvailability(client, { guideId, week, configured = true, note = null, actor }) {
  const parsed = validateUsualWeek({ week });
  parsed.configured = configured !== false;
  parsed.note = note ?? parsed.note;
  const { rows: [current] } = await client.query(`SELECT usual_availability FROM ops.guides WHERE id = $1`, [guideId]);
  const previous = parseUsualAvailability(current?.usual_availability);
  const unchanged = JSON.stringify(previous.week) === JSON.stringify(parsed.week)
    && previous.configured === parsed.configured
    && String(previous.note || "") === String(parsed.note || "");
  const payload = serializeUsualAvailability(parsed, { actorName: actor?.displayName || actor?.fullName || actor?.email || null });
  await client.query(
    `UPDATE ops.guides SET usual_availability = $2, updated_at = now() WHERE id = $1`,
    [guideId, payload]
  );
  const availability = await getGuideAvailability(client, guideId);
  availability.conflicts = await listAssignmentConflicts(client, guideId, {
    usual: availability.usual,
    exceptions: availability.exceptions
  });
  if (!unchanged) {
    await notifyAvailabilityChange(client, actor, {
      conflicts: availability.conflicts,
      usualChanged: true
    });
  }
  return availability;
}

export async function replaceGuideExceptions(client, { guideId, exceptions, actorUserId }) {
  const rows = (exceptions || []).map(parseException);
  await client.query(`DELETE FROM ops.guide_availability WHERE guide_id = $1`, [guideId]);
  for (const row of rows) {
    await client.query(
      `INSERT INTO ops.guide_availability (guide_id, starts_at, ends_at, kind, notes)
       VALUES ($1, $2, $3, $4, $5)`,
      [guideId, row.startsAt, row.endsAt, row.kind, row.notes]
    );
  }
  return getGuideAvailability(client, guideId);
}

async function withAvailabilityNotice(client, actor, availability, extra) {
  await notifyAvailabilityChange(client, actor, {
    conflicts: availability.conflicts || [],
    ...extra
  });
  return availability;
}

export async function upsertGuideException(client, { guideId, exception, actorUserId, actor }) {
  const row = parseException(exception);
  if (row.id) {
    const updated = await client.query(
      `UPDATE ops.guide_availability
       SET starts_at = $3, ends_at = $4, kind = $5, notes = $6
       WHERE id = $1 AND guide_id = $2
       RETURNING id`,
      [row.id, guideId, row.startsAt, row.endsAt, row.kind, row.notes]
    );
    if (!updated.rows[0]) throw httpError(404, "El período no existe.");
  } else {
    await client.query(
      `INSERT INTO ops.guide_availability (guide_id, starts_at, ends_at, kind, notes)
       VALUES ($1, $2, $3, $4, $5)`,
      [guideId, row.startsAt, row.endsAt, row.kind, row.notes]
    );
  }
  const availability = await getGuideAvailability(client, guideId);
  return withAvailabilityNotice(client, actor || (actorUserId ? { id: actorUserId, role: "guide" } : null), availability, {
    exceptionChanged: true
  });
}

export async function deleteGuideException(client, { guideId, exceptionId, actor }) {
  const deleted = await client.query(
    `DELETE FROM ops.guide_availability WHERE id = $1 AND guide_id = $2 RETURNING id`,
    [exceptionId, guideId]
  );
  if (!deleted.rows[0]) throw httpError(404, "El período no existe.");
  const availability = await getGuideAvailability(client, guideId);
  return withAvailabilityNotice(client, actor, availability, { exceptionChanged: true });
}
