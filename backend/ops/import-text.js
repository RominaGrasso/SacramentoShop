import { parseImportDate } from "./import-interpret.js";

export const MAX_TEXT_CHARS = 20_000;
export const MAX_TEXT_BLOCKS = 20;

function fail(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function fold(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ");
}

function unique(values) {
  const seen = new Set();
  const out = [];
  for (const value of values) {
    const key = fold(value);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(String(value).trim());
  }
  return out;
}

function labeledValues(text, labels) {
  const found = [];
  const re = new RegExp(`(?:${labels.join("|")})\\s*[:\\-]\\s*(.+)`, "gi");
  let match;
  while ((match = re.exec(text))) {
    const value = String(match[1] || "").replace(/\s+/g, " ").trim();
    if (value) found.push(value.split(/\s[|/]\s/)[0].replace(/[.,;]+$/, "").trim());
  }
  return unique(found);
}

function pick(values, review, message) {
  if (!values.length) return undefined;
  if (values.length === 1) return values[0];
  review.push(`${message}: ${values.join(" / ")}`);
  return undefined;
}

function isAmbiguousNumericDate(token) {
  const m = String(token).trim().match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a <= 12 && b <= 12 && a !== b;
}

function splitBlocks(text) {
  const trimmed = text.replace(/\u0000/g, "").trim();
  if (!trimmed) return [];
  const byRule = trimmed.split(/\n\s*[-–—]{3,}\s*\n|\n{2,}(?=(?:reserva|booking|confirma(?:tion|cao|ção)|new booking|codigo|código|reference|referencia|referência)\b)/i);
  const blocks = byRule.map((block) => block.trim()).filter(Boolean);
  return blocks.length ? blocks : [trimmed];
}

function extractEmails(text) {
  return unique(text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || []);
}

function extractPhones(text) {
  const raw = text.match(/(?:\+|00)?[\d][\d\s().-]{6,}\d/g) || [];
  return unique(raw.filter((item) => {
    const digits = item.replace(/\D/g, "");
    return digits.length >= 8 && digits.length <= 15;
  }));
}

function extractDates(text, review) {
  const tokens = unique(text.match(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{4}\b/g) || []);
  const labeledActivity = labeledValues(text, [
    "fecha de actividad", "fecha de la actividad", "fecha del tour", "tour date", "activity date",
    "travel date", "data da atividade", "data do passeio", "data da experiencia", "data da experiência"
  ]);
  const labeledPurchase = labeledValues(text, [
    "fecha de compra", "fecha de reserva", "booking date", "purchased", "booked on",
    "data da compra", "data da reserva"
  ]);
  const activityPick = pick(labeledActivity, review, "Revisar fecha de actividad");
  const purchasePick = pick(labeledPurchase, review, "Revisar fecha de compra");

  const resolve = (token, label) => {
    if (!token) return undefined;
    if (isAmbiguousNumericDate(token)) {
      review.push(`Revisar ${label} ambigua (${token}).`);
      return undefined;
    }
    const parsed = parseImportDate(token);
    if (parsed?.error) {
      review.push(`Revisar ${label} inválida (${token}).`);
      return undefined;
    }
    return parsed;
  };

  let activity = resolve(activityPick, "fecha de actividad");
  const purchase = resolve(purchasePick, "fecha de compra");
  const unlabeled = tokens.filter((token) => token !== activityPick && token !== purchasePick);

  if (!activity) {
    if (unlabeled.length === 1) {
      activity = resolve(unlabeled[0], "fecha de actividad");
    } else if (unlabeled.length > 1) {
      review.push(`Revisar fechas: ${unlabeled.join(" / ")}`);
    }
  }
  return {
    activityDate: activity?.date,
    activityTime: activity?.time,
    purchaseDate: purchase?.date
  };
}

function parseClock(value) {
  const item = String(value || "").trim();
  const ampm = item.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i);
  if (ampm) {
    let hour = Number(ampm[1]);
    const min = ampm[2] || "00";
    if (fold(ampm[3]) === "pm" && hour < 12) hour += 12;
    if (fold(ampm[3]) === "am" && hour === 12) hour = 0;
    if (hour > 23) return "";
    return `${String(hour).padStart(2, "0")}:${min}`;
  }
  const hm = item.match(/(\d{1,2}):(\d{2})/);
  if (hm && Number(hm[1]) <= 23) return `${String(Number(hm[1])).padStart(2, "0")}:${hm[2]}`;
  return "";
}

