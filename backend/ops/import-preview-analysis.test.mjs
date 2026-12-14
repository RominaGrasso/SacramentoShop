import assert from "node:assert/strict";
import test from "node:test";
import { enrichImportPreview } from "./import-preview-analysis.js";
import { previewCsvImport } from "./import-service.js";

const walking = {
  id: "act-walk",
  slug: "walking-tour",
  name: "Tour a pie guiado — Barrio Histórico",
  operation_kind: "regular",
  default_duration_minutes: 120,
  default_capacity: 8
};
const bodega = {
  id: "act-bodega",
  slug: "bodega-boutique",
  name: "Bodega familiar: visita guiada",
  operation_kind: "provider_managed",
  default_duration_minutes: 180,
  default_capacity: 12
};
const night = {
  id: "act-night",
  slug: "night-walking-tour",
  name: "Tour Nocturno",
  operation_kind: "regular",
  default_duration_minutes: 90,
  default_capacity: 8
};

const channelGyg = { id: "c-gyg", code: "getyourguide", name: "GetYourGuide" };
const channelViator = { id: "c-via", code: "viator", name: "Viator" };

function interpreted(line, record, extra = {}) {
  return { line, status: "valid", errors: [], missing: [], record, ...extra };
}

function walkingRecord(overrides = {}) {
  return {
    customerName: "María López",
    email: "maria.lopez@example.test",
    phone: "+59899111000",
    channelCode: "getyourguide",
    channelName: "GetYourGuide",
    externalRef: undefined,
    experienceRaw: walking.name,
    activityId: walking.id,
    activityName: walking.name,
    activitySlug: walking.slug,
    activityDate: "2026-12-20",
    activityTime: "11:00",
    passengerCount: 2,
    language: "es",
    modalityEffective: "regular",
    bookingStatus: "confirmed",
    opsStatus: "confirmed",
    assignee: undefined,
    ...overrides
  };
}

function context(channel = channelGyg, catalog = [walking, bodega, night]) {
  return {
    channel,
    catalog,
    guides: [{ id: "g1", name: "Ana Guía", kind: "guide" }, { id: "g2", name: "Luis Guía", kind: "guide" }],
    providers: [{ id: "p1", name: "Bodega Sur", kind: "provider" }]
  };
}

function deps(overrides = {}) {
  return {
    existingItems: [],
    findCompatibleDepartures: async () => [],
    findGuideRecommendations: async () => ({ selectedCompatible: false, selectedIssues: [], alternatives: [] }),
    ...overrides
  };
}

const silentClient = { query: async () => ({ rows: [] }) };

test("exact duplicate matches channel and external reference", async () => {
  const rows = [interpreted(2, walkingRecord({ externalRef: "GYG-100" }))];
  const existing = [{
    reservation_id: "r1",
    public_code: "SA-26-00010",
    external_code: "GYG-100",
    channel_code: "getyourguide",
    booking_status: "confirmed",
    full_name: "María López",
    email: "maria.lopez@example.test",
    phone: "+59899111000",
    activity_id: walking.id,
    activity_name: walking.name,
    language: "es",
    requested_date: "2026-12-20",
    requested_time: "11:00",
    passenger_count: 2,
    sale_amount: null,
    ops_status: "confirmed"
  }];
  const result = await enrichImportPreview(silentClient, rows, context(), deps({ existingItems: existing }));
  assert.equal(result.rows[0].duplicate.kind, "exact_duplicate");
  assert.equal(result.rows[0].duplicate.publicCode, "SA-26-00010");
  assert.equal(result.summary.exactDuplicates, 1);
});

