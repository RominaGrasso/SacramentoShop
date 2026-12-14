import { availabilityForInterval, montevideoInstant } from "./guide-availability.js";
import {
  formatMissingDurationWarning,
  intervalsOverlap,
  languageCompatible,
  guideLanguageCodes
} from "./responsible-operations.js";
import {
  importGuidePolicy,
  isCancelledRecord,
  isElapsedAssignment,
  isHistoricalRecord,
  isPublicCatalogRecord,
  resolveImportDuration
} from "./import-guide-policy.js";
import {
  effectiveOperationKind,
  findCompatibleDepartures,
  findCompatibleDeparturesMany,
  findGuideRecommendations,
  paxFromItem,
  sameCustomerIdentity
} from "./reservation-service.js";

export { isCancelledRecord, isHistoricalRecord };

const TZ = "America/Montevideo";
const CLOSED_OPS = new Set(["completed", "no_show", "cancelled"]);
const PRIVATE_KINDS = new Set(["private", "exclusive"]);

const FIELD_LABELS = {
  customerName: "cliente",
  email: "email",
  phone: "teléfono",
  experience: "experiencia",
  activityDate: "fecha",
  activityTime: "horario",
  activityEndTime: "hora de finalización",
  durationMinutes: "duración",
  passengerCount: "pasajeros",
  language: "idioma",
  amount: "importe",
  bookingStatus: "estado de reserva",
  opsStatus: "estado operativo",
  assignee: "responsable"
};

function fold(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ");
}

function trimRef(value) {
  const text = String(value || "").trim();
  return text || "";
}

function display(value) {
  if (value == null || value === "") return "—";
  return String(value);
}

function localParts(iso) {
  if (!iso) return { date: null, time: null };
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).formatToParts(new Date(iso)).map((part) => [part.type, part.value])
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

function customerLabel(row) {
  return fold(row.full_name || [row.first_name, row.last_name].filter(Boolean).join(" "));
}

function existingPax(row) {
  return paxFromItem({
    adult_count: row.adult_count,
    child_count: row.child_count,
    passenger_count: row.passenger_count
  });
}

function existingWhen(row) {
  const fromStart = localParts(row.requested_start);
  return {
    date: row.requested_date ? String(row.requested_date).slice(0, 10) : fromStart.date,
    time: row.requested_time ? String(row.requested_time).slice(0, 5) : fromStart.time
  };
}

function existingAssignee(row) {
  if (row.guide_id) return { id: row.guide_id, name: row.guide_name, kind: "guide" };
  if (row.provider_id) return { id: row.provider_id, name: row.provider_name, kind: "provider" };
  return null;
}

function comparable(record) {
  return {
    customerName: fold(record.customerName),
    email: fold(record.email),
    phone: fold(record.phone),
    experience: record.activityId || fold(record.experienceRaw || record.activityName),
    activityDate: record.activityDate || "",
    activityTime: record.activityTime || "",
    passengerCount: record.passengerCount == null ? "" : String(record.passengerCount),
    language: record.language || "",
    amount: record.amount || "",
    bookingStatus: record.bookingStatus || "",
    opsStatus: record.opsStatus || "",
    assignee: record.assignee?.id || fold(record.assignee?.name)
  };
}

function existingComparable(row) {
  const when = existingWhen(row);
  const assignee = existingAssignee(row);
  return {
    customerName: customerLabel(row),
    email: fold(row.email),
    phone: fold(row.phone),
    experience: row.activity_id,
    activityDate: when.date || "",
    activityTime: when.time || "",
    passengerCount: existingPax(row) == null ? "" : String(existingPax(row)),
    language: row.language || "",
    amount: row.sale_amount == null ? "" : String(row.sale_amount),
    bookingStatus: row.booking_status || "",
    opsStatus: row.ops_status || "",
    assignee: assignee?.id || ""
  };
}

function fieldDiffs(left, right, rightDisplay) {
  const diffs = [];
  for (const key of Object.keys(FIELD_LABELS)) {
    if ((left[key] || "") === (right[key] || "")) continue;
    diffs.push({
      field: key,
      label: FIELD_LABELS[key],
      imported: display(left._raw?.[key] ?? left[key]),
      existing: display(rightDisplay?.[key] ?? right[key])
    });
  }
  return diffs;
}

function importedDisplay(record) {
  return {
    customerName: record.customerName,
    email: record.email,
    phone: record.phone,
    experience: record.activityName || record.experienceRaw,
    activityDate: record.activityDate,
    activityTime: record.activityTime,
    passengerCount: record.passengerCount,
    language: record.language,
    amount: record.amount,
    bookingStatus: record.bookingStatus,
    opsStatus: record.opsStatus,
    assignee: record.assignee?.name
  };
}

function existingDisplay(row) {
  const when = existingWhen(row);
  const assignee = existingAssignee(row);
  return {
    customerName: row.full_name || [row.first_name, row.last_name].filter(Boolean).join(" "),
    email: row.email,
    phone: row.phone,
    experience: row.activity_name,
    activityDate: when.date,
    activityTime: when.time,
    passengerCount: existingPax(row),
    language: row.language,
    amount: row.sale_amount,
    bookingStatus: row.booking_status,
    opsStatus: row.ops_status,
    assignee: assignee?.name
  };
}