function extractTimes(text, review) {
  const labeled = labeledValues(text, ["horario", "hora", "time", "start time", "horario de inicio", "hora de inicio"])
    .map(parseClock)
    .filter(Boolean);
  if (labeled.length) return pick(unique(labeled), review, "Revisar horario");
  const loose = unique([
    ...(text.match(/\b(?:a las|at|às|as)\s+\d{1,2}(?::\d{2})?\s*(?:hs|hrs|h|am|pm)?\b/gi) || []).map((item) => item.replace(/^[^\d]+/, "")),
    ...(text.match(/\b\d{1,2}:\d{2}(?:\s*(?:hs|hrs|h))?\b/gi) || [])
  ]).map(parseClock).filter(Boolean);
  return pick(unique(loose), review, "Revisar horario");
}

function extractPassengers(text, review) {
  const labeled = labeledValues(text, ["pasajeros", "pax", "participantes", "adults", "travelers", "pessoas", "passageiros", "guests"]);
  const loose = [...labeled, ...(text.match(/\b\d+\s*(?:pax|pasajeros?|adultos?|adults?|personas?|pessoas?|passageiros?|participantes?|travelers?|guests?)\b/gi) || [])];
  const counts = unique(loose.map((item) => {
    const n = String(item).match(/(\d+)/);
    return n ? n[1] : "";
  }));
  return pick(counts, review, "Revisar cantidad de pasajeros");
}

function languageCode(value) {
  const text = fold(value);
  if (["es", "esp", "spa", "espanol", "spanish", "castellano"].includes(text)) return "es";
  if (["en", "eng", "ingles", "english"].includes(text)) return "en";
  if (["pt", "por", "portugues", "portuguese", "brasileno", "brazilian"].includes(text)) return "pt";
  return undefined;
}

function extractLanguage(text, review) {
  const labeled = labeledValues(text, ["idioma", "language", "lingua", "língua", "tour language"]);
  const coded = unique(labeled.map((item) => languageCode(item) || item));
  if (coded.length) return pick(coded, review, "Revisar idioma");
  const inferred = [
    ...(fold(text).includes("espanol") || fold(text).includes("spanish") || fold(text).includes("castellano") ? ["es"] : []),
    ...(fold(text).includes("ingles") || /\benglish\b/.test(fold(text)) ? ["en"] : []),
    ...(fold(text).includes("portugues") || fold(text).includes("portuguese") ? ["pt"] : [])
  ];
  return pick(unique(inferred), review, "Revisar idioma");
}

function extractChannelHint(text) {
  const folded = fold(text);
  if (folded.includes("getyourguide") || folded.includes("gyg")) return "getyourguide";
  if (folded.includes("viator")) return "viator";
  if (folded.includes("whatsapp")) return "whatsapp";
  if (folded.includes("web propia") || folded.includes("sitio web")) return "web";
  return undefined;
}

function extractExperience(text, catalog, review) {
  const labeled = labeledValues(text, [
    "experiencia", "experiencia", "activity", "product", "tour", "passeio", "atividade", "actividad"
  ]);
  const fromLabel = pick(labeled, review, "Revisar experiencia");
  if (!catalog?.length) return fromLabel;
  const foldedText = fold(text);
  const hits = catalog
    .filter((item) => {
      const name = fold(item.name);
      const slug = fold(item.slug);
      return (name && foldedText.includes(name)) || (slug && foldedText.includes(slug.replace(/-/g, " ")));
    })
    .sort((a, b) => fold(b.name).length - fold(a.name).length);
  const distinct = [];
  for (const hit of hits) {
    if (!distinct.some((item) => fold(item.name) === fold(hit.name))) distinct.push(hit);
  }
  if (distinct.length === 1) return distinct[0].name;
  if (distinct.length > 1) {
    review.push(`Revisar experiencia: ${distinct.map((item) => item.name).join(" / ")}`);
    return undefined;
  }
  return fromLabel;
}