test("possible duplicate without external reference uses customer, experience, date, time and passengers", async () => {
  const rows = [interpreted(2, walkingRecord({ externalRef: "" }))];
  const existing = [{
    reservation_id: "r2",
    public_code: "SA-26-00011",
    external_code: "",
    channel_code: "getyourguide",
    booking_status: "confirmed",
    full_name: "Maria Lopez",
    activity_id: walking.id,
    activity_name: walking.name,
    language: "es",
    requested_date: "2026-12-20",
    requested_time: "11:00",
    passenger_count: 2
  }];
  const result = await enrichImportPreview(silentClient, rows, context(), deps({ existingItems: existing }));
  assert.equal(result.rows[0].duplicate.kind, "possible_duplicate");
  assert.ok(result.rows[0].pendingReview);
});

test("same commercial reference with two experiences is not a duplicate", async () => {
  const rows = [
    interpreted(2, walkingRecord({ externalRef: "GYG-200" })),
    interpreted(3, walkingRecord({
      externalRef: "GYG-200",
      activityId: night.id,
      activityName: night.name,
      activitySlug: night.slug,
      experienceRaw: night.name,
      activityTime: "20:00"
    }))
  ];
  const result = await enrichImportPreview(silentClient, rows, context(), deps());
  assert.equal(result.rows[0].duplicate.kind, "new");
  assert.equal(result.rows[1].duplicate.kind, "new");
  assert.equal(result.rows[0].duplicate.relatedKind, "additional_experience");
  assert.equal(result.rows[1].duplicate.relatedKind, "additional_experience");
});

test("reimporting the same file marks exact duplicates of existing reservations and shows field differences", async () => {
  const rows = [
    interpreted(2, walkingRecord({ externalRef: "GYG-300", activityTime: "12:00" })),
    interpreted(3, walkingRecord({
      externalRef: "GYG-300",
      activityId: night.id,
      activityName: night.name,
      experienceRaw: night.name,
      activityTime: "20:00"
    }))
  ];
  const existing = [
    {
      reservation_id: "r3",
      public_code: "SA-26-00012",
      external_code: "GYG-300",
      channel_code: "getyourguide",
      booking_status: "confirmed",
      full_name: "María López",
      email: "maria.lopez@example.test",
      phone: "+59899111000",
      activity_id: walking.id,
      activity_name: walking.name,
      language: "es",
      requested_date: "2026-12-20",
      requested_time: "11:00",
      passenger_count: 2,
      ops_status: "confirmed"
    },
    {
      reservation_id: "r3",
      public_code: "SA-26-00012",
      external_code: "GYG-300",
      channel_code: "getyourguide",
      booking_status: "confirmed",
      full_name: "María López",
      email: "maria.lopez@example.test",
      phone: "+59899111000",
      activity_id: night.id,
      activity_name: night.name,
      language: "es",
      requested_date: "2026-12-20",
      requested_time: "20:00",
      passenger_count: 2,
      sale_amount: null,
      ops_status: "confirmed"
    }
  ];
  const first = await enrichImportPreview(silentClient, rows, context(), deps({ existingItems: existing }));
  const second = await enrichImportPreview(silentClient, rows, context(), deps({ existingItems: existing }));
  assert.equal(first.rows[0].duplicate.kind, "existing_with_differences");
  assert.ok(first.rows[0].duplicate.differences.some((diff) => diff.field === "activityTime"));
  assert.equal(first.rows[1].duplicate.kind, "exact_duplicate");
  assert.equal(second.rows[1].duplicate.kind, "exact_duplicate");
  assert.equal(second.summary.new, first.summary.new);
});

test("regular walking tours can join an existing compatible departure", async () => {
  const rows = [interpreted(2, walkingRecord())];
  const result = await enrichImportPreview(silentClient, rows, context(), deps({
    findCompatibleDepartures: async () => [{
      departureId: "d1",
      activityName: walking.name,
      startsAt: "2026-12-20T14:00:00.000Z",
      language: "es",
      capacity: 8,
      currentPassengers: 3,
      reservationCount: 1,
      responsibleKind: "guide",
      responsibleId: "g1",
      responsibleName: "Ana Guía"
    }]
  }));
  assert.equal(result.groups[0].existingDeparture.id, "d1");
  assert.equal(result.groups[0].totalPassengers, 5);
  assert.equal(result.rows[0].responsible.source, "existing_departure");
});

