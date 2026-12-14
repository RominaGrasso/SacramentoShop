import { CHANNEL_PENDING_LABEL, effectiveOperationKind } from "./reservation-service.js";
import { BOOKING_STATUSES, ITEM_OPS_STATUSES } from "./reservation-states.js";
import { foldMatchText, matchCatalog, matchPerson } from "./import-match.js";
import { findOperationalActivity, originalImportPayload } from "./import-operational-activity.js";
import { parsePositiveMinutes, resolveImportDuration } from "./import-guide-policy.js";

const TZ = "America/Montevideo";
const LANGS = { es: "es", en: "en", pt: "pt" };
const CURRENCIES = new Set(["USD", "UYU", "EUR", "GBP"]);

function fold(value) {
  return foldMatchText(value) || String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ");
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function validYmd(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) return null;
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

function parseTime(value) {
  const text = String(value || "").trim();
  if (!text) return undefined;
  const m = text.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return { error: "Horario inválido." };
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh > 23 || mm > 59) return { error: "Horario inválido." };
  return { value: `${pad2(hh)}:${pad2(mm)}` };
}

function parseDurationMinutes(value) {
  if (value == null || value === "") return undefined;
  const text = String(value).trim();
  if (!text) return undefined;
  const match = text.match(/^(\d{1,4})\s*(min|mins|minuto|minutos)?$/i);
  if (!match) return { error: "Duración inválida." };
  const minutes = parsePositiveMinutes(match[1]);
  return minutes ? { value: minutes } : { error: "Duración inválida." };
}

function formatMontevideo(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value;
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

export function parseImportDate(value) {
  const text = String(value || "").trim();
  if (!text) return undefined;
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/);
  if (iso && !iso[4]) {
    const ymd = validYmd(iso[1], iso[2], iso[3]);
    return ymd ? { date: ymd } : { error: "Fecha inválida." };
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(text) || /Z|[+-]\d{2}:\d{2}$/.test(text)) {
    const dt = new Date(text);
    if (Number.isNaN(dt.getTime())) return { error: "Fecha inválida." };
    return formatMontevideo(dt);
  }
  if (iso && iso[4]) {
    const ymd = validYmd(iso[1], iso[2], iso[3]);
    const time = parseTime(`${iso[4]}:${iso[5]}`);
    if (!ymd || time?.error) return { error: "Fecha inválida." };
    return { date: ymd, time: time.value };
  }
  const dmy = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::\d{2})?)?$/);
  if (dmy) {
    const ymd = validYmd(dmy[3], dmy[2], dmy[1]);
    if (!ymd) return { error: "Fecha inválida." };
    if (!dmy[4]) return { date: ymd };
    const time = parseTime(`${dmy[4]}:${dmy[5]}`);
    if (time.error) return { error: "Fecha inválida." };
    return { date: ymd, time: time.value };
  }
  return { error: "Fecha inválida." };
}

export function parseImportMoney(value) {
  const text = String(value || "").trim();
  if (!text) return undefined;
  let currency;
  let rest = text.replace(/\s/g, "");
  const cur = rest.match(/\b(USD|UYU|EUR|GBP)\b/i);
  if (cur) {
    currency = cur[1].toUpperCase();
    rest = rest.replace(cur[0], "");
  }
  rest = rest.replace(/[€$£]/g, "");
  if (!rest) return { error: "Importe inválido." };
  const lastComma = rest.lastIndexOf(",");
  const lastDot = rest.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    rest = lastComma > lastDot
      ? rest.replace(/\./g, "").replace(",", ".")
      : rest.replace(/,/g, "");
  } else if (lastComma >= 0) {
    const decimals = rest.length - lastComma - 1;
    rest = decimals <= 2 ? rest.replace(",", ".") : rest.replace(/,/g, "");
  } else if (lastDot >= 0) {
    const decimals = rest.length - lastDot - 1;
    if (decimals > 2) rest = rest.replace(/\./g, "");
  }
  if (!/^-?\d+(\.\d{1,2})?$/.test(rest)) return { error: "Importe inválido." };
  const [whole, frac = ""] = rest.split(".");
  return { amount: `${whole}.${(frac + "00").slice(0, 2)}`, currency };
}