function extractAssignee(text, review) {
  const labeled = labeledValues(text, ["guia", "guía", "guide", "proveedor", "provider", "fornecedor", "supplier"]);
  const narrative = [];
  const re = /(?:con|with|com)\s+(?:el |la |o )?(?:guia|guía|guide|proveedor|provider|fornecedor)\s+([A-ZÁÉÍÓÚÑ][\p{L}'’.-]+(?:\s+[A-ZÁÉÍÓÚÑ][\p{L}'’.-]+){0,3})/giu;
  let match;
  while ((match = re.exec(text))) narrative.push(match[1].trim());
  return pick(unique([...labeled, ...narrative]), review, "Revisar guía o proveedor indicado");
}

function extractMeeting(text, review) {
  return pick(labeledValues(text, [
    "pickup", "meeting point", "punto de encuentro", "lugar de encuentro", "recogida",
    "hotel", "local de encontro", "ponto de encontro"
  ]), review, "Revisar lugar de encuentro");
}

function extractAmount(text, review) {
  const labeled = labeledValues(text, ["importe", "total", "precio", "price", "amount", "valor", "monto"]);
  const loose = text.match(/\b(?:USD|UYU|EUR|GBP)\s*\d+(?:[.,]\d{2})?|\b\d+(?:[.,]\d{2})?\s*(?:USD|UYU|EUR|GBP)\b|\$\s*\d+(?:[.,]\d{2})?/gi) || [];
  return pick(unique([...labeled, ...loose]), review, "Revisar importe");
}

function extractNotes(text) {
  const labeled = labeledValues(text, ["observaciones", "notas", "notes", "comments", "comentarios", "special requests", "observacoes", "observações"]);
  return labeled[0];
}

function extractName(text, review) {
  const labeled = labeledValues(text, [
    "cliente", "customer name", "customer", "nombre del cliente", "nombre", "nome",
    "lead traveler", "guest", "passageiro", "viajante"
  ]);
  const para = unique((text.match(/(?:reserva para|booking for|a nombre de|a nome de)\s+[A-ZÁÉÍÓÚÑ][^\d\n,]{2,60}/g) || [])
    .map((item) => item.replace(/^(?:reserva para|booking for|a nombre de|a nome de)\s+/i, "").trim()));
  return pick(unique([...labeled, ...para]), review, "Revisar nombre del cliente");
}

function extractRef(text, review) {
  const labeled = labeledValues(text, [
    "referencia", "referência", "booking reference", "booking id", "confirmation",
    "codigo", "código", "reservation code", "voucher"
  ]);
  const codes = unique(text.match(/\b(?:GYG|VIA)[-A-Z0-9]{4,18}\b/gi) || []).filter((code) => !code.includes("@"));
  return pick(unique([...labeled, ...codes]), review, "Revisar referencia externa");
}

function extractBlock(text, catalog) {
  const review = [];
  const dates = extractDates(text, review);
  const time = extractTimes(text, review);
  return {
    customerName: extractName(text, review),
    phone: pick(extractPhones(text), review, "Revisar teléfono"),
    email: pick(extractEmails(text), review, "Revisar correo"),
    channel: extractChannelHint(text),
    externalRef: extractRef(text, review),
    purchaseDate: dates.purchaseDate,
    experience: extractExperience(text, catalog, review),
    activityDate: dates.activityDate,
    activityTime: time || dates.activityTime,
    passengerCount: extractPassengers(text, review),
    language: extractLanguage(text, review),
    assignee: extractAssignee(text, review),
    meetingPoint: extractMeeting(text, review),
    amount: extractAmount(text, review),
    notes: extractNotes(text),
    review
  };
}

export function parseReservationText(input, { catalog } = {}) {
  const text = String(input || "").replace(/^\uFEFF/, "");
  if (!text.trim()) throw fail(400, "Pegá el texto de la confirmación.");
  if (text.length > MAX_TEXT_CHARS) throw fail(400, "El texto supera el máximo de 20.000 caracteres.");
  const blocks = splitBlocks(text);
  if (blocks.length > MAX_TEXT_BLOCKS) {
    throw fail(400, `El texto supera el máximo de ${MAX_TEXT_BLOCKS} confirmaciones.`);
  }
  return {
    charCount: text.length,
    records: blocks.map((block) => extractBlock(block, catalog || []))
  };
}
