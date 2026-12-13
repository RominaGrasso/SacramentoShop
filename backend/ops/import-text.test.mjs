import assert from "node:assert/strict";
import test from "node:test";
import { interpretMappedRow } from "./import-interpret.js";
import { discardImportJob, nonSensitiveImportStats, previewTextImport } from "./import-service.js";
import { parseReservationText } from "./import-text.js";

const walking = {
  id: "act-walk",
  slug: "walking-tour",
  name: "Tour a pie guiado — Barrio Histórico",
  operation_kind: "regular"
};

const catalog = [walking, {
  id: "act-priv",
  slug: "private-walking-tour",
  name: "Tour guiado privado",
  operation_kind: "private"
}];

const ctx = (channelCode = "getyourguide") => ({
  channel: { id: "c1", code: channelCode, name: channelCode === "viator" ? "Viator" : "GetYourGuide" },
  catalog,
  guides: [{ id: "g1", name: "Ana Guía", kind: "guide" }],
  providers: [{ id: "p1", name: "Bodega Sur", kind: "provider" }]
});

test("parses Spanish, English and Portuguese confirmations without inventing data", () => {
  const es = parseReservationText(`
Cliente: María López
Email: maria.lopez@example.test
Teléfono: +598 99 111 222
Experiencia: Tour a pie guiado — Barrio Histórico
Fecha de actividad: 20/12/2026
Horario: 11:00
Idioma: español
Pasajeros: 2
Guía: Ana Guía
Pickup: Plaza de Armas
Importe: USD 45
Observaciones: Viaja con silla de bebé
`, { catalog });
  assert.equal(es.records[0].customerName, "María López");
  assert.equal(es.records[0].email, "maria.lopez@example.test");
  assert.equal(es.records[0].activityDate, "2026-12-20");
  assert.equal(es.records[0].assignee, "Ana Guía");

  const en = parseReservationText(`
Customer: John Smith
Email: john.smith@example.test
Activity: Tour a pie guiado — Barrio Histórico
Tour date: 2026-12-21
Time: 3:00 pm
Language: English
Guests: 3 pax
Booking reference: GYG9ABC12
Amount: 80 USD
`, { catalog });
  assert.equal(en.records[0].customerName, "John Smith");
  assert.equal(en.records[0].activityTime, "15:00");
  assert.equal(en.records[0].externalRef, "GYG9ABC12");
  assert.equal(en.records[0].language, "en");

  const pt = parseReservationText(`
Nome: Ana Costa
E-mail: ana.costa@example.test
Atividade: Tour a pie guiado — Barrio Histórico
Data da atividade: 22/12/2026
Horário: 09:30
Língua: português
Passageiros: 1 pessoa
Guia: Ana Guía
Valor: UYU 1200
`, { catalog });
  assert.equal(pt.records[0].customerName, "Ana Costa");
  assert.equal(pt.records[0].language, "pt");
  assert.equal(pt.records[0].passengerCount, "1");
});

test("missing fields stay empty and ambiguous dates are flagged for review", () => {
  const missing = parseReservationText("Hola, quiero una reserva para mañana.");
  assert.equal(missing.records[0].customerName, undefined);
  assert.equal(missing.records[0].activityDate, undefined);
  assert.equal(missing.records[0].amount, undefined);

  const ambiguous = parseReservationText("Cliente: Eva\nFecha de actividad: 06/07/2026\nExperiencia: Tour a pie guiado — Barrio Histórico");
  assert.equal(ambiguous.records[0].activityDate, undefined);
  assert.ok(ambiguous.records[0].review.some((note) => /ambigua/.test(note)));
});

test("explicit guide stays requested and is not auto-assigned", () => {
  const parsed = parseReservationText("Cliente: Luis\nFecha de actividad: 20/12/2026\nExperiencia: Tour a pie guiado — Barrio Histórico\nCon el guía Ana Guía", { catalog });
  const row = interpretMappedRow(parsed.records[0], ctx("getyourguide"));
  assert.equal(row.record.assignee.name, "Ana Guía");
  assert.equal(row.record.assignee.autoAssigned, false);
  assert.equal(row.record.modalityEffective, "regular");
});