function parsePassengers(value) {
  const text = String(value || "").trim();
  if (!text) return undefined;
  const m = text.match(/^(\d+)\s*(pax|pasajeros?|adultos?|adults?|personas?)?$/i);
  if (!m) return { error: "Cantidad de pasajeros inválida." };
  const n = Number(m[1]);
  if (!Number.isInteger(n) || n < 0) return { error: "Cantidad de pasajeros inválida." };
  return { value: n };
}

function parseLanguage(value) {
  const text = fold(value);
  if (!text) return undefined;
  if (["es", "esp", "spa", "espanol", "spanish", "castellano"].includes(text)) return "es";
  if (["en", "eng", "ingles", "english"].includes(text)) return "en";
  if (["pt", "por", "portugues", "portuguese", "brasileno", "brazilian"].includes(text)) return "pt";
  return { unmatched: String(value).trim() };
}

function parseModality(value) {
  const text = fold(value);
  if (!text) return undefined;
  if (text.includes("priv")) return "private";
  if (text.includes("exclu")) return "exclusive";
  if (text.includes("proveed") || text.includes("provider")) return "provider_managed";
  if (text.includes("reg") || text.includes("group") || text.includes("compart")) return "regular";
  return { unmatched: String(value).trim() };
}

function parseBookingStatus(value) {
  const text = fold(value);
  if (!text) return undefined;
  const map = {
    borrador: "draft",
    draft: "draft",
    pendiente: "pending_confirmation",
    pending: "pending_confirmation",
    pending_confirmation: "pending_confirmation",
    confirmada: "confirmed",
    confirmed: "confirmed",
    realizada: "completed",
    completed: "completed",
    cancelada: "cancelled",
    cancelled: "cancelled",
    canceled: "cancelled",
    "no show": "no_show",
    noshow: "no_show"
  };
  if (map[text] && BOOKING_STATUSES.includes(map[text])) return map[text];
  if (/\bcancel/.test(text) && !/\bno\s+cancel/.test(text)) return "cancelled";
  return { unmatched: String(value).trim() };
}

function parseOpsStatus(value) {
  const text = fold(value);
  if (!text) return undefined;
  const map = {
    pendiente: "pending_confirmation",
    pending: "pending_confirmation",
    confirmada: "confirmed",
    confirmed: "confirmed",
    realizada: "completed",
    completed: "completed",
    "no show": "no_show",
    noshow: "no_show",
    cancelada: "cancelled",
    cancelled: "cancelled",
    canceled: "cancelled",
    revision: "pending_review",
    review: "pending_review",
    pending_review: "pending_review"
  };
  if (map[text] && ITEM_OPS_STATUSES.includes(map[text])) return map[text];
  if (/\bcancel/.test(text) && !/\bno\s+cancel/.test(text)) return "cancelled";
  return { unmatched: String(value).trim() };
}

function parseCurrency(value) {
  const text = String(value || "").trim().toUpperCase();
  if (!text) return undefined;
  if (CURRENCIES.has(text)) return text;
  return { unmatched: String(value).trim() };
}


function cellLooksLikeFormula(value) {
  return typeof value === "string" && /^[=+@-]/.test(value.trim());
}

