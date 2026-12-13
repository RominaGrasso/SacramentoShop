import { createHash } from "node:crypto";
import {
  isHistoricalRecord,
  isPrivateLike,
  isProviderExclusive
} from "./import-preview-analysis.js";
import { splitPersonName } from "./person-name.js";
import { addItem, createReservation } from "./reservation-service.js";

const SUPPORTED_SALE = new Set(["USD", "UYU"]);

function fail(statusCode, message, extra = {}) {
  return Object.assign(new Error(message), { statusCode, ...extra });
}

function trimRef(value) {
  return String(value || "").trim();
}

function lineKey(line) {
  return String(line);
}

export function previewFingerprint(stats = {}) {
  return createHash("sha256")
    .update(JSON.stringify({
      mapping: stats.mapping || {},
      overrides: stats.overrides || {},
      decisions: stats.decisions || {},
      groupDecisions: stats.groupDecisions || {},
      total: Array.isArray(stats.records) ? stats.records.length : 0
    }))
    .digest("hex")
    .slice(0, 32);
}

export function defaultRowDecision(row) {
  const kind = row.duplicate?.kind;
  const additional = row.duplicate?.relatedKind === "additional_experience" && row.duplicate.existingReservationId;
  let action = "include";
  if (row.status === "invalid") action = "omit";
  else if (kind === "exact_duplicate") action = "omit";
  else if (kind === "possible_duplicate" || kind === "existing_with_differences") action = "undecided";
  else if (additional) action = "undecided";
  else if (row.status === "incomplete" && !row.record.activityId) action = "omit";
  return {
    action,
    approveSuggested: false
  };
}

export function mergeDecisions(rows, stored = {}, groupDecisions = {}) {
  return rows.map((row) => {
    const saved = stored[lineKey(row.line)] || stored[row.line] || {};
    const base = defaultRowDecision(row);
    const decision = {
      action: saved.action || base.action,
      approveSuggested: saved.approveSuggested === true
    };
    return { ...row, decision, groupDecision: groupDecisions[row.grouping?.groupId] || null };
  });
}

function selected(row) {
  return row.decision?.action === "include" || row.decision?.action === "add_experience";
}

function foldName(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ");
}

function commercialKey(row) {
  const ref = trimRef(row.record.externalRef);
  const channel = row.record.channelCode || "";
  if (ref && channel) return `${channel}::${ref}`;
  if (ref) return `pending::${ref}::${foldName(row.record.customerName)}`;
  return `line:${row.line}`;
}

function locationFields(record) {
  const text = String(record.meetingPoint || "").trim();
  if (!text) return {};
  if (/plaza de armas/i.test(text)) return { startLocationKind: "meeting" };
  return { startLocationKind: "pickup", pickupPoint: text };
}

function saleCurrency(record) {
  const value = String(record.currency || "USD").toUpperCase();
  return SUPPORTED_SALE.has(value) ? value : "USD";
}

function itemSale(record, { skipAmount }) {
  if (skipAmount || !record.amount || !SUPPORTED_SALE.has(String(record.currency || "USD").toUpperCase())) {
    return {};
  }
  return { saleAmount: record.amount, commissionAmount: record.commission };
}

function guideAssignment(row) {
  const record = row.record;
  const responsible = row.responsible || {};
  if (isProviderExclusive(record)) {
    if (responsible.explicit?.kind === "provider" && responsible.explicit.id) {
      return `provider:${responsible.explicit.id}`;
    }
    return "provider";
  }
  if (responsible.explicit?.id && responsible.explicit.kind === "guide" && !responsible.explicit.unmatched) {
    return `guide:${responsible.explicit.id}`;
  }
  if (responsible.explicit?.kind === "provider" && responsible.explicit.id) {
    return `provider:${responsible.explicit.id}`;
  }
  if (row.decision.approveSuggested && responsible.suggested?.id) {
    return `guide:${responsible.suggested.id}`;
  }
  return "pending";
}

function itemPayload(row, { departureChoice, skipAmount }) {
  const record = row.record;
  const historical = isHistoricalRecord(record);
  return {
    activityId: record.activityId,
    language: record.language,
    requestedDate: record.activityDate,
    requestedTime: record.activityTime,
    passengerCount: record.passengerCount,
    opsStatus: record.opsStatus,
    notes: record.notes,
    ...locationFields(record),
    ...itemSale(record, { skipAmount }),
    guideAssignment: guideAssignment(row),
    departureChoice,
    confirmGuideWarnings: historical || Boolean(row.responsible?.explicit?.id),
    allowInactiveGuide: historical
  };
}