export function isProviderExclusive(record) {
  return record.modalityEffective === "provider_managed";
}

export function isPrivateLike(record, channelCode) {
  const kind = record.modalityEffective || effectiveOperationKind({
    slug: record.activitySlug,
    operation_kind: record.modalityEffective
  }, channelCode);
  if (PRIVATE_KINDS.has(kind) || kind === "provider_managed") return true;
  if (record.modalityCsv === "private" || record.modalityCsv === "exclusive") return true;
  return false;
}

export function canProposeGrouping(record, channelCode) {
  if (isCancelledRecord(record) || CLOSED_OPS.has(record.opsStatus)) return false;
  if (!record.modalityEffective) return false;
  if (isPrivateLike(record, channelCode)) return false;
  if (!record.activityId || !record.activityDate || !record.activityTime || !record.language) return false;
  if (record.passengerCount == null) return false;
  return true;
}

function groupingKey(record) {
  return [record.activityId, record.activityDate, record.activityTime, record.language, record.modalityEffective || "regular"].join("|");
}

function explicitAssignee(record) {
  if (!record.assignee || record.assignee.unmatched) {
    return record.assignee?.unmatched ? { ...record.assignee, explicit: true, unmatched: true } : null;
  }
  return { id: record.assignee.id, name: record.assignee.name, kind: record.assignee.kind, explicit: true };
}

function assigneesCompatible(a, b) {
  if (!a || !b) return true;
  if (a.unmatched || b.unmatched) return false;
  if (a.id && b.id) return String(a.id) === String(b.id) && a.kind === b.kind;
  return fold(a.name) === fold(b.name);
}

function sameExperience(record, existing) {
  if (record.activitySlug && existing.activity_slug) return record.activitySlug === existing.activity_slug;
  if (record.activityId && existing.activity_id) return String(record.activityId) === String(existing.activity_id);
  return fold(record.experienceRaw || record.activityName) === fold(existing.activity_name);
}

function sameImportedExperience(a, b) {
  if (a.activityId && b.activityId) return String(a.activityId) === String(b.activityId);
  return fold(a.experienceRaw || a.activityName) === fold(b.experienceRaw || b.activityName);
}

function possibleMatch(record, existing) {
  if (trimRef(record.externalRef) || trimRef(existing.external_code)) return false;
  if (fold(record.customerName) !== customerLabel(existing)) return false;
  if (!sameExperience(record, existing)) return false;
  const when = existingWhen(existing);
  if (record.activityDate && when.date && record.activityDate !== when.date) return false;
  if (record.activityTime && when.time && record.activityTime !== when.time) return false;
  if (record.passengerCount != null && existingPax(existing) != null && Number(record.passengerCount) !== Number(existingPax(existing))) {
    return false;
  }
  return true;
}

function rowRef(record) {
  return { line: record.line, publicCode: null };
}

function sameCommercialChannel(left, right) {
  return (left?.channelCode || "") === (right?.channelCode || "");
}

export function classifyDuplicates(rows, existingItems, channel) {
  const byRef = new Map();
  for (const item of existingItems) {
    const ref = trimRef(item.external_code);
    if (!ref) continue;
    const list = byRef.get(ref) || [];
    list.push(item);
    byRef.set(ref, list);
  }

  const fileByRef = new Map();
  rows.forEach((row, index) => {
    const ref = trimRef(row.record.externalRef);
    if (!ref) return;
    const list = fileByRef.get(ref) || [];
    list.push({ row, index });
    fileByRef.set(ref, list);
  });

  return rows.map((row, index) => {
    const record = row.record;
    const ref = trimRef(record.externalRef);
    const result = {
      kind: "new",
      existingReservationId: null,
      publicCode: null,
      siblingLines: [],
      differences: [],
      relatedKind: null
    };

    if (ref) {
      const siblings = (fileByRef.get(ref) || []).filter((entry) =>
        entry.index !== index && sameCommercialChannel(record, entry.row.record)
      );
      const sameExperienceSiblings = siblings.filter((entry) => {
        if (record.activityId && entry.row.record.activityId) {
          return String(record.activityId) === String(entry.row.record.activityId);
        }
        return fold(record.experienceRaw) === fold(entry.row.record.experienceRaw);
      });
      const otherExperienceSiblings = siblings.filter((entry) => !sameExperienceSiblings.includes(entry));
      result.siblingLines = otherExperienceSiblings.map((entry) => entry.row.line);

      const existing = (byRef.get(ref) || []).filter((item) => {
        if (record.channelCode && item.channel_code) return item.channel_code === record.channelCode;
        return sameCustomerIdentity(record, item);
      });
      const sameItem = existing.find((item) => sameExperience(record, item));
      const otherItems = existing.filter((item) => !sameExperience(record, item));

      if (sameExperienceSiblings.length) {
        const other = sameExperienceSiblings[0].row.record;
        const diffs = fieldDiffs(
          { ...comparable(record), _raw: importedDisplay(record) },
          comparable(other),
          importedDisplay(other)
        );
        result.kind = diffs.length ? "existing_with_differences" : "exact_duplicate";
        result.differences = diffs;
        result.relatedKind = "same_file";
        result.siblingLines = sameExperienceSiblings.map((entry) => entry.row.line);
      } else if (sameItem) {
        const diffs = fieldDiffs(
          { ...comparable(record), _raw: importedDisplay(record) },
          existingComparable(sameItem),
          existingDisplay(sameItem)
        );
        result.kind = diffs.length ? "existing_with_differences" : "exact_duplicate";
        result.existingReservationId = sameItem.reservation_id;
        result.publicCode = sameItem.public_code;
        result.differences = diffs;
        result.relatedKind = "existing_reservation";
      } else if (existing.length || otherExperienceSiblings.length) {
        result.kind = "new";
        result.relatedKind = "additional_experience";
        result.existingReservationId = existing[0]?.reservation_id || null;
        result.publicCode = existing[0]?.public_code || null;
      }
      return result;
    }

    const filePossible = rows.filter((other, otherIndex) => {
      if (otherIndex === index) return false;
      if (trimRef(other.record.externalRef)) return false;
      if (fold(other.record.customerName) !== fold(record.customerName)) return false;
      if (!sameImportedExperience(record, other.record)) return false;
      if (record.activityDate && other.record.activityDate && record.activityDate !== other.record.activityDate) return false;
      if (record.activityTime && other.record.activityTime && record.activityTime !== other.record.activityTime) return false;
      if (record.passengerCount != null && other.record.passengerCount != null &&
          Number(record.passengerCount) !== Number(other.record.passengerCount)) return false;
      return true;
    });

    const existingPossible = existingItems.filter((item) => possibleMatch(record, item) &&
      (!record.channelCode || !item.channel_code || item.channel_code === record.channelCode));

    const match = existingPossible[0] || null;
    if (match || filePossible.length) {
      const diffs = match
        ? fieldDiffs(
          { ...comparable(record), _raw: importedDisplay(record) },
          existingComparable(match),
          existingDisplay(match)
        )
        : fieldDiffs(
          { ...comparable(record), _raw: importedDisplay(record) },
          comparable(filePossible[0].record),
          importedDisplay(filePossible[0].record)
        );
      result.kind = "possible_duplicate";
      result.differences = diffs;
      result.existingReservationId = match?.reservation_id || null;
      result.publicCode = match?.public_code || null;
      result.relatedKind = match ? "existing_reservation" : "same_file";
      result.siblingLines = filePossible.map((item) => item.line);
    }
    return result;
  });
}