test("regular walking tours on GetYourGuide can be grouped", async () => {
  const rows = [
    interpreted(2, walkingRecord({ customerName: "Ana" })),
    interpreted(3, walkingRecord({ customerName: "Bruno", email: "bruno@example.test" }))
  ];
  const result = await enrichImportPreview(silentClient, rows, context(), deps());
  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].blocked, false);
  assert.equal(result.groups[0].totalPassengers, 4);
  assert.equal(result.rows[0].indicators.some((item) => item.key === "group"), true);
});

test("pending channel matches an existing reservation only for the same client", async () => {
  const unidentified = { id: null, code: null, name: "Pendiente de identificar" };
  const rows = [interpreted(2, walkingRecord({
    channelCode: null,
    channelName: "Pendiente de identificar",
    modalityEffective: null,
    externalRef: "PEND-1",
    customerName: "Ana Ficticia",
    email: "ana.ficticia@example.test"
  }))];
  const existingSame = [{
    reservation_id: "r-pend",
    public_code: "SA-26-00090",
    external_code: "PEND-1",
    channel_code: null,
    full_name: "Ana Ficticia",
    email: "ana.ficticia@example.test",
    activity_id: walking.id,
    activity_name: walking.name,
    language: "es",
    requested_date: "2026-12-20",
    requested_time: "11:00",
    passenger_count: 2
  }];
  const same = await enrichImportPreview(silentClient, rows, context(unidentified), deps({ existingItems: existingSame }));
  assert.ok(["exact_duplicate", "existing_with_differences"].includes(same.rows[0].duplicate.kind));
  assert.equal(same.rows[0].duplicate.existingReservationId, "r-pend");
  const existingOther = [{ ...existingSame[0], full_name: "Bruno Ficticio", email: "bruno.ficticio@example.test" }];
  const other = await enrichImportPreview(silentClient, rows, context(unidentified), deps({ existingItems: existingOther }));
  assert.equal(other.rows[0].duplicate.kind, "new");
});

test("unidentified channel does not assume regular grouping", async () => {
  const unidentified = { id: null, code: null, name: "Pendiente de identificar" };
  const rows = [
    interpreted(2, walkingRecord({
      channelCode: null,
      channelName: "Pendiente de identificar",
      modalityEffective: null,
      customerName: "Ana Ficticia"
    })),
    interpreted(3, walkingRecord({
      channelCode: null,
      channelName: "Pendiente de identificar",
      modalityEffective: null,
      customerName: "Bruno Ficticio",
      email: "bruno.ficticio@example.test"
    }))
  ];
  const result = await enrichImportPreview(silentClient, rows, context(unidentified), deps({
    findCompatibleDepartures: async () => {
      throw new Error("no debe agruparse sin modalidad");
    }
  }));
  assert.equal(result.groups.length, 0);
  assert.equal(result.rows[0].grouping, null);
  assert.ok(result.rows[0].indicators.some((item) => item.key === "pending-channel"));
});

test("Viator walking tours stay private and are not grouped", async () => {
  const rows = [
    interpreted(2, walkingRecord({ channelCode: "viator", modalityEffective: "private", customerName: "Ana" })),
    interpreted(3, walkingRecord({ channelCode: "viator", modalityEffective: "private", customerName: "Bruno" }))
  ];
  const result = await enrichImportPreview(silentClient, rows, context(channelViator), deps());
  assert.equal(result.groups.length, 0);
  assert.equal(result.rows[0].grouping, null);
});

test("insufficient capacity blocks grouping", async () => {
  const rows = [
    interpreted(2, walkingRecord({ passengerCount: 5, customerName: "Ana" })),
    interpreted(3, walkingRecord({ passengerCount: 5, customerName: "Bruno", email: "b@example.test" }))
  ];
  const result = await enrichImportPreview(silentClient, rows, context(), deps());
  assert.equal(result.groups[0].blocked, true);
  assert.match(result.groups[0].blockedReason, /Capacidad insuficiente/);
});

