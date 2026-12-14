import assert from "node:assert/strict";
import test from "node:test";
import { MAX_CSV_ROWS, parseCsv } from "./csv-parse.js";
import { looksLikeCsvFormula, sanitizeCsvExportCell } from "./csv-formula.js";
import { CHANNEL_PENDING_LABEL, unidentifiedChannel } from "./reservation-service.js";
import { interpretMappedRow, interpretRecords, parseImportDate, parseImportMoney } from "./import-interpret.js";
import { matchCatalog, matchPerson } from "./import-match.js";
import { suggestMapping } from "./import-mapping.js";
import { previewCsvImport } from "./import-service.js";

const walking = {
  id: "act-walk",
  slug: "walking-tour",
  name: "Tour a pie guiado — Barrio Histórico",
  operation_kind: "regular"
};

function catalogCtx(channelCode = "getyourguide") {
  return {
    channel: { id: "ch1", code: channelCode, name: channelCode === "web" ? "Web" : "GetYourGuide" },
    catalog: [walking, { id: "act-priv", slug: "private-walking-tour", name: "Tour guiado privado", operation_kind: "private" }],
    guides: [{ id: "g1", name: "Ana Guía", kind: "guide" }],
    providers: [{ id: "p1", name: "Bodega Sur", kind: "provider" }]
  };
}

test("CSV accepts UTF-8, semicolon, quotes and special characters", () => {
  const csv = "\uFEFFNombre;Experiencia;Fecha;Notas\n\"Pérez, Ñandú\";Tour a pie guiado — Barrio Histórico;13/12/2026;\"ok; con ; y 你好\"\n";
  const parsed = parseCsv(csv);
  assert.equal(parsed.delimiter, ";");
  assert.deepEqual(parsed.headers, ["Nombre", "Experiencia", "Fecha", "Notas"]);
  assert.equal(parsed.records[0][0], "Pérez, Ñandú");
  assert.equal(parsed.records[0][3], "ok; con ; y 你好");
});

test("malformed quotes and empty files are rejected", () => {
  assert.throws(() => parseCsv("a,b\n\"sin cerrar,1"), /malformado/);
  assert.throws(() => parseCsv("   "), /vacío/);
  assert.throws(() => parseCsv("solo-encabezado\n"), /encabezados y al menos un registro/);
});

test("row and size limits are enforced", () => {
  const header = "a,b";
  const lines = Array.from({ length: MAX_CSV_ROWS + 2 }, (_, i) => (i === 0 ? header : "1,2"));
  assert.throws(() => parseCsv(lines.join("\n")), /máximo/);
  assert.throws(() => parseCsv(`a,b\n${"x".repeat(400 * 1024)},y`), /tamaño/);
});

test("unknown headers stay unmapped instead of assuming GetYourGuide", () => {
  const mapping = suggestMapping(["Columna X", "FooBar", "ZZZ"]);
  assert.equal(mapping.customerName, "");
  assert.equal(mapping.experience, "");
});

test("different headers can be mapped by aliases", () => {
  const mapping = suggestMapping(["Lead traveler", "Product title", "Travel date", "Booking reference"]);
  assert.equal(mapping.customerName, "Lead traveler");
  assert.equal(mapping.experience, "Product title");
  assert.equal(mapping.activityDate, "Travel date");
  assert.equal(mapping.externalRef, "Booking reference");
  const spanish = suggestMapping(["Nombre", "Experiencia", "Fecha", "Teléfono"]);
  assert.equal(spanish.activityDate, "Fecha");
  assert.equal(spanish.purchaseDate, "");
  const timed = suggestMapping(["Nombre", "Experiencia", "Fecha", "Horario", "hora_fin", "Duración"]);
  assert.equal(timed.activityTime, "Horario");
  assert.equal(timed.activityEndTime, "hora_fin");
  assert.equal(timed.durationMinutes, "Duración");
});

