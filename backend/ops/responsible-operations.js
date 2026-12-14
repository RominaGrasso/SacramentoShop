import { availabilityForInterval, loadGuideExceptions } from "./guide-availability.js";
import { fromCents, multiplyMoney, parseNonNegativeMoney, toCents } from "./money.js";

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const currencyIsSupported = (currency) => currency === "USD" || currency === "UYU";
const failure = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const OPS_TIMEZONE = "America/Montevideo";

export function intervalsOverlap(startA, minutesA, startB, minutesB) {
  const a = new Date(startA).getTime();
  const b = new Date(startB).getTime();
  const durationA = Number(minutesA);
  const durationB = Number(minutesB);
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(durationA) || !Number.isFinite(durationB) ||
      durationA <= 0 || durationB <= 0) {
    return false;
  }
  return a < b + durationB * 60000 && b < a + durationA * 60000;
}

export function formatMissingDurationWarning(guideName, activityName, startsAt) {
  const time = new Intl.DateTimeFormat("es-UY", {
    timeZone: OPS_TIMEZONE, hour: "2-digit", minute: "2-digit", hour12: false
  }).format(new Date(startsAt));
  return `No es posible comprobar completamente la disponibilidad de ${guideName}: ${activityName} ` +
    `comienza a las ${time} y no tiene duración definida.`;
}

function activityInterval(start, minutes) {
  const date = new Intl.DateTimeFormat("es-UY", {
    timeZone: OPS_TIMEZONE, day: "2-digit", month: "2-digit", year: "numeric"
  }).format(new Date(start));
  const time = new Intl.DateTimeFormat("es-UY", {
    timeZone: OPS_TIMEZONE, hour: "2-digit", minute: "2-digit", hour12: false
  });
  const from = time.format(new Date(start));
  const to = time.format(new Date(new Date(start).getTime() + Number(minutes) * 60000));
  return `${date}, ${from}–${to}`;
}

export function parseDepartureCost(input) {
  if (input === undefined) return null;
  const amount = parseNonNegativeMoney(input?.amount, "costo de la salida");
  if (!input || !currencyIsSupported(input.currency) || (amount && toCents(amount) > 999999999999)) {
    throw failure(400, "Ingresá un costo y una moneda válidos para la salida.");
  }
  return { amount, currency: input.currency };
}

export async function suggestResponsibleCost(client, { responsible, activityId, passengerCount, durationMinutes }) {
  if (!UUID.test(activityId || "")) return null;
  const value = typeof responsible === "string" ? responsible : "";
  const isProvider = value.startsWith("provider:");
  const id = isProvider ? value.slice(9) : value.replace(/^guide:/, "");
  if (!UUID.test(id)) return null;
  const { rows } = await client.query(
    `SELECT h.amount, h.currency, h.unit, a.default_duration_minutes
     FROM ops.responsible_rate_history h
     JOIN ops.activities a ON a.id = h.activity_id
     LEFT JOIN ops.guides g ON h.guide_id = g.id AND g.is_active
     LEFT JOIN ops.providers p ON h.provider_id = p.id AND p.is_active AND p.collaboration IN ('service','both')
     WHERE h.activity_id = $1 AND h.valid_to IS NULL AND (g.id = $2 OR p.id = $2)
       AND CASE WHEN $3::boolean THEN p.id IS NOT NULL ELSE g.id IS NOT NULL END`,
    [activityId, id, isProvider]
  );
  const row = rows[0];
  if (!row) return null;
  const basis = { unit: row.unit, rate: row.amount, currency: row.currency, scope: row.unit === "passenger" ? "item" : "departure" };
  if (row.unit === "hour") {
    const minutes = Number(durationMinutes || row.default_duration_minutes);
    if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 60 * 24 * 365) return { ...basis, amount: null, missing: "duration" };
    const cents = Math.round(toCents(row.amount) * minutes / 60);
    return { ...basis, amount: cents <= 999999999999 ? fromCents(cents) : null };
  }
  if (row.unit === "passenger") {
    if (!/^\d{1,7}$/.test(String(passengerCount ?? ""))) return { ...basis, amount: null, missing: "passengers" };
    const cents = toCents(row.amount) * Number(passengerCount);
    return { ...basis, amount: cents <= 999999999999 ? multiplyMoney(row.amount, Number(passengerCount)) : null };
  }
  return { ...basis, amount: row.amount };
}

const LANG_ALIASES = {
  es: "es", esp: "es", spa: "es", espanol: "es", spanish: "es", castellano: "es",
  en: "en", eng: "en", ingles: "en", english: "en",
  pt: "pt", por: "pt", portugues: "pt", portuguese: "pt", brasileno: "pt", brazilian: "pt"
};

function foldLang(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "");
}

export function guideLanguageCodes(languages) {
  if (languages == null || languages === "") return [];
  if (Array.isArray(languages)) return [...new Set(languages.flatMap(guideLanguageCodes))];
  const text = String(languages).trim();
  if (!text) return [];
  if (text.startsWith("{") && text.endsWith("}")) {
    return guideLanguageCodes(text.slice(1, -1).split(",").map((item) => item.replace(/^"|"$/g, "")));
  }
  if (text.startsWith("[")) {
    try {
      return guideLanguageCodes(JSON.parse(text));
    } catch {
      /* keep parsing as text */
    }
  }
  const mapped = LANG_ALIASES[foldLang(text)];
  return mapped ? [mapped] : [];
}