test("incompatible languages are not grouped", async () => {
  const rows = [
    interpreted(2, walkingRecord({ language: "es", customerName: "Ana" })),
    interpreted(3, walkingRecord({ language: "en", customerName: "Bruno", email: "b@example.test" }))
  ];
  const result = await enrichImportPreview(silentClient, rows, context(), deps());
  assert.equal(result.groups.length, 0);
});

test("keeps a valid explicit responsible without replacing it with a suggestion", async () => {
  const rows = [interpreted(2, walkingRecord({
    assignee: { id: "g1", name: "Ana Guía", kind: "guide", autoAssigned: false }
  }))];
  let suggestedCalled = false;
  const result = await enrichImportPreview(silentClient, rows, context(), deps({
    findGuideRecommendations: async (_client, raw) => {
      suggestedCalled = true;
      assert.equal(raw.guideAssignment, "guide:g1");
      return {
        selectedCompatible: true,
        selectedIssues: [],
        alternatives: [{ guideId: "g2", name: "Luis Guía" }]
      };
    }
  }));
  assert.equal(suggestedCalled, true);
  assert.equal(result.rows[0].responsible.source, "explicit");
  assert.equal(result.rows[0].responsible.explicit.name, "Ana Guía");
  assert.equal(result.summary.explicitResponsibles, 1);
});

test("different explicit responsibles on compatible reservations create a conflict", async () => {
  const rows = [
    interpreted(2, walkingRecord({
      customerName: "Ana",
      assignee: { id: "g1", name: "Ana Guía", kind: "guide", autoAssigned: false }
    })),
    interpreted(3, walkingRecord({
      customerName: "Bruno",
      email: "bruno@example.test",
      assignee: { id: "g2", name: "Luis Guía", kind: "guide", autoAssigned: false }
    }))
  ];
  const result = await enrichImportPreview(silentClient, rows, context(), deps({
    findGuideRecommendations: async () => ({ selectedCompatible: true, selectedIssues: [], alternatives: [] })
  }));
  assert.equal(result.groups[0].conflict, true);
  assert.equal(result.groups[0].blocked, true);
  assert.match(result.groups[0].blockedReason, /responsables explícitos distintos/);
});

test("overlapping schedules of the same explicit guide are flagged", async () => {
  const rows = [
    interpreted(2, walkingRecord({
      assignee: { id: "g1", name: "Ana Guía", kind: "guide", autoAssigned: false }
    })),
    interpreted(3, walkingRecord({
      customerName: "Otro",
      activityId: night.id,
      activityName: night.name,
      activitySlug: night.slug,
      activityTime: "11:30",
      assignee: { id: "g1", name: "Ana Guía", kind: "guide", autoAssigned: false }
    }))
  ];
  const result = await enrichImportPreview(silentClient, rows, context(), deps({
    findGuideRecommendations: async () => ({ selectedCompatible: true, selectedIssues: [], alternatives: [] })
  }));
  assert.equal(result.rows[0].responsible.source, "conflict");
  assert.equal(result.rows[1].responsible.source, "conflict");
  assert.match(result.rows[0].responsible.issues.join(" "), /mismo horario/);
  assert.match(result.rows[1].responsible.issues.join(" "), /mismo horario/);
  assert.equal(result.summary.conflicts, 2);
});

