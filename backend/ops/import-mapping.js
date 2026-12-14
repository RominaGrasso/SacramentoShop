export const PRIMARY_IMPORT_FIELDS = [
  "customerName", "experience", "activityDate", "activityTime", "passengerCount",
  "language", "assignee"
];

export const IMPORT_FIELDS = [
  { key: "customerName", label: "Nombre del cliente" },
  { key: "phone", label: "Teléfono" },
  { key: "email", label: "Correo electrónico" },
  { key: "channel", label: "Canal comercial" },
  { key: "externalRef", label: "Referencia externa" },
  { key: "purchaseDate", label: "Fecha de compra" },
  { key: "experience", label: "Experiencia" },
  { key: "activityDate", label: "Fecha de actividad" },
  { key: "activityTime", label: "Horario de inicio" },
  { key: "activityEndTime", label: "Hora de finalización" },
  { key: "durationMinutes", label: "Duración (minutos)" },
  { key: "passengerCount", label: "Cantidad de pasajeros" },
  { key: "language", label: "Idioma" },
  { key: "modality", label: "Modalidad" },
  { key: "bookingStatus", label: "Estado de reserva" },
  { key: "opsStatus", label: "Estado operativo" },
  { key: "assignee", label: "Guía" },
  { key: "meetingPoint", label: "Lugar de recogida o encuentro" },
  { key: "notes", label: "Observaciones" },
  { key: "amount", label: "Importe" },
  { key: "amountGross", label: "Importe bruto" },
  { key: "amountNet", label: "Importe neto" },
  { key: "currency", label: "Moneda" },
  { key: "commission", label: "Comisión" }
];

const FIELD_KEYS = new Set(IMPORT_FIELDS.map((field) => field.key));

const ALIASES = {
  customerName: [
    "nombre", "nombre del cliente", "cliente", "customer", "customer name", "full name",
    "lead traveler", "traveller", "traveler", "guest name", "participant name", "nombre completo"
  ],
  phone: ["telefono", "teléfono", "phone", "mobile", "cell", "whatsapp", "celular"],
  email: ["email", "e-mail", "mail", "correo", "correo electronico", "correo electrónico"],
  channel: ["canal", "channel", "sales channel", "marketplace", "canal comercial"],
  externalRef: [
    "referencia", "referencia externa", "booking reference", "booking id", "confirmation",
    "reservation code", "external", "codigo", "código", "gyg reference", "booking number"
  ],
  purchaseDate: [
    "fecha de compra", "purchase date", "booked on", "booking date", "sold on", "created",
    "fecha de reserva"
  ],
  experience: [
    "experiencia", "activity", "product", "tour", "experience", "product title",
    "activity name", "actividad", "producto"
  ],
  activityDate: [
    "fecha", "date", "activity date", "travel date", "tour date", "fecha de actividad",
    "fecha de salida", "start date"
  ],
  activityTime: ["horario", "time", "start time", "hora", "activity time", "hora de inicio", "hora inicio"],
  activityEndTime: [
    "hora fin", "hora_fin", "end time", "finish time", "hora de fin", "hora de finalizacion",
    "hora de finalización", "activity end", "end hour"
  ],
  durationMinutes: [
    "duracion", "duración", "duration", "duration minutes", "minutos", "duration_minutes",
    "duracion minutos", "duración (minutos)"
  ],
  passengerCount: [
    "pasajeros", "pax", "participants", "travelers", "adults", "quantity", "tickets",
    "cantidad", "participantes", "numero de participantes", "número de participantes"
  ],
  language: ["idioma", "language", "tour language", "lenguaje"],
  modality: ["modalidad", "operation kind", "private", "tipo de tour", "group type"],
  bookingStatus: ["estado", "status", "booking status", "reservation status", "estado de reserva"],
  opsStatus: ["estado operativo", "ops status", "operational status"],
  assignee: [
    "guia", "guía", "guide", "proveedor", "provider", "supplier", "asignado", "assigned",
    "responsable", "responsible"
  ],
  meetingPoint: [
    "pickup", "meeting", "meeting point", "lugar", "recogida", "hotel", "pickup location",
    "punto de encuentro", "lugar de encuentro"
  ],
  notes: ["observaciones", "notes", "comments", "special requests", "remarks", "comentario"],
  amount: ["importe", "amount", "price", "total", "sale", "valor", "precio"],
  amountGross: ["importe bruto", "bruto", "gross", "retail", "gross amount", "precio bruto"],
  amountNet: ["importe neto", "neto", "net", "payout", "net amount", "precio neto"],
  currency: ["moneda", "currency"],
  commission: ["comision", "comisión", "commission", "fee"]
};

export function normalizeHeader(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[_/|]+/g, " ")
    .replace(/\s+/g, " ");
}

function aliasScore(field, header) {
  const aliases = ALIASES[field] || [];
  const normalized = normalizeHeader(header);
  if (!normalized) return 0;
  for (const alias of aliases) {
    const a = normalizeHeader(alias);
    if (normalized === a) return 3;
    if (normalized.includes(a) || a.includes(normalized)) return 2;
  }
  return 0;
}

export function suggestMapping(headers) {
  const mapping = Object.fromEntries(IMPORT_FIELDS.map((field) => [field.key, ""]));
  const used = new Set();
  const candidates = [];
  for (const field of IMPORT_FIELDS) {
    headers.forEach((header, index) => {
      const score = aliasScore(field.key, header);
      if (score >= 2) candidates.push({ field: field.key, header, index, score });
    });
  }
  candidates.sort((a, b) => b.score - a.score || IMPORT_FIELDS.findIndex((f) => f.key === a.field) - IMPORT_FIELDS.findIndex((f) => f.key === b.field));
  for (const candidate of candidates) {
    if (mapping[candidate.field] || used.has(candidate.index)) continue;
    mapping[candidate.field] = candidate.header;
    used.add(candidate.index);
  }
  return mapping;
}

export function normalizeMapping(headers, mapping = {}) {
  const headerSet = new Set(headers);
  const out = {};
  for (const field of IMPORT_FIELDS) {
    const raw = mapping[field.key];
    if (raw == null || raw === "") {
      out[field.key] = "";
      continue;
    }
    if (typeof raw === "number" && headers[raw] != null) {
      out[field.key] = headers[raw];
      continue;
    }
    const name = String(raw);
    out[field.key] = headerSet.has(name) ? name : "";
  }
  for (const key of Object.keys(mapping || {})) {
    if (!FIELD_KEYS.has(key)) continue;
  }
  return out;
}

export function mappedRecord(headers, cells, mapping) {
  const indexByHeader = new Map(headers.map((name, index) => [name, index]));
  const row = {};
  for (const field of IMPORT_FIELDS) {
    const header = mapping[field.key];
    if (!header) {
      row[field.key] = undefined;
      continue;
    }
    const index = indexByHeader.get(header);
    const value = index == null ? undefined : cells[index];
    const text = value == null ? "" : String(value).trim();
    row[field.key] = text === "" ? undefined : text;
  }
  row._cells = Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? ""]));
  return row;
}