export function buildCommitPlan(rows, groups, groupDecisions = {}) {
  const blockers = [];
  const included = [];
  const omitted = [];
  for (const row of rows) {
    const action = row.decision?.action;
    if (action === "undecided") {
      if (row.duplicate?.kind === "possible_duplicate" || row.duplicate?.kind === "existing_with_differences"
        || row.duplicate?.relatedKind === "additional_experience") {
        blockers.push(`Fila ${row.line}: hace falta una decisión administrativa sobre el duplicado.`);
      }
      omitted.push(row);
      continue;
    }
    if (action === "omit" || !action) {
      omitted.push(row);
      continue;
    }
    if (row.status === "invalid") {
      blockers.push(`Fila ${row.line}: no se puede importar un registro inválido.`);
      continue;
    }
    if (!row.record.activityId) {
      blockers.push(`Fila ${row.line}: falta una experiencia del catálogo.`);
      continue;
    }
    if (action === "include" && row.duplicate?.kind === "exact_duplicate") {
      blockers.push(`Fila ${row.line}: el duplicado exacto no se sobrescribe. Omitilo o resolvelo en Reservas.`);
      continue;
    }
    if (action === "include" && (row.duplicate?.kind === "existing_with_differences") && trimRef(row.record.externalRef)) {
      blockers.push(`Fila ${row.line}: hay una reserva existente con esa referencia. No se sobrescribe automáticamente.`);
      continue;
    }
    if (action === "add_experience" && !row.duplicate?.existingReservationId) {
      blockers.push(`Fila ${row.line}: no hay una reserva existente para agregar la experiencia.`);
      continue;
    }
    if (row.responsible?.source === "conflict" && selected(row)) {
      blockers.push(`Fila ${row.line}: hay un conflicto de responsables. Corregilo antes de confirmar.`);
      continue;
    }
    if (row.responsible?.explicit?.unmatched) {
      blockers.push(`Fila ${row.line}: el responsable indicado no se reconoció.`);
      continue;
    }
    included.push(row);
  }

  const approvedGroups = new Set(
    (groups || []).filter((group) => !group.blocked && groupDecisions[group.id] === "approve").map((group) => group.id)
  );

  const commercial = new Map();
  for (const row of included.filter((item) => item.decision.action === "include")) {
    const key = commercialKey(row);
    const list = commercial.get(key) || [];
    list.push(row);
    commercial.set(key, list);
  }

  const additions = included.filter((item) => item.decision.action === "add_experience");
  const passengers = included.reduce((sum, row) => sum + Number(row.record.passengerCount || 0), 0);
  const historical = included.filter((row) => isHistoricalRecord(row.record)).length;
  const assigned = included.filter((row) => guideAssignment(row) !== "pending").length;
  const pendingAssignment = included.length - assigned;
  const existingDepartures = [...approvedGroups].filter((id) => id.startsWith("dep-")).length;

  return {
    blockers,
    canCommit: blockers.length === 0 && included.length > 0,
    included,
    omitted,
    commercial: [...commercial.values()],
    additions,
    approvedGroups,
    summary: {
      newReservations: commercial.size,
      experiences: included.length,
      newDepartures: Math.max(0, included.filter((row) => {
        const groupId = row.grouping?.groupId;
        const join = groupId && approvedGroups.has(groupId) && (groups || []).find((group) => group.id === groupId)?.existingDeparture;
        return !join && !isPrivateLike(row.record, row.record.channelCode) && guideAssignment(row) !== "pending";
      }).length),
      existingDepartures,
      passengers,
      assigned,
      pendingAssignment,
      historical,
      omitted: omitted.length,
      pendingConflicts: blockers.length,
      selected: included.length
    }
  };
}

function customerFrom(record) {
  const names = splitPersonName(record.customerName);
  return {
    fullName: record.customerName,
    firstName: names.firstName,
    lastName: names.lastName,
    email: record.email,
    phone: record.phone
  };
}

function collectionFrom(rows) {
  const record = rows.map((row) => row.record).find((item) => item.cashToGuide || item.collectionPayee || item.passengerCashDue);
  if (!record) return {};
  return {
    cashToGuide: record.cashToGuide,
    collectionPayee: record.collectionPayee,
    passengerCashDue: record.passengerCashDue,
    collectionNotes: record.collectionNotes
  };
}