test("unknown duration on one same-day file row is a conflict on every affected row", async () => {
  const bike = {
    id: "act-bike",
    slug: "ops-bike-tour",
    name: "Bike Tour",
    operation_kind: "regular",
    default_duration_minutes: null,
    is_public_catalog: false
  };
  const rows = [
    interpreted(2, walkingRecord({
      customerName: "Sharon Maulany",
      experienceRaw: bike.name,
      activityId: bike.id,
      activityName: bike.name,
      activitySlug: bike.slug,
      activityDate: "2026-12-19",
      activityTime: "10:00",
      pendingOperational: true,
      assignee: { id: "g1", name: "Ana Guía", kind: "guide", autoAssigned: false }
    })),
    interpreted(3, walkingRecord({
      customerName: "Jennifer",
      email: "jennifer@example.test",
      activityDate: "2026-12-19",
      activityTime: "14:00",
      assignee: { id: "g1", name: "Ana Guía", kind: "guide", autoAssigned: false }
    }))
  ];
  const result = await enrichImportPreview(silentClient, rows, context(channelGyg, [walking, bodega, night, bike]), deps({
    findGuideRecommendations: async () => ({ selectedCompatible: true, selectedIssues: [], alternatives: [] })
  }));
  assert.equal(result.rows[0].responsible.source, "conflict");
  assert.equal(result.rows[1].responsible.source, "conflict");
  assert.match(result.rows[0].responsible.issues.join(" "), /no tiene duración definida/);
  assert.match(result.rows[1].responsible.issues.join(" "), /no tiene duración definida/);
  assert.equal(result.summary.conflicts, 2);
});

test("an assigned departure without duration blocks a later previewed activity", async () => {
  const client = {
    async query(text) {
      if (/json_agg/.test(text) && /ops.guides/.test(text)) {
        return {
          rows: [{
            guides: [{ id: "g1", display_name: "Ana Guía", is_active: true, languages: ["es"], usual_availability: null }],
            caps: [{ guide_id: "g1", activity_id: walking.id, slug: walking.slug }],
            cap_langs: [],
            exceptions: [],
            assigned: [{
              guide_id: "g1",
              starts_at: "2026-12-19T13:00:00.000Z",
              duration_minutes: null,
              activity_name: "Bike Tour"
            }]
          }]
        };
      }
      return { rows: [] };
    }
  };
  const rows = [interpreted(2, walkingRecord({
    activityDate: "2026-12-19",
    activityTime: "14:00",
    assignee: { id: "g1", name: "Ana Guía", kind: "guide", autoAssigned: false }
  }))];
  const result = await enrichImportPreview(client, rows, context(), {
    existingItems: [],
    findCompatibleDepartures: async () => []
  });
  assert.equal(result.rows[0].responsible.source, "conflict");
  assert.match(result.rows[0].responsible.issues.join(" "), /Bike Tour/);
  assert.match(result.rows[0].responsible.issues.join(" "), /no tiene duración definida/);
});

test("historical completed activities keep the indicated responsible without requiring availability", async () => {
  let recommendations = 0;
  const client = {
    async query(text) {
      if (/FROM ops.guides WHERE id/.test(text)) {
        return { rows: [{ id: "g1", display_name: "Ana Guía", is_active: false, languages: ["es"] }] };
      }
      if (/FROM ops.guide_activities/.test(text)) return { rows: [{ activity_ok: true }] };
      return { rows: [] };
    }
  };
  const rows = [interpreted(2, walkingRecord({
    activityDate: "2024-01-10",
    opsStatus: "completed",
    bookingStatus: "completed",
    assignee: { id: "g1", name: "Ana Guía", kind: "guide", autoAssigned: false }
  }))];
  const result = await enrichImportPreview(client, rows, context(), deps({
    findGuideRecommendations: async () => {
      recommendations += 1;
      throw new Error("no debe consultar disponibilidad futura");
    }
  }));
  assert.equal(recommendations, 0);
  assert.equal(result.rows[0].responsible.source, "explicit");
  assert.equal(result.rows[0].responsible.historical, true);
  assert.match(result.rows[0].responsible.issues.join(" "), /histórico/);
});