test("explicit end time wins over missing catalog duration", () => {
  const row = interpretMappedRow(
    {
      customerName: "Sharon Maulany",
      experience: "Bike Tour",
      activityDate: "19/12/2026",
      activityTime: "10:00",
      activityEndTime: "13:30",
      passengerCount: "4",
      assignee: "Ana Guía"
    },
    catalogCtx()
  );
  assert.equal(row.record.activityEndTime, "13:30");
  assert.equal(row.record.durationMinutes, 210);
  assert.equal(row.record.pendingOperational, true);
});

test("invalid dates stay invalid and empty amounts stay undefined", () => {
  assert.equal(parseImportDate("32/13/2026").error, "Fecha inválida.");
  assert.equal(parseImportDate(""), undefined);
  assert.equal(parseImportMoney(""), undefined);
  assert.equal(parseImportMoney("no-es-plata").error, "Importe inválido.");
  assert.equal(parseImportMoney("12,50").amount, "12.50");
});

test("preview interpretation never invents passengers, amounts or auto-assigns guides", () => {
  const row = interpretMappedRow(
    {
      customerName: "María López",
      experience: "Tour a pie guiado — Barrio Histórico",
      activityDate: "2026-12-20",
      assignee: "Ana Guía",
      amount: undefined,
      passengerCount: undefined
    },
    catalogCtx("viator")
  );
  assert.equal(row.status, "valid");
  assert.equal(row.record.passengerCount, undefined);
  assert.equal(row.record.amount, undefined);
  assert.equal(row.record.modalityEffective, "private");
  assert.equal(row.record.assignee.id, "g1");
  assert.equal(row.record.assignee.kind, "guide");
  assert.equal(row.record.assignee.autoAssigned, false);
});

test("commercial rules keep GetYourGuide walking tours regular and web unchanged", () => {
  const gyg = interpretMappedRow(
    { customerName: "A", experience: "Tour a pie guiado — Barrio Histórico", activityDate: "20/12/2026" },
    catalogCtx("getyourguide")
  );
  const web = interpretMappedRow(
    { customerName: "A", experience: "Tour a pie guiado — Barrio Histórico", activityDate: "20/12/2026" },
    catalogCtx("web")
  );
  assert.equal(gyg.record.modalityEffective, "regular");
  assert.equal(web.record.modalityEffective, "regular");
});

test("unidentified sales channel does not invent web or whatsapp modality", () => {
  const row = interpretMappedRow(
    { customerName: "Ana Ficticia", experience: "Tour a pie guiado — Barrio Histórico", activityDate: "2026-12-20" },
    { ...catalogCtx(), channel: unidentifiedChannel() }
  );
  assert.equal(row.record.channelCode, null);
  assert.equal(row.record.channelName, CHANNEL_PENDING_LABEL);
  assert.equal(row.record.modalityEffective, null);
});

test("Walking Tour aliases map uniquely to the historic walking tour", () => {
  const ctx = catalogCtx();
  const row = interpretMappedRow(
    {
      customerName: "Ana",
      experience: "Walking Tour — Barrio Histórico",
      activityDate: "2026-12-20"
    },
    ctx
  );
  assert.equal(row.record.activitySlug, "walking-tour");
  assert.equal(row.status, "valid");
  const night = matchCatalog("Night Walking Tour", [
    walking,
    { id: "act-night", slug: "night-walking-tour", name: "Tour Nocturno: Historias, Secretos y Leyendas de Colonia", operation_kind: "regular" }
  ]);
  assert.equal(night.slug, "night-walking-tour");
  const ambiguous = matchCatalog("tour", ctx.catalog);
  assert.equal(ambiguous.unmatched, "tour");
});

test("Nela matches a unique given name and stays unmatched when two Nelas exist", () => {
  const nela = matchPerson("Nela", [
    { id: "g-nela", name: "Nela Pérez", first_name: "Nela", last_name: "Pérez", kind: "guide" }
  ]);
  assert.equal(nela.id, "g-nela");
  const displayOnly = matchPerson("Nela", [
    { id: "g-nela", name: "Nela Pérez", kind: "guide" }
  ]);
  assert.equal(displayOnly.id, "g-nela");
  const clash = matchPerson("Nela", [
    { id: "g1", name: "Nela Pérez", first_name: "Nela", kind: "guide" },
    { id: "g2", name: "Nela García", first_name: "Nela", kind: "guide" }
  ]);
  assert.equal(clash.unmatched, true);
});

