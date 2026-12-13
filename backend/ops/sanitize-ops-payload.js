const BLOCK = /email|phone|password|token|cookie|session|csrf|hash|passport|document/i;

export function sanitizeEventPayload(input) {
  if (!input || typeof input !== "object") return {};
  const out = {};
  for (const [key, value] of Object.entries(input)) {
    if (BLOCK.test(key)) continue;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      out[key] = sanitizeEventPayload(value);
    } else {
      out[key] = value;
    }
  }
  return out;
}