export function proposeFileGroups(rows, { channel, catalog }) {
  const capacityByActivity = new Map((catalog || []).map((item) => [String(item.id), item.default_capacity ?? item.defaultCapacity ?? null]));
  const durationByActivity = new Map((catalog || []).map((item) => [String(item.id), item.default_duration_minutes ?? item.defaultDurationMinutes ?? null]));
  const eligible = [];
  rows.forEach((row, index) => {
    if (!canProposeGrouping(row.record, channel?.code)) return;
    eligible.push({ row, index, key: groupingKey(row.record) });
  });

  const clusters = new Map();
  for (const entry of eligible) {
    const list = clusters.get(entry.key) || [];
    list.push(entry);
    clusters.set(entry.key, list);
  }

  const groups = [];
  for (const members of clusters.values()) {
    if (members.length < 2) continue;
    const capacity = capacityByActivity.get(String(members[0].row.record.activityId));
    const duration = durationByActivity.get(String(members[0].row.record.activityId));
    const assignees = members.map((entry) => explicitAssignee(entry.row.record)).filter(Boolean);
    const conflict = assignees.some((person, idx) => assignees.slice(idx + 1).some((other) => !assigneesCompatible(person, other)));
    const totalPassengers = members.reduce((sum, entry) => sum + Number(entry.row.record.passengerCount || 0), 0);
    const overCapacity = capacity != null && totalPassengers > Number(capacity);
    const blocked = conflict || overCapacity;
    groups.push({
      id: `file-${members[0].row.line}`,
      source: "file",
      blocked,
      blockedReason: conflict
        ? "Las reservas compatibles tienen responsables explícitos distintos."
        : overCapacity
          ? "Capacidad insuficiente para agrupar estas reservas."
          : null,
      activityName: members[0].row.record.activityName,
      activityDate: members[0].row.record.activityDate,
      activityTime: members[0].row.record.activityTime,
      language: members[0].row.record.language,
      lines: members.map((entry) => entry.row.line),
      totalPassengers,
      capacity,
      durationMinutes: duration,
      existingDeparture: null,
      conflict
    });
  }
  return groups;
}

function departurePayload(record) {
  return {
    activity_id: record.activityId,
    channelCode: record.channelCode,
    language: record.language,
    requested_start: montevideoInstant(record.activityDate, record.activityTime || "00:00"),
    requested_start_is_tentative: !record.activityTime,
    passenger_count: record.passengerCount,
    meeting_point: record.meetingPoint
  };
}

