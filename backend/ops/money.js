/** Exact money as decimal strings. Never use IEEE floats for amounts. */

const MONEY_RE = /^-?\d+(\.\d{1,2})?$/;

export function parseMoney(value, field = "importe") {
  if (value == null || value === "") return null;
  const text = String(value).trim().replace(",", ".");
  if (!MONEY_RE.test(text)) {
    throw Object.assign(new Error(`El ${field} no es un importe válido.`), { statusCode: 400, field });
  }
  const neg = text.startsWith("-");
  const raw = neg ? text.slice(1) : text;
  const [whole, frac = ""] = raw.split(".");
  return `${neg ? "-" : ""}${whole}.${(frac + "00").slice(0, 2)}`;
}

export function parseNonNegativeMoney(value, field = "importe") {
  const parsed = parseMoney(value, field);
  if (parsed != null && parsed.startsWith("-")) {
    throw Object.assign(new Error(`El ${field} no puede ser negativo.`), { statusCode: 400, field });
  }
  return parsed;
}

export function toCents(value) {
  if (value == null || value === "") return null;
  const parsed = parseMoney(value);
  const [whole, frac = "00"] = parsed.split(".");
  const sign = whole.startsWith("-") ? -1 : 1;
  const absWhole = whole.replace("-", "");
  return sign * (Number(absWhole) * 100 + Number(frac.padEnd(2, "0").slice(0, 2)));
}

export function fromCents(cents) {
  if (cents == null) return null;
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export function addMoney(...values) {
  if (values.some((v) => v == null || v === "")) return null;
  return fromCents(values.reduce((sum, v) => sum + toCents(v), 0));
}

export function subtractMoney(left, right) {
  if (left == null || right == null) return null;
  return fromCents(toCents(left) - toCents(right));
}

export function multiplyMoney(amount, qty) {
  if (amount == null || qty == null) return null;
  if (!Number.isInteger(qty) || qty < 0) {
    throw Object.assign(new Error("La cantidad debe ser un entero no negativo."), { statusCode: 400 });
  }
  return fromCents(toCents(amount) * qty);
}

export function assertSameCurrency(rows, field = "currency") {
  const set = new Set(rows.map((row) => row[field]).filter(Boolean));
  if (set.size > 1) {
    throw Object.assign(new Error("No se suman importes en monedas distintas sin conversión explícita."), {
      statusCode: 400
    });
  }
  return set.size === 1 ? [...set][0] : null;
}