test("past confirmed activities keep an explicit guide without current availability", async () => {
  const rows = [interpreted(2, walkingRecord({
    activityDate: "2026-12-11",
    activityTime: "11:00",
    durationMinutes: 120,
    opsStatus: "confirmed",
    bookingStatus: "confirmed",
    assignee: { id: "g1", name: "Nela Carbajal", kind: "guide", autoAssigned: false }
  }))];
  const result = await enrichImportPreview(silentClient, rows, context(), deps({
    findGuideRecommendations: async () => {
      throw new Error("no debe consultar disponibilidad actual de una actividad pasada");
    }
  }));
  assert.equal(result.rows[0].responsible.source, "explicit");
  assert.equal(result.summary.conflicts, 0);
  assert.equal(result.rows[0].responsible.historical, true);
});

test("provider-managed activities do not require a guide", async () => {
  const rows = [interpreted(2, walkingRecord({
    activityId: bodega.id,
    activityName: bodega.name,
    activitySlug: bodega.slug,
    modalityEffective: "provider_managed",
    assignee: { id: "p1", name: "Bodega Sur", kind: "provider", autoAssigned: false }
  }))];
  const result = await enrichImportPreview(silentClient, rows, context(), deps({
    findGuideRecommendations: async () => {
      throw new Error("no debe sugerir guía para proveedor exclusivo");
    }
  }));
  assert.equal(result.rows[0].responsible.requiresGuide, false);
  assert.ok(["explicit", "not_required"].includes(result.rows[0].responsible.source));
  assert.equal(result.groups.length, 0);
});

test("postgres language arrays and capability languages do not create false conflicts", async () => {
  let inflight = 0;
  const client = {
    async query(text) {
      inflight += 1;
      assert.equal(inflight, 1, "el cliente pg no admite consultas concurrentes");
      await new Promise((resolve) => setTimeout(resolve, 4));
      inflight -= 1;
      if (/json_agg/.test(text) && /ops.guides/.test(text)) {
        return {
          rows: [{
            guides: [{
              id: "g-nela",
              display_name: "Nela",
              is_active: true,
              languages: "{es,en,pt}",
              usual_availability: null
            }],
            caps: [{ guide_id: "g-nela", activity_id: walking.id, slug: walking.slug }],
            cap_langs: [{ guide_id: "g-nela", languages: ["es", "en", "pt"] }],
            exceptions: [],
            assigned: []
          }]
        };
      }
      return { rows: [] };
    }
  };
  const rows = [interpreted(2, walkingRecord({
    language: "en",
    isPublicCatalog: true,
    assignee: { id: "g-nela", name: "Nela", kind: "guide", autoAssigned: false }
  }))];
  const catalog = [{ ...walking, is_public_catalog: true }];
  const result = await enrichImportPreview(client, rows, context(channelGyg, catalog), {
    existingItems: [],
    findCompatibleDepartures: async () => []
  });
  assert.equal(result.rows[0].responsible.source, "explicit");
  assert.equal(result.rows[0].responsible.issues.join(""), "");
  assert.equal(result.summary.conflicts, 0);
});

test("different experiences for the same customer and date are not file duplicates", async () => {
  const rows = [
    interpreted(2, walkingRecord({
      customerName: "Jake y Naomi",
      externalRef: "",
      activityId: undefined,
      activitySlug: undefined,
      experienceRaw: "Degustación Vinos del Mundo",
      activityName: "Degustación Vinos del Mundo",
      pendingOperational: true
    })),
    interpreted(3, walkingRecord({
      customerName: "Jake y Naomi",
      email: "jake@example.test",
      externalRef: "",
      activityId: "act-cab",
      activitySlug: "ops-cabalgata",
      experienceRaw: "Cabalgata",
      activityName: "Cabalgata"
    }))
  ];
  const result = await enrichImportPreview(silentClient, rows, context(), deps());
  assert.equal(result.rows[0].duplicate.kind, "new");
  assert.equal(result.rows[1].duplicate.kind, "new");
  assert.equal(result.summary.possibleDuplicates, 0);
});