async function loadExistingForImport(client, rows, channel) {
  const codes = [...new Set([channel?.code, ...rows.map((row) => row.record.channelCode)].filter(Boolean))];
  const refs = [...new Set(rows.map((row) => trimRef(row.record.externalRef)).filter(Boolean))];
  const dates = [...new Set(rows.map((row) => row.record.activityDate).filter(Boolean))];
  if (!refs.length && !dates.length) return [];
  const { rows: existing } = await client.query(
    `SELECT r.id AS reservation_id, r.public_code, r.external_code, r.booking_status,
            ch.code AS channel_code,
            c.full_name, c.first_name, c.last_name, c.email, c.phone,
            i.id AS item_id, i.activity_id, i.language, i.requested_date, i.requested_time,
            i.requested_start, i.passenger_count, i.adult_count, i.child_count,
            i.ops_status, i.sale_amount, i.responsible_kind, i.responsible_provider_id,
            a.name AS activity_name, a.slug AS activity_slug,
            lead.guide_id, lead.guide_name, prov.id AS provider_id, prov.name AS provider_name
     FROM ops.reservations r
     LEFT JOIN ops.channels ch ON ch.id = r.channel_id
     LEFT JOIN ops.customers c ON c.id = r.customer_id
     JOIN ops.reservation_items i ON i.reservation_id = r.id
     JOIN ops.activities a ON a.id = i.activity_id
     LEFT JOIN LATERAL (
       SELECT da.guide_id, g.display_name AS guide_name
       FROM ops.departure_assignments da
       JOIN ops.guides g ON g.id = da.guide_id
       WHERE da.departure_id = i.departure_id AND da.superseded_at IS NULL
         AND da.assignment_role = 'lead' AND da.assignment_status IN ('proposed', 'accepted')
       LIMIT 1
     ) lead ON true
     LEFT JOIN ops.providers prov ON prov.id = i.responsible_provider_id
     WHERE i.cancelled_at IS NULL
       AND (
         r.channel_id IS NULL
         OR cardinality($1::text[]) = 0
         OR ch.code = ANY($1::text[])
       )
       AND (
         (cardinality($2::text[]) > 0 AND r.external_code = ANY($2))
         OR (
           cardinality($3::date[]) > 0 AND (
             i.requested_date = ANY($3)
             OR (i.requested_start AT TIME ZONE 'America/Montevideo')::date = ANY($3)
           )
         )
       )`,
    [codes, refs, dates]
  );
  return existing;
}

function catalogDuration(catalog, activityId) {
  const activity = (catalog || []).find((item) => String(item.id) === String(activityId));
  return activity?.default_duration_minutes ?? activity?.defaultDurationMinutes ?? null;
}

function publicCatalogActivity(catalog, record) {
  if (isPublicCatalogRecord(record)) return true;
  const activity = (catalog || []).find((item) => String(item.id) === String(record.activityId));
  return Boolean(activity?.is_public_catalog) && !record.pendingOperational;
}

async function loadGuideBoard(client, rows = []) {
  const dates = [...new Set(rows.map((row) => row.record?.activityDate).filter(Boolean))];
  const { rows: [pack] } = await client.query(
    `SELECT
       (SELECT json_agg(g) FROM (
          SELECT id, display_name, is_active, languages, usual_availability FROM ops.guides
        ) g) AS guides,
       (SELECT json_agg(x) FROM (
          SELECT ga.guide_id, ga.activity_id, a.slug
          FROM ops.guide_activities ga
          JOIN ops.activities a ON a.id = ga.activity_id
          UNION
          SELECT gc.guide_id, gc.activity_id, a.slug
          FROM ops.guide_capabilities gc
          JOIN ops.activities a ON a.id = gc.activity_id
        ) x) AS caps,
       (SELECT json_agg(x) FROM (
          SELECT guide_id, array_agg(DISTINCT language) AS languages
          FROM ops.guide_capabilities
          GROUP BY guide_id
        ) x) AS cap_langs,
       (SELECT json_agg(x) FROM (
          SELECT guide_id, kind, starts_at AS "startsAt", ends_at AS "endsAt" FROM ops.guide_availability
        ) x) AS exceptions,
       (SELECT json_agg(x) FROM (
          SELECT da.guide_id, d.starts_at, COALESCE(d.duration_minutes, a.default_duration_minutes) AS duration_minutes,
                 a.name AS activity_name
          FROM ops.departure_assignments da
          JOIN ops.departures d ON d.id = da.departure_id
          JOIN ops.activities a ON a.id = d.activity_id
          WHERE da.superseded_at IS NULL AND da.assignment_status IN ('accepted','proposed')
            AND d.status NOT IN ('cancelled','completed') AND d.starts_at IS NOT NULL
            AND (
              cardinality($1::date[]) = 0
              OR (d.starts_at AT TIME ZONE 'America/Montevideo')::date = ANY($1::date[])
            )
        ) x) AS assigned`,
    [dates]
  );
  const langsByGuide = new Map(
    (pack?.cap_langs || []).map((row) => [String(row.guide_id), guideLanguageCodes(row.languages)])
  );
  const byGuideCaps = new Map();
  for (const row of pack?.caps || []) {
    const current = byGuideCaps.get(String(row.guide_id)) || { ids: new Set(), slugs: new Set() };
    current.ids.add(String(row.activity_id));
    if (row.slug) current.slugs.add(row.slug);
    byGuideCaps.set(String(row.guide_id), current);
  }
  const byGuideEx = new Map();
  for (const row of pack?.exceptions || []) {
    const list = byGuideEx.get(String(row.guide_id)) || [];
    list.push(row);
    byGuideEx.set(String(row.guide_id), list);
  }
  return {
    guides: new Map((pack?.guides || []).map((row) => {
      const id = String(row.id);
      const languages = [...new Set([...guideLanguageCodes(row.languages), ...(langsByGuide.get(id) || [])])];
      return [id, { ...row, languages }];
    })),
    caps: byGuideCaps,
    exceptions: byGuideEx,
    assigned: pack?.assigned || []
  };
}