test("Walking Tour Viator is private; GetYourGuide stays regular", () => {
  const parsed = parseReservationText("Cliente: Sam\nActivity: Tour a pie guiado — Barrio Histórico\nTour date: 2026-12-20", { catalog });
  assert.equal(interpretMappedRow(parsed.records[0], ctx("viator")).record.modalityEffective, "private");
  assert.equal(interpretMappedRow(parsed.records[0], ctx("getyourguide")).record.modalityEffective, "regular");
});

function mockClient(onQuery) {
  const sql = [];
  return {
    sql,
    query(text, params) {
      sql.push(String(text));
      return onQuery(String(text), params);
    }
  };
}

test("text preview stores structured fields without the original paste and does not write reservations", async () => {
  let stored;
  const client = mockClient((text, params) => {
    if (/FROM ops.channels/.test(text)) return { rows: [{ id: "c1", code: "whatsapp", name: "WhatsApp" }] };
    if (/FROM ops.activities/.test(text)) return { rows: [walking] };
    if (/FROM ops.guides/.test(text)) return { rows: [{ id: "g1", display_name: "Ana Guía" }] };
    if (/FROM ops.providers/.test(text)) return { rows: [] };
    if (/INSERT INTO ops.import_jobs/.test(text)) {
      stored = JSON.parse(params[1]);
      return {
        rows: [{
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          source_kind: params[0],
          status: "previewed",
          stats: stored,
          created_at: new Date().toISOString()
        }]
      };
    }
    if (/^\s*select\b/i.test(text)) return { rows: [] };
    throw new Error(`SQL inesperado: ${text}`);
  });
  const job = await previewTextImport(client, { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }, {
    sourceKind: "text",
    channelCode: "whatsapp",
    text: "Cliente: María López\nEmail: maria.lopez@example.test\nExperiencia: Tour a pie guiado — Barrio Histórico\nFecha de actividad: 20/12/2026"
  });
  assert.equal(job.sourceKind, "text");
  assert.equal(stored.rawText, undefined);
  assert.equal(stored.text, undefined);
  assert.ok(stored.records);
  assert.ok(client.sql.every((q) => !/INSERT INTO ops\.(reservations|customers|departures|notifications)/i.test(q)));
});

test("discard removes personal data and keeps only non-sensitive metadata", async () => {
  const job = {
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    source_kind: "text",
    status: "previewed",
    stats: {
      format: "fields",
      channelCode: "whatsapp",
      channelName: "WhatsApp",
      charCount: 120,
      records: [{ customerName: "María López", email: "maria.lopez@example.test", phone: "+59899111222" }],
      counts: { total: 1, valid: 0, incomplete: 1, invalid: 0 }
    }
  };
  const sanitized = nonSensitiveImportStats(job);
  assert.equal(sanitized.discarded, true);
  assert.equal(sanitized.records, undefined);
  assert.equal(JSON.stringify(sanitized).includes("maria.lopez"), false);
  assert.equal(JSON.stringify(sanitized).includes("María"), false);
  assert.equal(sanitized.channelCode, "whatsapp");
  assert.equal(sanitized.counts.total, 1);

  const client = mockClient((text, params) => {
    if (/FROM ops.import_jobs/.test(text)) return { rows: [job] };
    if (/UPDATE ops.import_jobs/.test(text)) {
      const next = JSON.parse(params[1]);
      assert.equal(next.records, undefined);
      assert.equal(JSON.stringify(next).includes("@"), false);
      return { rows: [{ ...job, status: "failed", stats: next }] };
    }
    throw new Error(`SQL inesperado: ${text}`);
  });
  const result = await discardImportJob(client, { id: "u1" }, job.id);
  assert.equal(result.ok, true);
  assert.equal(result.job.discarded, true);
  assert.ok(client.sql.every((q) => !/INSERT INTO ops\.(reservations|customers)/i.test(q)));
});