test("operational activities skip catalog capability conflicts and keep original names", async () => {
  const client = {
    async query(text) {
      if (/json_agg/.test(text) && /ops.guides/.test(text)) {
        return {
          rows: [{
            guides: [{ id: "g1", display_name: "Nela", is_active: true, languages: ["es"], usual_availability: null }],
            caps: [],
            cap_langs: [],
            exceptions: [],
            assigned: []
          }]
        };
      }
      return { rows: [] };
    }
  };
  const rows = [interpreted(2, walkingRecord({
    pendingOperational: true,
    activityId: "act-new",
    activityName: "Cabalgata CSV",
    experienceRaw: "Cabalgata CSV",
    language: undefined,
    assignee: { id: "g1", name: "Nela", kind: "guide", autoAssigned: false }
  }))];
  const catalog = [{ id: "act-new", name: "Cabalgata CSV", slug: "ops-cabalgata", is_public_catalog: false, default_duration_minutes: 120 }];
  const result = await enrichImportPreview(client, rows, context(channelGyg, catalog), {
    existingItems: [],
    findCompatibleDepartures: async () => []
  });
  assert.equal(result.rows[0].responsible.source, "explicit");
  assert.equal(result.rows[0].responsible.issues.join(""), "");
  assert.equal(result.summary.explicitResponsibles, 1);
  assert.equal(result.summary.conflicts, 0);
});

test("compatible departures for many import rows use a single query", async () => {
  const sql = [];
  const client = {
    async query(text) {
      sql.push(String(text));
      return { rows: [] };
    }
  };
  const rows = [0, 1, 2, 3, 4].map((hour) => interpreted(hour + 2, walkingRecord({
    activityTime: `1${hour}:00`,
    customerName: `Pasajero ${hour}`,
    externalRef: `GYG-SLOT-${hour}`
  })));
  await enrichImportPreview(client, rows, context());
  const departureSql = sql.filter((text) => /FROM ops\.departures/i.test(text));
  assert.equal(departureSql.length, 1);
  assert.match(departureSql[0], /unnest/i);
});

test("preview writes only import_jobs and never reservations, assignments or fees", async () => {
  const sql = [];
  const client = {
    query(text) {
      sql.push(String(text));
      if (/json_agg/.test(text) && /ops.activities/.test(text)) {
        return { rows: [{ catalog: [walking], guides: [], providers: [], channels: [channelGyg] }] };
      }
      if (/FROM ops.channels/.test(text)) return { rows: [channelGyg] };
      if (/FROM ops.activities WHERE is_active/.test(text)) return { rows: [walking] };
      if (/INSERT INTO ops.import_jobs/.test(text)) {
        return {
          rows: [{
            id: "11111111-1111-4111-8111-111111111111",
            source_kind: "csv",
            status: "previewed",
            stats: { counts: { total: 1, valid: 1, incomplete: 0, invalid: 0 } },
            created_at: new Date().toISOString()
          }]
        };
      }
      if (/^\s*select\b/i.test(text)) return { rows: [] };
      throw new Error(`escritura inesperada: ${text}`);
    }
  };
  const csv = "Nombre,Experiencia,Fecha,Horario,Idioma,Pasajeros,Referencia\nMaría López,Tour a pie guiado — Barrio Histórico,2026-12-20,11:00,es,2,GYG-400\n";
  const job = await previewCsvImport(client, { id: "22222222-2222-4222-8222-222222222222" }, {
    csvText: csv,
    filename: "reimport.csv",
    channelCode: "getyourguide"
  });
  assert.equal(job.status, "previewed");
  assert.ok(job.rows[0].indicators.some((item) => item.key === "new"));
  assert.ok(sql.some((q) => /INSERT INTO ops.import_jobs/.test(q)));
  assert.ok(sql.every((q) => !/\b(insert|update|delete)\b/i.test(q) || /ops\.import_jobs/i.test(q)));
  assert.ok(sql.every((q) => !/INSERT INTO ops\.(reservations|customers|departures|departure_assignments|notifications)/i.test(q)));
});