function withCatalogDuration(record, catalog) {
  const durationMinutes = resolveImportDuration(record, catalogDuration(catalog, record.activityId));
  return durationMinutes ? { ...record, durationMinutes } : record;
}

function evaluateExplicitGuide(board, record, catalog) {
  const policy = importGuidePolicy({
    ...withCatalogDuration(record, catalog),
    isPublicCatalog: record.isPublicCatalog === true || publicCatalogActivity(catalog, record)
  });
  const issues = [];
  const guide = board.guides.get(String(record.assignee.id));
  if (!guide) {
    return { conflict: true, issues: ["El guía seleccionado ya no existe."] };
  }
  if (policy.skipCompatibility) {
    if (!guide.is_active) issues.push("El responsable histórico no está activo. Conservarlo y revisar.");
    return { conflict: false, issues, guide, policy };
  }
  if (!guide.is_active) issues.push(`${guide.display_name} no está activo.`);
  if (policy.requireCapability) {
    const caps = board.caps.get(String(guide.id));
    const ok = caps && (caps.ids.has(String(record.activityId)) || (record.activitySlug && caps.slugs.has(record.activitySlug)));
    if (!ok) issues.push(`${guide.display_name} no está habilitado para esta actividad.`);
  }
  if (policy.requireLanguage && record.language && !languageCompatible(guide.languages, record.language)) {
    issues.push(`${guide.display_name} no tiene configurado el idioma requerido.`);
  }
  const start = montevideoInstant(record.activityDate, record.activityTime);
  const minutes = resolveImportDuration(record, catalogDuration(catalog, record.activityId));
  if (policy.requireSchedule && start && record.activityTime && minutes) {
    const availability = availabilityForInterval(
      guide.usual_availability,
      board.exceptions.get(String(guide.id)) || [],
      start,
      minutes
    );
    if (availability.state === "unavailable") {
      issues.push(`${guide.display_name} no está disponible durante todo el intervalo solicitado.`);
    }
    for (const row of board.assigned || []) {
      if (String(row.guide_id) !== String(guide.id)) continue;
      const existingMinutes = Number(row.duration_minutes);
      if (!Number.isFinite(existingMinutes) || existingMinutes <= 0) {
        issues.push(formatMissingDurationWarning(
          guide.display_name,
          row.activity_name || "actividad",
          row.starts_at
        ));
        continue;
      }
      if (minutes && intervalsOverlap(start, minutes, row.starts_at, existingMinutes)) {
        issues.push(`${guide.display_name} tiene otra actividad superpuesta.`);
      }
    }
  }
  return { conflict: issues.length > 0, issues, guide, policy };
}