export function languageCompatible(languages, language) {
  if (!language) return true;
  const want = guideLanguageCodes(language)[0] || foldLang(language);
  if (!want) return true;
  return guideLanguageCodes(languages).includes(want);
}

export async function guideQualification(client, guide, activityId, language) {
  const { rows: [qualification] } = await client.query(
    `SELECT
       EXISTS (SELECT 1 FROM ops.guide_activities WHERE guide_id = $1 AND activity_id = $2)
       OR EXISTS (SELECT 1 FROM ops.guide_capabilities WHERE guide_id = $1 AND activity_id = $2)
         AS activity_ok,
       EXISTS (
         SELECT 1 FROM ops.guide_capabilities
         WHERE guide_id = $1 AND language = $3
       ) AS language_ok_cap`,
    [guide.id, activityId, language || null]
  );
  const languageOk = !language
    || languageCompatible(guide.languages, language)
    || Boolean(qualification.language_ok_cap);
  const issues = [];
  if (!qualification.activity_ok) issues.push("La experiencia no figura entre las capacidades del guía.");
  if (language && !languageOk) issues.push("El idioma requerido no figura entre los idiomas del guía.");
  return { activityOk: qualification.activity_ok, languageOk, issues };
}

export async function guideAssignmentWarnings(client, guide, departure, item, { scheduled = departure?.starts_at } = {}) {
  const warnings = [];
  if (!scheduled) return warnings;

  const minutes = departure?.duration_minutes ?? item.duration_minutes;
  if (guide.usual_availability === undefined) {
    const { rows: [row] } = await client.query(`SELECT usual_availability FROM ops.guides WHERE id = $1`, [guide.id]);
    guide = { ...guide, usual_availability: row?.usual_availability || null };
  }
  const exceptions = await loadGuideExceptions(client, guide.id);
  const availability = availabilityForInterval(guide.usual_availability, exceptions, scheduled, minutes);
  if (availability.state === "unavailable" && availability.reason === "blocked_exception") {
    warnings.push("El horario coincide con un período de indisponibilidad del guía.");
  } else if (availability.state === "unavailable") {
    warnings.push(`${guide.display_name || "El guía"} no está disponible en el horario solicitado.`);
  }

  const { rows: assigned } = await client.query(
    `SELECT d.id, d.starts_at, COALESCE(d.duration_minutes, a.default_duration_minutes) AS duration_minutes,
            a.name AS activity_name
     FROM ops.departure_assignments x
     JOIN ops.departures d ON d.id = x.departure_id
     JOIN ops.activities a ON a.id = d.activity_id
     WHERE x.guide_id = $1 AND x.superseded_at IS NULL
       AND x.assignment_status IN ('accepted','proposed') AND d.status NOT IN ('cancelled','completed')
       AND d.id IS DISTINCT FROM $3::uuid AND d.starts_at IS NOT NULL
       AND (d.starts_at AT TIME ZONE $4)::date = ($2::timestamptz AT TIME ZONE $4)::date
     ORDER BY d.starts_at, d.id`,
    [guide.id, scheduled, departure?.id || null, OPS_TIMEZONE]
  );
  const guideName = guide.display_name || "El guía";
  for (const existing of assigned) {
    const existingMinutes = Number(existing.duration_minutes);
    if (!Number.isFinite(existingMinutes) || existingMinutes <= 0) {
      warnings.push(formatMissingDurationWarning(guideName, existing.activity_name, existing.starts_at));
      continue;
    }
    if (intervalsOverlap(scheduled, minutes, existing.starts_at, existingMinutes)) {
      warnings.push(
        `${guideName} ya tiene ${existing.activity_name} el ${activityInterval(existing.starts_at, existingMinutes)}; ` +
        "el intervalo se superpone con la actividad que estás asignando."
      );
    }
  }
  return warnings;
}

export async function persistDepartureCost(client, assignment, cost, { allowChange = false } = {}) {
  if (!cost) return;
  const { departureId, guideId, providerId } = assignment;
  if (!departureId || (!guideId && !providerId)) throw failure(400, "Seleccioná un responsable para definir un costo por salida.");
  const { rows: [current] } = guideId
    ? await client.query(
      `SELECT id, fee_amount AS amount, fee_currency AS currency FROM ops.departure_assignments
       WHERE departure_id = $1 AND guide_id = $2 AND assignment_role = 'lead' AND superseded_at IS NULL
         AND assignment_status IN ('accepted','proposed') FOR UPDATE`,
      [departureId, guideId]
    )
    : await client.query(
      `SELECT id, cost_amount AS amount, currency FROM ops.departure_providers
       WHERE departure_id = $1 AND provider_id = $2 FOR UPDATE`,
      [departureId, providerId]
    );
  if (!current) throw failure(409, "La asignación de la salida cambió. Volvé a abrir la reserva.");
  if (current.amount === cost.amount && (cost.amount == null || current.currency === cost.currency)) return;
  if (current.amount != null && !allowChange) {
    throw failure(409, "La salida compartida ya tiene un costo acordado. Quitá la sugerencia para conservarlo.");
  }
  if (guideId) {
    await client.query(`UPDATE ops.departure_assignments SET fee_amount = $2, fee_currency = $3 WHERE id = $1`,
      [current.id, cost.amount, cost.amount == null ? null : cost.currency]);
  } else {
    await client.query(`UPDATE ops.departure_providers SET cost_amount = $2, currency = $3 WHERE id = $1`,
      [current.id, cost.amount, cost.currency]);
  }
}