test("CSV activity names import without a public catalog match", () => {
  const row = interpretMappedRow(
    {
      customerName: "Ana",
      experience: "Bodega desconocida de Colonia",
      activityDate: "2026-12-20",
      amount: "no-es-un-importe"
    },
    catalogCtx()
  );
  assert.equal(row.status, "valid");
  assert.equal(row.record.pendingOperational, true);
  assert.equal(row.record.activityId, undefined);
  assert.equal(row.record.activityName, "Bodega desconocida de Colonia");
  assert.equal(row.record.importOriginal.experience, "Bodega desconocida de Colonia");
  assert.equal(row.record.importOriginal.amount, "no-es-un-importe");
  assert.ok(row.warnings.some((item) => /Importe no reconocido/i.test(item)));
});

test("Nela with an exact display name is preferred over test homonyms", () => {
  const hit = matchPerson("Nela", [
    { id: "g-real", name: "Nela", kind: "guide" },
    { id: "g-test", name: "Nela mxjbersa", kind: "guide" }
  ]);
  assert.equal(hit.id, "g-real");
});

test("cancelled booking phrases stay cancelled and are not treated as active", () => {
  const row = interpretMappedRow(
    {
      customerName: "Ana",
      experience: "Tour a pie guiado — Barrio Histórico",
      activityDate: "2026-12-20",
      bookingStatus: "Cancelled by the customer"
    },
    catalogCtx()
  );
  assert.equal(row.record.bookingStatus, "cancelled");
  assert.equal(row.record.opsStatus, "cancelled");
});

test("revalidate without changing fields keeps the original CSV experience name", () => {
  const preview = interpretRecords(
    [{
      customerName: "Melanie Fischer",
      experience: "Walking Tour — Barrio Histórico",
      activityDate: "2026-12-20",
      language: "Inglés"
    }],
    catalogCtx(),
    { overrides: { 2: { experience: "Walking Tour — Barrio Histórico", language: "en" } } }
  );
  assert.equal(preview.rows[0].record.experienceRaw, "Walking Tour — Barrio Histórico");
  assert.equal(preview.rows[0].record.language, "en");
});

test("a catalog slug override is not stored as the imported activity name", () => {
  const preview = interpretRecords(
    [{
      customerName: "Melanie Fischer",
      experience: "Walking Tour — Barrio Histórico",
      activityDate: "2026-12-20"
    }],
    catalogCtx(),
    { overrides: { 2: { experience: "walking-tour" } } }
  );
  assert.notEqual(preview.rows[0].record.experienceRaw, "walking-tour");
});

test("optional unmatched booking status does not block a complete row", () => {
  const row = interpretMappedRow(
    {
      customerName: "Ana",
      experience: "Tour a pie guiado — Barrio Histórico",
      activityDate: "2026-12-20",
      bookingStatus: "whatever-gyg",
      assignee: "Nobody"
    },
    catalogCtx()
  );
  assert.equal(row.status, "valid");
  assert.equal(row.record.activityId, "act-walk");
  assert.equal(row.record.assignee.unmatched, true);
  assert.ok(row.warnings.some((item) => /responsable|Nobody|No se reconoció/i.test(item)));
});

test("empty required fields are incomplete; bad dates are invalid", () => {
  const incomplete = interpretMappedRow({ customerName: undefined, experience: undefined }, catalogCtx());
  assert.equal(incomplete.status, "incomplete");
  const invalid = interpretMappedRow(
    { customerName: "A", experience: "Tour a pie guiado — Barrio Histórico", activityDate: "ayer" },
    catalogCtx()
  );
  assert.equal(invalid.status, "invalid");
});

test("future CSV exports neutralize formula-looking cells", () => {
  assert.equal(looksLikeCsvFormula("=1+1"), true);
  assert.equal(sanitizeCsvExportCell("=CMD()"), "'=CMD()");
  assert.equal(sanitizeCsvExportCell("+2"), "'+2");
  assert.equal(sanitizeCsvExportCell("Ana Ficticia"), "Ana Ficticia");
});