export async function enrichImportPreview(client, rows, context, options = {}) {
  for (const row of rows) {
    if (!row?.record) continue;
    const durationMinutes = resolveImportDuration(row.record, catalogDuration(context.catalog, row.record.activityId));
    if (durationMinutes) row.record.durationMinutes = durationMinutes;
  }
  const channel = context.channel;
  const existingItems = options.existingItems ?? await loadExistingForImport(client, rows, channel);
  const duplicates = classifyDuplicates(rows, existingItems, channel);
  const fileGroups = proposeFileGroups(rows, context);
  const findDepartures = options.findCompatibleDepartures || findCompatibleDepartures;
  const findGuides = options.findGuideRecommendations || findGuideRecommendations;

  const departureMatches = [];
  const departureCache = new Map();
  const pendingKeys = [];
  const pendingPayloads = [];
  const pendingSeen = new Set();
  for (const [index, row] of rows.entries()) {
    if (!canProposeGrouping(row.record, channel?.code) || duplicates[index]?.kind === "exact_duplicate") {
      continue;
    }
    const cacheKey = `${groupingKey(row.record)}|${row.record.channelCode || channel?.code || ""}`;
    if (pendingSeen.has(cacheKey)) continue;
    pendingSeen.add(cacheKey);
    pendingKeys.push(cacheKey);
    pendingPayloads.push(departurePayload(row.record));
  }
  if (options.findCompatibleDepartures) {
    for (const [index, cacheKey] of pendingKeys.entries()) {
      try {
        departureCache.set(cacheKey, await findDepartures(client, pendingPayloads[index]));
      } catch {
        departureCache.set(cacheKey, []);
      }
    }
  } else if (pendingPayloads.length) {
    try {
      const batched = await findCompatibleDeparturesMany(client, pendingPayloads, context.catalog);
      pendingKeys.forEach((cacheKey, index) => departureCache.set(cacheKey, batched[index] || []));
    } catch {
      pendingKeys.forEach((cacheKey) => departureCache.set(cacheKey, []));
    }
  }
  for (const row of rows) {
    if (!canProposeGrouping(row.record, channel?.code) || duplicates[rows.indexOf(row)]?.kind === "exact_duplicate") {
      departureMatches.push([]);
      continue;
    }
    const cacheKey = `${groupingKey(row.record)}|${row.record.channelCode || channel?.code || ""}`;
    departureMatches.push(departureCache.get(cacheKey) || []);
  }

  const departureGroups = [];
  const usedLines = new Set();
  rows.forEach((row, index) => {
    if (usedLines.has(row.line)) return;
    const match = departureMatches[index]?.[0];
    if (!match) return;
    const members = rows.filter((other, otherIndex) => {
      const otherMatch = departureMatches[otherIndex]?.[0];
      return otherMatch && String(otherMatch.departureId) === String(match.departureId);
    });
    members.forEach((member) => usedLines.add(member.line));
    const importedPax = members.reduce((sum, member) => sum + Number(member.record.passengerCount || 0), 0);
    const total = match.currentPassengers + importedPax;
    const overCapacity = match.capacity != null && total > Number(match.capacity);
    const assignees = members.map((member) => explicitAssignee(member.record)).filter(Boolean);
    const departurePerson = match.responsibleId
      ? { id: match.responsibleId, name: match.responsibleName, kind: match.responsibleKind }
      : null;
    const conflict = assignees.some((person) => departurePerson && departurePerson.kind === "guide" && !assigneesCompatible(person, departurePerson))
      || assignees.some((person, idx) => assignees.slice(idx + 1).some((other) => !assigneesCompatible(person, other)));
    departureGroups.push({
      id: `dep-${match.departureId}`,
      source: "existing_departure",
      blocked: overCapacity || conflict,
      blockedReason: conflict
        ? "El responsable explícito no coincide con el de la salida existente."
        : overCapacity
          ? "Capacidad insuficiente para unirse a la salida existente."
          : null,
      activityName: match.activityName,
      activityDate: localParts(match.startsAt).date,
      activityTime: localParts(match.startsAt).time,
      language: match.language,
      lines: members.map((member) => member.line),
      totalPassengers: total,
      capacity: match.capacity,
      existingDeparture: {
        id: match.departureId,
        currentPassengers: match.currentPassengers,
        reservationCount: match.reservationCount,
        responsibleName: match.responsibleName,
        responsibleKind: match.responsibleKind
      },
      conflict
    });
  });

  const groups = [...fileGroups, ...departureGroups];
  const groupByLine = new Map();
  for (const group of groups) {
    for (const line of group.lines) {
      const list = groupByLine.get(line) || [];
      list.push(group);
      groupByLine.set(line, list);
    }
  }

  const useInjectedGuides = Boolean(options.findGuideRecommendations);
  const board = useInjectedGuides ? null : await loadGuideBoard(client, rows);
  const responsibleByLine = [];
  for (const [index, row] of rows.entries()) {
    const record = row.record;
    const duplicate = duplicates[index];
    const explicit = explicitAssignee(record);
    const historical = isHistoricalRecord(record) || isElapsedAssignment(record);
    const providerExclusive = isProviderExclusive(record);
    const issues = [];
    let source = "pending";
    let suggested = null;
    let existing = null;
    const group = (groupByLine.get(row.line) || []).find((item) => item.source === "existing_departure" && !item.blocked);
    if (group?.existingDeparture?.responsibleName) {
      existing = {
        id: group.existingDeparture.id,
        name: group.existingDeparture.responsibleName,
        kind: group.existingDeparture.responsibleKind
      };
    }

    if (providerExclusive) {
      source = explicit?.kind === "provider" ? "explicit" : "not_required";
      if (explicit?.kind === "guide") {
        issues.push("Esta actividad la gestiona un proveedor y no exige guía.");
      }
      responsibleByLine.push({ source, explicit, existing, suggested, issues, historical, requiresGuide: false });
      continue;
    }

    if (explicit?.unmatched) {
      source = "pending";
      issues.push(explicit.reason || `No se reconoció a ${explicit.name}. Se importará sin asignación.`);
      responsibleByLine.push({
        source,
        explicit: null,
        unmatchedName: explicit.name,
        existing,
        suggested,
        issues,
        historical,
        requiresGuide: true
      });
      continue;
    }

    if (isCancelledRecord(record)) {
      source = explicit ? "explicit" : "pending";
      responsibleByLine.push({
        source,
        explicit,
        existing: null,
        suggested: null,
        issues,
        historical: false,
        requiresGuide: false
      });
      continue;
    }

    if (explicit?.id && explicit.kind === "guide") {
      const policy = importGuidePolicy({
        ...withCatalogDuration(record, context.catalog),
        isPublicCatalog: record.isPublicCatalog === true || publicCatalogActivity(context.catalog, record)
      });
      if (useInjectedGuides && !policy.skipCompatibility) {
        const advice = await findGuides(client, {
          ...departurePayload(record),
          activityId: record.activityId,
          duration_minutes: catalogDuration(context.catalog, record.activityId),
          guideAssignment: `guide:${explicit.id}`,
          language: record.language
        });
        let availabilityIssues = (advice.selectedIssues || []).filter((issue) =>
          !issue.includes("no tiene un guía seleccionado") &&
          !issue.includes("falta una duración válida")
        );
        if (policy.skipCompatibility) availabilityIssues = [];
        else {
          if (!policy.requireCapability) {
            availabilityIssues = availabilityIssues.filter((issue) =>
              !/habilitado para esta actividad|capacidades del guía/i.test(issue)
            );
          }
          if (!policy.requireLanguage) {
            availabilityIssues = availabilityIssues.filter((issue) => !/idioma/i.test(issue));
          }
          if (!policy.requireSchedule) {
            availabilityIssues = availabilityIssues.filter((issue) =>
              !/disponible|superpuest/i.test(issue)
            );
          }
        }
        issues.push(...availabilityIssues);
        source = availabilityIssues.length ? "conflict" : "explicit";
        suggested = advice.alternatives?.[0]
          ? { id: advice.alternatives[0].guideId, name: advice.alternatives[0].name, kind: "guide" }
          : null;
      } else if (policy.skipCompatibility && !board) {
        source = "explicit";
        issues.push("El responsable histórico no está activo. Conservarlo y revisar.");
      } else {
        const evaluated = evaluateExplicitGuide(board, record, context.catalog);
        issues.push(...evaluated.issues);
        source = evaluated.conflict ? "conflict" : "explicit";
      }
      if (existing && !assigneesCompatible(explicit, existing)) {
        source = "conflict";
        issues.push("El responsable indicado no coincide con el de la salida existente.");
      }
      responsibleByLine.push({ source, explicit, existing, suggested, issues, historical, requiresGuide: true });
      continue;
    }

    if (explicit?.kind === "provider") {
      source = "explicit";
      responsibleByLine.push({ source, explicit, existing, suggested, issues, historical: false, requiresGuide: false });
      continue;
    }

    if (existing) {
      source = "existing_departure";
      responsibleByLine.push({
        source, explicit: null, existing, suggested, issues, historical: false, requiresGuide: existing.kind !== "provider"
      });
      continue;
    }

    if (duplicate?.kind === "exact_duplicate") {
      responsibleByLine.push({
        source: explicit ? "explicit" : existing ? "existing_departure" : "pending",
        explicit, existing, suggested, issues, historical: false, requiresGuide: true
      });
      continue;
    }

    if (useInjectedGuides && record.activityId && record.language && record.activityDate && record.activityTime && duplicate?.kind === "new") {
      const advice = await findGuides(client, {
        ...departurePayload(record),
        activityId: record.activityId,
        duration_minutes: catalogDuration(context.catalog, record.activityId),
        language: record.language
      });
      suggested = advice.alternatives?.[0]
        ? { id: advice.alternatives[0].guideId, name: advice.alternatives[0].name, kind: "guide" }
        : null;
      source = suggested ? "suggested" : "pending";
      responsibleByLine.push({ source, explicit: null, existing, suggested, issues, historical: false, requiresGuide: true });
      continue;
    }

    responsibleByLine.push({ source, explicit, existing, suggested, issues, historical: false, requiresGuide: !providerExclusive });
  }

  const duration = (record) => resolveImportDuration(record, catalogDuration(context.catalog, record.activityId));
  rows.forEach((row, index) => {
    const person = explicitAssignee(row.record);
    if (!person?.id || person.kind !== "guide" || isCancelledRecord(row.record)
      || importGuidePolicy(row.record).skipCompatibility) return;
    if (!row.record.activityTime) return;
    const start = montevideoInstant(row.record.activityDate, row.record.activityTime);
    const minutes = duration(row.record);
    if (!start) return;
    rows.forEach((other, otherIndex) => {
      if (otherIndex <= index) return;
      const otherPerson = explicitAssignee(other.record);
      if (!otherPerson?.id || String(otherPerson.id) !== String(person.id)) return;
      if (isCancelledRecord(other.record) || importGuidePolicy(other.record).skipCompatibility) return;
      if (!other.record.activityTime) return;
      if (row.record.activityDate && other.record.activityDate && row.record.activityDate !== other.record.activityDate) return;
      const otherStart = montevideoInstant(other.record.activityDate, other.record.activityTime);
      const otherMinutes = duration(other.record);
      if (!otherStart) return;
      let message = null;
      if (!minutes || !otherMinutes) {
        const missing = !minutes ? row : other;
        const missingStart = !minutes ? start : otherStart;
        message = formatMissingDurationWarning(
          person.name,
          missing.record.activityName || missing.record.experienceRaw || "actividad",
          missingStart
        );
      } else if (!intervalsOverlap(start, minutes, otherStart, otherMinutes)) {
        return;
      } else {
        message = "El responsable indicado tiene otra actividad del archivo en el mismo horario.";
      }
      if (!message) return;
      const rowGroups = new Set((groupByLine.get(row.line) || []).map((group) => group.id));
      const otherGroups = groupByLine.get(other.line) || [];
      if (otherGroups.some((group) => rowGroups.has(group.id))) return;
      const channelCode = channel?.code;
      if (
        groupingKey(row.record) === groupingKey(other.record)
        && canProposeGrouping(row.record, channelCode)
        && canProposeGrouping(other.record, channelCode)
      ) {
        return;
      }
      responsibleByLine[index].issues.push(message);
      responsibleByLine[otherIndex].issues.push(message);
      responsibleByLine[index].source = "conflict";
      responsibleByLine[otherIndex].source = "conflict";
    });
  });

  const enriched = rows.map((row, index) => {
    const duplicate = duplicates[index];
    const grouping = (groupByLine.get(row.line) || [])[0] || null;
    const responsible = responsibleByLine[index];
    const reviewReasons = [];
    if (row.status !== "valid") reviewReasons.push(...row.errors, ...row.missing);
    if (duplicate.kind === "possible_duplicate") reviewReasons.push("Posible duplicado: requiere revisión.");
    if (duplicate.kind === "existing_with_differences") reviewReasons.push("La reserva existente tiene información diferente.");
    if (duplicate.relatedKind === "additional_experience") {
      reviewReasons.push("Misma referencia comercial con otra experiencia. No se trata como duplicado.");
    }
    if (grouping?.blocked) reviewReasons.push(grouping.blockedReason);
    if (responsible.source === "conflict") reviewReasons.push(...responsible.issues);
    else if (responsible.issues.length) {
      /* Recognition warnings stay on the row but do not block optional assignment. */
    }
    if (duplicate.differences.length) {
      reviewReasons.push(
        ...duplicate.differences.map((diff) => `Difiere ${diff.label}: archivo ${diff.imported}, existente ${diff.existing}.`)
      );
    }
    const pendingReview = Boolean(reviewReasons.length);
    return {
      ...row,
      duplicate,
      grouping: grouping
        ? {
          groupId: grouping.id,
          blocked: grouping.blocked,
          conflict: grouping.conflict,
          reason: grouping.blockedReason,
          totalPassengers: grouping.totalPassengers,
          existingDeparture: grouping.existingDeparture,
          lines: grouping.lines
        }
        : null,
      responsible,
      pendingReview,
      indicators: indicatorsFor({
        duplicate,
        grouping,
        responsible,
        pendingReview,
        channelPending: !row.record.channelCode
      }),
      detailLines: uniqueDetails(
        [...reviewReasons, ...(row.warnings || []), ...(responsible.unmatchedName ? responsible.issues : [])],
        duplicate,
        grouping,
        responsible
      )
    };
  });

  const summary = {
    new: enriched.filter((row) => row.duplicate.kind === "new").length,
    exactDuplicates: enriched.filter((row) => row.duplicate.kind === "exact_duplicate").length,
    possibleDuplicates: enriched.filter((row) => row.duplicate.kind === "possible_duplicate").length,
    existingWithDifferences: enriched.filter((row) => row.duplicate.kind === "existing_with_differences").length,
    groupingProposals: groups.filter((group) => !group.blocked).length,
    conflicts: enriched.filter((row) => row.responsible.source === "conflict" || row.grouping?.blocked).length,
    pendingReview: enriched.filter((row) => row.pendingReview).length,
    explicitResponsibles: enriched.filter((row) => row.responsible.source === "explicit").length,
    suggestedResponsibles: enriched.filter((row) => row.responsible.source === "suggested").length
  };

  return { rows: enriched, groups, summary };
}

