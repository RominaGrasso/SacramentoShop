/** CSV as plain text. Never evaluate cells. */

export const MAX_CSV_BYTES = 400 * 1024;
export const MAX_CSV_ROWS = 500;
export const MAX_CSV_COLUMNS = 40;

function fail(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function countUnquoted(line, ch) {
  let n = 0;
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (c === '"') {
      if (inQuotes && line[i + 1] === '"') {
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && c === ch) {
      n += 1;
    }
  }
  return n;
}

export function detectDelimiter(text) {
  const first = String(text).split(/\r\n|\n|\r/, 1)[0] || "";
  const comma = countUnquoted(first, ",");
  const semi = countUnquoted(first, ";");
  const tab = countUnquoted(first, "\t");
  if (semi > comma && semi >= tab) return ";";
  if (tab > comma && tab > semi) return "\t";
  return ",";
}

export function parseCsv(input) {
  if (input == null) throw fail(400, "El archivo CSV está vacío.");
  const text = String(input).replace(/^\uFEFF/, "");
  if (!text.trim()) throw fail(400, "El archivo CSV está vacío.");
  if (text.includes("\u0000")) throw fail(400, "El archivo CSV no es válido.");
  if (Buffer.byteLength(text, "utf8") > MAX_CSV_BYTES) {
    throw fail(400, "El archivo supera el tamaño máximo permitido (400 KB).");
  }

  const delimiter = detectDelimiter(text);
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  const pushField = () => {
    row.push(field);
    field = "";
  };
  const pushRow = () => {
    if (row.length === 1 && row[0] === "" && rows.length === 0) {
      row = [];
      return;
    }
    if (row.every((cell) => String(cell).trim() === "") && rows.length > 0) {
      row = [];
      return;
    }
    if (row.length > MAX_CSV_COLUMNS) {
      throw fail(400, `El CSV tiene demasiadas columnas (máximo ${MAX_CSV_COLUMNS}).`);
    }
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
      continue;
    }
    if (c === '"') {
      inQuotes = true;
      continue;
    }
    if (c === delimiter) {
      pushField();
      continue;
    }
    if (c === "\n") {
      pushField();
      pushRow();
      continue;
    }
    if (c === "\r") {
      pushField();
      if (text[i + 1] === "\n") i += 1;
      pushRow();
      continue;
    }
    field += c;
  }

  if (inQuotes) throw fail(400, "El CSV está malformado: hay comillas sin cerrar.");
  pushField();
  if (row.length > 1 || (row.length === 1 && row[0] !== "")) pushRow();

  if (rows.length < 2) throw fail(400, "El CSV debe incluir encabezados y al menos un registro.");
  if (rows.length - 1 > MAX_CSV_ROWS) {
    throw fail(400, `El CSV supera el máximo de ${MAX_CSV_ROWS} registros.`);
  }

  const rawHeaders = rows[0].map((cell) => String(cell).trim());
  if (rawHeaders.every((h) => !h)) throw fail(400, "El CSV no tiene encabezados válidos.");

  const headers = rawHeaders.map((name, index) => name || `columna_${index + 1}`);
  const records = rows.slice(1).map((cells) => {
    const next = cells.slice();
    while (next.length < headers.length) next.push("");
    return next.slice(0, headers.length);
  });

  return { delimiter, headers, records };
}