function bookingStatusFor(rows) {
  const statuses = [...new Set(rows.map((row) => row.record.bookingStatus).filter(Boolean))];
  if (statuses.length === 1) return statuses[0];
  if (rows.every((row) => isHistoricalRecord(row.record))) return rows[0].record.bookingStatus || "completed";
  return rows[0].record.bookingStatus || "draft";
}

function packageSkipFlags(rows) {
  const amounts = rows.map((row) => row.record.amount).filter(Boolean);
  if (amounts.length > 1 && amounts.every((value) => value === amounts[0])) {
    return rows.map((_, index) => index > 0);
  }
  return rows.map(() => false);
}

function departureChoiceFor(row, groups, approvedGroups, createdByGroup) {
  if (isPrivateLike(row.record, row.record.channelCode)) return { mode: "independent" };
  const groupId = row.grouping?.groupId;
  if (!groupId || !approvedGroups.has(groupId)) return { mode: "independent" };
  const group = (groups || []).find((item) => item.id === groupId);
  if (!group || group.blocked) return { mode: "independent" };
  if (group.existingDeparture?.id) return { mode: "join", departureId: group.existingDeparture.id };
  const created = createdByGroup.get(groupId);
  if (created) return { mode: "join", departureId: created };
  return { mode: "independent" };
}

export async function executeCommitPlan(client, actor, plan, groups, {
  createReservationFn = createReservation,
  addItemFn = addItem
} = {}) {
  const createdByGroup = new Map();
  const reservations = [];

  for (const rows of plan.commercial) {
    const skip = packageSkipFlags(rows);
    const historical = rows.every((row) => isHistoricalRecord(row.record));
    const items = rows.map((row, index) => itemPayload(row, {
      departureChoice: departureChoiceFor(row, groups, plan.approvedGroups, createdByGroup),
      skipAmount: skip[index]
    }));
    const first = rows[0].record;
    const bundle = await createReservationFn(client, actor, {
      channelCode: first.channelCode,
      externalCode: trimRef(first.externalRef) || undefined,
      customer: customerFrom(first),
      bookingStatus: bookingStatusFor(rows),
      currency: saleCurrency(first),
      notes: first.notes,
      ...collectionFrom(rows),
      items,
      suppressNotifications: historical
    });
    reservations.push(bundle);
    const createdItems = bundle.reservation?.items || bundle.items || [];
    rows.forEach((row, index) => {
      const groupId = row.grouping?.groupId;
      const item = createdItems[index];
      const departureId = item?.departureId || item?.departure_id;
      if (groupId && plan.approvedGroups.has(groupId) && departureId && !createdByGroup.has(groupId)) {
        createdByGroup.set(groupId, departureId);
      }
    });
  }

  for (const row of plan.additions) {
    const historical = isHistoricalRecord(row.record);
    const bundle = await addItemFn(client, actor, row.duplicate.existingReservationId, {
      ...itemPayload(row, {
        departureChoice: departureChoiceFor(row, groups, plan.approvedGroups, createdByGroup),
        skipAmount: false
      }),
      suppressNotifications: historical
    });
    reservations.push(bundle);
  }

  return { reservations };
}

export function publicCommittedJob(job, extras = {}) {
  const stats = job.stats || {};
  return {
    id: job.id,
    sourceKind: job.source_kind,
    status: job.status,
    discarded: false,
    committed: true,
    channelCode: stats.channelCode || null,
    channelName: stats.channelName || null,
    filename: stats.filename || null,
    counts: stats.counts || {},
    committedAt: stats.committedAt || null,
    result: stats.result || null,
    createdAt: job.created_at,
    ...extras
  };
}

export function committedImportStats(job, result) {
  const stats = job.stats || {};
  return {
    committed: true,
    piiRemoved: true,
    channelCode: stats.channelCode || null,
    channelName: stats.channelName || null,
    filename: stats.filename || null,
    delimiter: stats.delimiter || null,
    format: stats.format || (job.source_kind === "text" ? "fields" : "csv"),
    charCount: Number.isInteger(stats.charCount) ? stats.charCount : undefined,
    fingerprint: stats.fingerprint || previewFingerprint(stats),
    committedAt: new Date().toISOString(),
    counts: result.counts,
    result: {
      reservationIds: result.reservationIds,
      publicCodes: result.publicCodes,
      omittedLines: result.omittedLines,
      selectedLines: result.selectedLines
    }
  };
}

export function auditMetadata(result) {
  return {
    counts: result.counts,
    reservationIds: result.reservationIds,
    publicCodes: result.publicCodes,
    omitted: result.omittedLines.length
  };
}