function indicatorsFor({ duplicate, grouping, responsible, pendingReview, channelPending }) {
  const items = [];
  if (channelPending) items.push({ key: "pending-channel", label: "Pendiente de identificar" });
  if (duplicate.kind === "new" && duplicate.relatedKind === "additional_experience") {
    items.push({ key: "additional", label: "Misma reserva, otra experiencia" });
  } else if (duplicate.kind === "new") items.push({ key: "new", label: "Reserva nueva" });
  if (duplicate.kind === "exact_duplicate") items.push({ key: "exact", label: "Duplicado exacto" });
  if (duplicate.kind === "possible_duplicate") items.push({ key: "possible", label: "Posible duplicado" });
  if (duplicate.kind === "existing_with_differences") items.push({ key: "diff", label: "Diferencias con reserva existente" });
  if (grouping && !grouping.blocked) items.push({ key: "group", label: "Agrupación propuesta" });
  if (grouping?.blocked) items.push({ key: "group-blocked", label: "Agrupación no aplicable" });
  if (responsible.source === "explicit") items.push({ key: "explicit", label: "Responsable indicado" });
  if (responsible.source === "existing_departure") items.push({ key: "existing-guide", label: "Responsable de la salida" });
  if (responsible.source === "suggested") items.push({ key: "suggested", label: "Responsable sugerido" });
  if (responsible.source === "pending") items.push({ key: "pending-guide", label: "Pendiente de asignación" });
  if (responsible.source === "conflict" || grouping?.conflict) items.push({ key: "conflict", label: "Conflicto de asignación" });
  if (responsible.source === "not_required") items.push({ key: "provider", label: "Sin guía (proveedor)" });
  if (responsible.historical) items.push({ key: "historical", label: "Actividad histórica" });
  if (pendingReview) items.push({ key: "review", label: "Pendiente de revisión" });
  return items;
}

function uniqueDetails(reasons, duplicate, grouping, responsible) {
  const lines = [...reasons];
  if (duplicate.publicCode) lines.push(`Reserva existente ${duplicate.publicCode}.`);
  if (grouping && !grouping.blocked) {
    lines.push(
      grouping.existingDeparture
        ? `Agrupar en salida existente (${grouping.totalPassengers} pasajeros en total).`
        : `Agrupar filas ${grouping.lines.join(", ")} (${grouping.totalPassengers} pasajeros).`
    );
  }
  if (responsible.suggested && responsible.source !== "explicit") {
    lines.push(`Sugerencia: ${responsible.suggested.name}.`);
  }
  if (responsible.unmatchedName) {
    lines.push(responsible.issues?.[0] || `No se reconoció a ${responsible.unmatchedName}.`);
  } else if (responsible.source === "conflict" && responsible.issues?.length) {
    lines.push(...responsible.issues);
  }
  return [...new Set(lines.filter(Boolean))];
}
