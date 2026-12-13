/**
 * Neutralize spreadsheet formula injection for future CSV/XLSX exports.
 * Import keeps the literal text; exports must prefix dangerous cells.
 */
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

export function looksLikeCsvFormula(value) {
  return typeof value === "string" && FORMULA_PREFIX.test(value.trimStart());
}

export function sanitizeCsvExportCell(value) {
  if (value == null) return "";
  const text = String(value);
  if (looksLikeCsvFormula(text) || text.startsWith("\t") || text.startsWith("\r")) {
    return `'${text}`;
  }
  return text;
}