test("formula-looking cells are kept as text and never evaluated", () => {
  const row = interpretMappedRow(
    {
      customerName: "A",
      experience: "Tour a pie guiado — Barrio Histórico",
      activityDate: "2026-12-20",
      notes: "=1+1"
    },
    catalogCtx()
  );
  assert.equal(row.record.notes, "=1+1");
});

test("previewCsvImport writes only import_jobs", async () => {
  const sql = [];
  const client = {
    query(text) {
      sql.push(String(text));
      if (/json_agg/.test(text) && /ops.activities/.test(text)) {
        return {
          rows: [{
            catalog: [walking],
            guides: [],
            providers: [],
            channels: [{ id: "c1", code: "getyourguide", name: "GetYourGuide" }]
          }]
        };
      }
      if (/FROM ops.channels/.test(text)) {
        return { rows: [{ id: "c1", code: "getyourguide", name: "GetYourGuide" }] };
      }
      if (/FROM ops.activities/.test(text)) return { rows: [walking] };
      if (/FROM ops.guides/.test(text)) return { rows: [] };
      if (/FROM ops.providers/.test(text)) return { rows: [] };
      if (/INSERT INTO ops.import_jobs/.test(text)) {
        return {
          rows: [{
            id: "11111111-1111-4111-8111-111111111111",
            source_kind: "csv",
            status: "previewed",
            stats: { filename: "a.csv", counts: { total: 1, valid: 0, incomplete: 1, invalid: 0 } },
            created_at: new Date().toISOString()
          }]
        };
      }
      if (/^\s*select\b/i.test(text)) return { rows: [] };
      throw new Error(`SQL inesperado: ${text}`);
    }
  };
  const csv = "Nombre,Experiencia,Fecha\nJuan,Tour a pie guiado — Barrio Histórico,2026-12-20\n";
  const job = await previewCsvImport(client, { id: "22222222-2222-4222-8222-222222222222" }, {
    csvText: csv,
    filename: "gyg.csv",
    channelCode: "getyourguide"
  });
  assert.equal(job.status, "previewed");
  assert.equal(job.rows.length, 1);
  assert.ok(sql.some((q) => /INSERT INTO ops.import_jobs/.test(q)));
  assert.ok(sql.every((q) => !/INSERT INTO ops\.(reservations|customers|departures|notifications)/i.test(q)));
});

test("previewCsvImport accepts an unidentified commercial channel", async () => {
  const client = {
    query(text) {
      if (/FROM ops.channels WHERE is_active = true AND/.test(String(text))) {
        throw new Error("no debe cargar un canal de catálogo");
      }
      if (/json_agg/.test(String(text)) && /ops.activities/.test(String(text))) {
        return { rows: [{ catalog: [walking], guides: [], providers: [], channels: [] }] };
      }
      if (/FROM ops.channels/.test(String(text))) return { rows: [] };
      if (/FROM ops.activities/.test(String(text))) return { rows: [walking] };
      if (/FROM ops.guides/.test(String(text))) return { rows: [] };
      if (/FROM ops.providers/.test(String(text))) return { rows: [] };
      if (/INSERT INTO ops.import_jobs/.test(String(text))) {
        return {
          rows: [{
            id: "11111111-1111-4111-8111-111111111111",
            source_kind: "csv",
            status: "previewed",
            stats: { channelCode: null, channelName: CHANNEL_PENDING_LABEL },
            created_at: new Date().toISOString()
          }]
        };
      }
      if (/^\s*select\b/i.test(String(text))) return { rows: [] };
      throw new Error(`SQL inesperado: ${text}`);
    }
  };
  const job = await previewCsvImport(client, { id: "22222222-2222-4222-8222-222222222222" }, {
    csvText: "Nombre,Experiencia,Fecha\nAna Ficticia,Tour a pie guiado — Barrio Histórico,2026-12-20\n",
    filename: "pendiente.csv",
    channelCode: ""
  });
  assert.equal(job.channelCode, null);
  assert.equal(job.channelName, CHANNEL_PENDING_LABEL);
  assert.equal(job.rows[0].record.modalityEffective, null);
});