export function interpretMappedRow(raw, { channel, catalog, guides, providers, aliases = {} }) {
  const errors = [];
  const missing = [];
  const warnings = [];
  const record = {
    customerName: raw.customerName,
    phone: raw.phone,
    email: raw.email,
    channelCode: channel?.code || null,
    channelName: channel?.name || CHANNEL_PENDING_LABEL,
    externalRef: raw.externalRef,
    purchaseDate: undefined,
    experienceRaw: raw.experience,
    activityId: undefined,
    activityName: undefined,
    activitySlug: undefined,
    activityDate: undefined,
    activityTime: undefined,
    activityEndTime: undefined,
    durationMinutes: undefined,
    passengerCount: undefined,
    language: undefined,
    languageRaw: raw.language,
    modalityCsv: undefined,
    modalityEffective: undefined,
    bookingStatus: undefined,
    opsStatus: undefined,
    assignee: undefined,
    meetingPoint: raw.meetingPoint,
    notes: raw.notes,
    amount: undefined,
    currency: undefined,
    commission: undefined,
    amountRaw: raw.amount,
    amountGrossRaw: raw.amountGross,
    amountNetRaw: raw.amountNet,
    commissionRaw: raw.commission,
    currencyRaw: raw.currency,
    assigneeRaw: raw.assignee,
    providerRaw: undefined,
    pendingOperational: false
  };

  if (Array.isArray(raw.review)) {
    for (const note of raw.review) {
      if (note) missing.push(String(note));
    }
  }
  if (!raw.customerName) missing.push("Falta el nombre del cliente.");
  if (!raw.experience) missing.push("Falta la experiencia.");

  const purchase = parseImportDate(raw.purchaseDate);
  if (purchase?.error) errors.push("Fecha de compra inválida.");
  else if (purchase) record.purchaseDate = purchase.date;

  const activityDate = parseImportDate(raw.activityDate);
  if (activityDate?.error) errors.push("Fecha de actividad inválida.");
  else if (activityDate) {
    record.activityDate = activityDate.date;
    if (activityDate.time && !raw.activityTime) record.activityTime = activityDate.time;
  } else {
    missing.push("Falta la fecha de actividad.");
  }

  const activityTime = parseTime(raw.activityTime);
  if (activityTime?.error) errors.push(activityTime.error);
  else if (activityTime?.value) record.activityTime = activityTime.value;

  const activityEndTime = parseTime(raw.activityEndTime);
  if (activityEndTime?.error) errors.push("Hora de finalización inválida.");
  else if (activityEndTime?.value) record.activityEndTime = activityEndTime.value;

  const parsedDuration = parseDurationMinutes(raw.durationMinutes);
  if (parsedDuration?.error) errors.push(parsedDuration.error);
  else if (parsedDuration?.value) record.durationMinutes = parsedDuration.value;

  const pax = parsePassengers(raw.passengerCount);
  if (pax?.error) errors.push(pax.error);
  else if (pax) record.passengerCount = pax.value;

  const language = parseLanguage(raw.language);
  if (language?.unmatched) warnings.push("Idioma no reconocido. Se puede completar después.");
  else if (language) record.language = language;
  else if (LANGS[fold(raw.language)]) record.language = LANGS[fold(raw.language)];

  const activity = matchCatalog(raw.experience, catalog, aliases.experiences)
    || findOperationalActivity(catalog, raw.experience);
  if (activity && !activity.unmatched) {
    record.activityId = activity.id;
    record.activityName = activity.name;
    record.activitySlug = activity.slug;
    record.modalityEffective = effectiveOperationKind(activity, channel?.code);
    record.isPublicCatalog = activity.is_public_catalog === true;
    const catalogMinutes = Number(activity.default_duration_minutes ?? activity.defaultDurationMinutes);
    if (Number.isSafeInteger(catalogMinutes) && catalogMinutes > 0) record.catalogDurationMinutes = catalogMinutes;
    if (activity.slug && String(raw.experience || "").trim() === activity.slug) {
      record.experienceRaw = activity.name;
    }
  } else if (raw.experience) {
    record.activityName = String(raw.experience).trim();
    record.pendingOperational = true;
    if (activity?.candidates?.length) {
      warnings.push(`Hay más de una actividad con un nombre parecido (${activity.candidates.join("; ")}). Se conservará el nombre del archivo.`);
    }
  }

  const modality = parseModality(raw.modality);
  if (modality?.unmatched) record.modalityCsv = raw.modality;
  else if (modality) record.modalityCsv = modality;

  const booking = parseBookingStatus(raw.bookingStatus);
  if (booking?.unmatched) warnings.push("Estado de reserva no reconocido. Se omite el valor.");
  else if (booking) record.bookingStatus = booking;

  const ops = parseOpsStatus(raw.opsStatus);
  if (ops?.unmatched) warnings.push("Estado operativo no reconocido. Se omite el valor.");
  else if (ops) record.opsStatus = ops;
  if (record.bookingStatus === "cancelled" && !record.opsStatus) record.opsStatus = "cancelled";
  if (record.opsStatus === "cancelled" && !record.bookingStatus) record.bookingStatus = "cancelled";

  if (raw.assigneeId) {
    const [kind, id] = String(raw.assigneeId).split(":");
    const people = kind === "provider" ? providers : guides;
    const hit = people.find((person) => String(person.id) === String(id) && (!kind || person.kind === kind));
    record.assignee = hit ? { id: hit.id, name: hit.name, kind: hit.kind, autoAssigned: false } : undefined;
    if (!hit) warnings.push("El guía elegido no está activo.");
  } else if (raw.assignee) {
    const matched = matchPerson(raw.assignee, guides, aliases.assignees);
    record.assignee = matched ? { ...matched, autoAssigned: false } : undefined;
    if (matched?.unmatched) {
      record.providerRaw = matched.name;
      warnings.push(matched.reason || `No se reconoció a ${matched.name}. Se importará sin guía.`);
    }
  }

  const cash = fold(raw.cashToGuide);
  if (["yes", "si", "sí"].includes(cash)) record.cashToGuide = "yes";
  else if (["no"].includes(cash)) record.cashToGuide = "no";
  else if (["undecided", "indefinido", "pendiente"].includes(cash)) record.cashToGuide = "undecided";
  const payee = fold(raw.collectionPayee);
  if (["guide", "guia", "guía"].includes(payee)) record.collectionPayee = "guide";
  else if (["provider", "proveedor"].includes(payee)) record.collectionPayee = "provider";
  else if (["sacramento"].includes(payee)) record.collectionPayee = "sacramento";
  else if (["undecided", "indefinido"].includes(payee)) record.collectionPayee = "undecided";
  record.collectionNotes = raw.collectionNotes;
  const cashDue = parseImportMoney(raw.passengerCashDue);
  if (cashDue?.amount) record.passengerCashDue = cashDue.amount;

  if (channel?.code && raw.channel && fold(raw.channel) && fold(raw.channel) !== fold(channel.code) && fold(raw.channel) !== fold(channel.name)) {
    warnings.push("El canal del archivo no coincide con el canal seleccionado. Se conserva el canal de la importación.");
  }

  const amount = parseImportMoney(raw.amount);
  if (amount?.error) warnings.push("Importe no reconocido. Se conserva el valor original.");
  else if (amount) {
    record.amount = amount.amount;
    if (amount.currency) record.currency = amount.currency;
  }
  const gross = parseImportMoney(raw.amountGross);
  if (gross?.amount) record.amountGross = gross.amount;
  const net = parseImportMoney(raw.amountNet);
  if (net?.amount) record.amountNet = net.amount;

  const currency = parseCurrency(raw.currency);
  if (currency?.unmatched) warnings.push("Moneda no reconocida. Se conserva el valor original.");
  else if (currency) record.currency = currency;

  const commission = parseImportMoney(raw.commission);
  if (commission?.error) warnings.push("Comisión no reconocida. Se conserva el valor original.");
  else if (commission) record.commission = commission.amount;

  for (const key of Object.keys(raw)) {
    if (cellLooksLikeFormula(raw[key])) {
      // Keep the literal text; never evaluate spreadsheet formulas.
    }
  }

  const resolvedDuration = resolveImportDuration(record, record.catalogDurationMinutes);
  if (resolvedDuration) record.durationMinutes = resolvedDuration;
  if (record.activityTime && record.activityEndTime && record.activityDate && !resolveImportDuration({
    activityDate: record.activityDate,
    activityTime: record.activityTime,
    activityEndTime: record.activityEndTime
  })) {
    errors.push("La hora de finalización debe ser posterior al inicio.");
  }

  record.importOriginal = originalImportPayload(record, raw);

  let status = "valid";
  if (errors.length) status = "invalid";
  else if (missing.length) status = "incomplete";

  return { status, errors, missing, warnings, record };
}

function resolveRowChannel(raw, context) {
  const needle = fold(raw.channel);
  if (!needle) return context.channel;
  const list = context.channels?.length ? context.channels : [context.channel];
  return list.find((item) => fold(item.code) === needle || fold(item.name) === needle) || context.channel;
}

export function interpretRecords(records, context, { overrides = {} } = {}) {
  const rows = records.map((raw, index) => {
    const line = index + 2;
    const merged = { ...raw, ...(overrides[line] || overrides[String(line)] || {}) };
    const channel = resolveRowChannel(merged, context);
    const interpreted = interpretMappedRow(merged, { ...context, channel, aliases: context.aliases || {} });
    return {
      line,
      ...interpreted
    };
  });
  const stats = {
    total: rows.length,
    valid: rows.filter((row) => row.status === "valid").length,
    incomplete: rows.filter((row) => row.status === "incomplete").length,
    invalid: rows.filter((row) => row.status === "invalid").length
  };
  return { rows, stats };
}
