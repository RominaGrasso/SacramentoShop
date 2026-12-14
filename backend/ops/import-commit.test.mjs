import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCommitPlan,
  committedImportStats,
  executeCommitPlan,
  mergeDecisions,
  previewFingerprint
} from "./import-commit.js";
import { commitImportJob, importPreviewExpired, patchImportPreview, publicImportFailure } from "./import-service.js";

const walking = {
  activityId: "act-walk",
  activityName: "Tour a pie guiado — Barrio Histórico",
  activitySlug: "walking-tour",
  channelCode: "getyourguide",
  customerName: "María López",
  activityDate: "2026-12-20",
  activityTime: "11:00",
  passengerCount: 2,
  language: "es",
  modalityEffective: "regular"
};

function row(line, record, extra = {}) {
  return {
    line,
    status: extra.status || "valid",
    errors: [],
    missing: extra.missing || [],
    record: { ...walking, ...record },
    duplicate: extra.duplicate || { kind: "new" },
    grouping: extra.grouping || null,
    responsible: extra.responsible || { source: "pending", issues: [] },
    pendingReview: Boolean(extra.pendingReview)
  };
}

test("editing decisions revalidate duplicates and default exact duplicates to omit", () => {
  const rows = mergeDecisions([
    row(2, { externalRef: "GYG-1" }, { duplicate: { kind: "exact_duplicate", publicCode: "SA-26-1" } }),
    row(3, { customerName: "Otro" }, { duplicate: { kind: "new" } })
  ]);
  assert.equal(rows[0].decision.action, "omit");
  assert.equal(rows[1].decision.action, "include");
  const plan = buildCommitPlan(rows, []);
  assert.equal(plan.summary.omitted, 1);
  assert.equal(plan.summary.newReservations, 1);
  assert.equal(plan.canCommit, true);
});

test("commit plan lists every responsible conflict, not only the first", () => {
  const plan = buildCommitPlan(mergeDecisions([
    row(2, { customerName: "Sharon Maulany", activityName: "Bike Tour" }, {
      responsible: { source: "conflict", issues: ["sin duración"] }
    }),
    row(3, { customerName: "Jennifer" }, {
      responsible: { source: "conflict", issues: ["solapamiento"] }
    })
  ]));
  assert.equal(plan.canCommit, false);
  assert.equal(plan.blockers.length, 2);
  assert.match(plan.blockers[0], /Sharon Maulany/);
  assert.match(plan.blockers[1], /Jennifer/);
});

test("possible duplicates require an explicit administrative decision", () => {
  const rows = mergeDecisions([
    row(2, { externalRef: "" }, { duplicate: { kind: "possible_duplicate" } })
  ]);
  const plan = buildCommitPlan(rows, []);
  assert.equal(plan.canCommit, false);
  assert.match(plan.blockers[0], /decisión administrativa/);
});

test("partial selection omits unselected rows", () => {
  const rows = mergeDecisions([
    row(2, { customerName: "Ana" }),
    row(3, { customerName: "Bruno", email: "b@example.test" })
  ], { 3: { action: "omit" } });
  const plan = buildCommitPlan(rows, []);
  assert.equal(plan.included.length, 1);
  assert.equal(plan.omitted.length, 1);
  assert.equal(plan.summary.newReservations, 1);
});

test("unidentified channel keeps the same external reference as separate reservations", async () => {
  const rows = mergeDecisions([
    row(2, { channelCode: null, externalRef: "REF-PENDIENTE", customerName: "Ana Ficticia" }),
    row(3, { channelCode: null, externalRef: "REF-PENDIENTE", customerName: "Bruno Ficticio" })
  ]);
  const plan = buildCommitPlan(rows, []);
  assert.equal(plan.commercial.length, 2);
});

test("pending channel still keeps one commercial reservation for the same customer and reference", async () => {
  const rows = mergeDecisions([
    row(2, { channelCode: null, externalRef: "PKG-PENDIENTE", customerName: "Ana Ficticia", amount: "80.00" }),
    row(3, {
      channelCode: null,
      externalRef: "PKG-PENDIENTE",
      customerName: "Ana Ficticia",
      activityId: "act-night",
      activityName: "Tour Nocturno",
      activityTime: "20:00",
      amount: "80.00"
    })
  ]);
  const plan = buildCommitPlan(rows, []);
  assert.equal(plan.commercial.length, 1);
  assert.equal(plan.commercial[0].length, 2);
});

test("multiple experiences with the same reference become one commercial reservation", async () => {
  const rows = mergeDecisions([
    row(2, { externalRef: "GYG-9", amount: "100.00", currency: "USD" }),
    row(3, {
      externalRef: "GYG-9",
      activityId: "act-night",
      activityName: "Tour Nocturno",
      activityTime: "20:00",
      amount: "100.00",
      currency: "USD"
    })
  ]);
  const plan = buildCommitPlan(rows, []);
  assert.equal(plan.commercial.length, 1);
  assert.equal(plan.commercial[0].length, 2);
  let created;
  await executeCommitPlan({}, { id: "u1" }, plan, [], {
    createReservationFn: async (_c, _a, body) => {
      created = body;
      assert.equal(body.items.length, 2);
      assert.equal(body.externalCode, "GYG-9");
      assert.equal(body.items[0].saleAmount, "100.00");
      assert.equal(body.items[1].saleAmount, undefined);
      return { reservation: { id: "r1", public_code: "SA-26-00020" }, items: [{ departure_id: "d1" }, { departure_id: "d2" }] };
    }
  });
  assert.equal(created.items[0].activityId, "act-walk");
  assert.equal(created.items[1].activityId, "act-night");
});

test("approved grouping joins an existing departure", async () => {
  const grouping = { groupId: "dep-d1", existingDeparture: { id: "d1" } };
  const rows = mergeDecisions([
    row(2, walking, { grouping, responsible: { source: "existing_departure" } })
  ]);
  const groups = [{ id: "dep-d1", blocked: false, existingDeparture: { id: "d1" }, lines: [2] }];
  const plan = buildCommitPlan(rows, groups, { "dep-d1": "approve" });
  let joined;
  await executeCommitPlan({}, { id: "u1" }, plan, groups, {
    createReservationFn: async (_c, _a, body) => {
      joined = body.items[0].departureChoice;
      return { reservation: { id: "r1", public_code: "SA-26-00021" }, items: [{ departure_id: "d1" }] };
    }
  });
  assert.deepEqual(joined, { mode: "join", departureId: "d1" });
});

test("explicit responsible is preserved and suggested guides are not assigned without approval", async () => {
  const explicit = mergeDecisions([
    row(2, walking, {
      responsible: { source: "explicit", explicit: { id: "g1", name: "Ana Guía", kind: "guide" } }
    })
  ]);
  const suggested = mergeDecisions([
    row(2, walking, {
      responsible: { source: "suggested", suggested: { id: "g2", name: "Luis Guía", kind: "guide" } }
    })
  ]);
  let assignment;
  await executeCommitPlan({}, { id: "u1" }, buildCommitPlan(explicit, []), [], {
    createReservationFn: async (_c, _a, body) => {
      assignment = body.items[0].guideAssignment;
      return { reservation: { id: "r1", public_code: "SA-1" }, items: [{}] };
    }
  });
  assert.equal(assignment, "guide:g1");
  await executeCommitPlan({}, { id: "u1" }, buildCommitPlan(suggested, []), [], {
    createReservationFn: async (_c, _a, body) => {
      assignment = body.items[0].guideAssignment;
      return { reservation: { id: "r2", public_code: "SA-2" }, items: [{}] };
    }
  });
  assert.equal(assignment, "pending");
});

test("cancelled rows commit as cancelled bookings, not as active drafts", async () => {
  const rows = mergeDecisions([
    row(2, { bookingStatus: "cancelled", opsStatus: "cancelled" }, {
      responsible: { source: "explicit", explicit: { id: "g1", name: "Ana Guía", kind: "guide" } }
    })
  ]);
  let body;
  await executeCommitPlan({}, { id: "u1" }, buildCommitPlan(rows, []), [], {
    createReservationFn: async (_c, _a, payload) => {
      body = payload;
      return { reservation: { id: "r1", public_code: "SA-C" }, items: [{}] };
    }
  });
  assert.equal(body.bookingStatus, "cancelled");
  assert.equal(body.items[0].opsStatus, "cancelled");
  assert.equal(body.items[0].guideAssignment, "pending");
  assert.deepEqual(body.items[0].departureChoice, { mode: "independent" });
  assert.equal(body.suppressNotifications, true);
  assert.equal(body.cancelledAt, undefined);
  assert.equal(body.items[0].importOriginal.cancelledAtSource, "imported_at");
  assert.equal(body.items[0].confirmGuideWarnings, false);
});

test("cancelled rows keep the original cancellation timestamp when the CSV provides it", async () => {
  const cancelledAt = "2026-11-02T15:30:00.000Z";
  const rows = mergeDecisions([
    row(2, { bookingStatus: "cancelled", opsStatus: "cancelled", cancelledAt })
  ]);
  let body;
  await executeCommitPlan({}, { id: "u1" }, buildCommitPlan(rows, []), [], {
    createReservationFn: async (_c, _a, payload) => {
      body = payload;
      return { reservation: { id: "r1", public_code: "SA-C2" }, items: [{}] };
    }
  });
  assert.equal(body.cancelledAt, cancelledAt);
  assert.equal(body.items[0].cancelledAt, cancelledAt);
  assert.equal(body.items[0].importOriginal.cancelledAtSource, "csv");
});

test("constraint failures become a clear import error without leaking SQL", () => {
  const mapped = publicImportFailure({
    code: "23514",
    constraint: "reservations_cancel_consistency",
    message: 'new row for relation "reservations" violates check constraint "reservations_cancel_consistency"'
  });
  assert.equal(mapped.statusCode, 409);
  assert.match(mapped.message, /fecha de cancelación/);
  assert.equal(mapped.message.includes("violates"), false);
});

test("past confirmed activities keep the guide without marking them completed", async () => {
  const rows = mergeDecisions([
    row(2, {
      opsStatus: "confirmed",
      bookingStatus: "confirmed",
      activityDate: "2026-12-11",
      activityTime: "11:00",
      durationMinutes: 120,
      customerName: "Melanie Fischer"
    }, {
      responsible: { source: "explicit", explicit: { id: "g1", name: "Nela Carbajal", kind: "guide" }, historical: true }
    })
  ]);
  let body;
  await executeCommitPlan({}, { id: "u1" }, buildCommitPlan(rows, []), [], {
    createReservationFn: async (_c, _a, payload) => {
      body = payload;
      return { reservation: { id: "r1", public_code: "SA-P" }, items: [{}] };
    }
  });
  assert.equal(body.bookingStatus, "confirmed");
  assert.equal(body.items[0].opsStatus, "pending_review");
  assert.equal(body.items[0].guideAssignment, "guide:g1");
  assert.equal(body.items[0].guidePolicy.skipCompatibility, true);
  assert.equal(body.items[0].guidePolicy.elapsed, true);
  assert.equal(body.suppressNotifications, true);
});

test("historical activities keep status, keep the guide and suppress notifications", async () => {
  const rows = mergeDecisions([
    row(2, {
      opsStatus: "completed",
      bookingStatus: "completed",
      activityDate: "2024-01-10"
    }, {
      responsible: { source: "explicit", explicit: { id: "g1", name: "Ana Guía", kind: "guide" }, historical: true }
    })
  ]);
  let body;
  await executeCommitPlan({}, { id: "u1" }, buildCommitPlan(rows, []), [], {
    createReservationFn: async (_c, _a, payload) => {
      body = payload;
      return { reservation: { id: "r1", public_code: "SA-H" }, items: [{}] };
    }
  });
  assert.equal(body.bookingStatus, "completed");
  assert.equal(body.items[0].opsStatus, "completed");
  assert.equal(body.items[0].guideAssignment, "guide:g1");
  assert.equal(body.items[0].allowInactiveGuide, true);
  assert.equal(body.items[0].guidePolicy.skipCompatibility, true);
  assert.equal(body.items[0].guidePolicy.requireCapability, false);
  assert.equal(body.suppressNotifications, true);
});

test("operational explicit guides stay assigned without requiring catalog capabilities", async () => {
  const rows = mergeDecisions([
    row(2, {
      pendingOperational: true,
      isPublicCatalog: false,
      activityId: undefined,
      experienceRaw: "Cabalgata CSV",
      activityName: "Cabalgata CSV"
    }, {
      responsible: { source: "explicit", explicit: { id: "g1", name: "Nela", kind: "guide" } }
    })
  ]);
  let body;
  await executeCommitPlan({}, { id: "u1" }, buildCommitPlan(rows, []), [], {
    createReservationFn: async (_c, _a, payload) => {
      body = payload;
      return { reservation: { id: "r1", public_code: "SA-O" }, items: [{}] };
    }
  });
  assert.equal(body.items[0].guideAssignment, "guide:g1");
  assert.equal(body.items[0].guidePolicy.requireCapability, false);
  assert.equal(body.items[0].guidePolicy.requireLanguage, true);
  assert.equal(body.items[0].confirmGuideWarnings, false);
});

test("future reservations keep notifications enabled", async () => {
  const rows = mergeDecisions([row(2, walking)]);
  let body;
  await executeCommitPlan({}, { id: "u1" }, buildCommitPlan(rows, []), [], {
    createReservationFn: async (_c, _a, payload) => {
      body = payload;
      return { reservation: { id: "r1", public_code: "SA-F" }, items: [{}] };
    }
  });
  assert.equal(body.suppressNotifications, false);
  assert.equal(body.items[0].confirmGuideWarnings, false);
  assert.equal(body.items[0].guidePolicy.requireCapability, false);
});

test("unknown CSV activity names can be confirmed without a catalog id", () => {
  const rows = mergeDecisions([
    row(2, { activityId: undefined, experienceRaw: "Cabalgata especial CSV", activityName: "Cabalgata especial CSV" })
  ]);
  const plan = buildCommitPlan(rows, []);
  assert.equal(plan.canCommit, true);
  assert.equal(plan.included[0].record.experienceRaw, "Cabalgata especial CSV");
});

test("provider-managed activities do not require a guide", async () => {
  const rows = mergeDecisions([
    row(2, { modalityEffective: "provider_managed", activityId: "act-bodega" }, {
      responsible: { source: "not_required", requiresGuide: false }
    })
  ]);
  let assignment;
  await executeCommitPlan({}, { id: "u1" }, buildCommitPlan(rows, []), [], {
    createReservationFn: async (_c, _a, body) => {
      assignment = body.items[0].guideAssignment;
      return { reservation: { id: "r1", public_code: "SA-P" }, items: [{}] };
    }
  });
  assert.equal(assignment, "none");
});

test("rollback keeps the preview when a selected row fails", async () => {
  const rows = mergeDecisions([row(2, walking), row(3, { customerName: "Bruno", email: "b@example.test" })]);
  await assert.rejects(
    () => executeCommitPlan({}, { id: "u1" }, buildCommitPlan(rows, []), [], {
      createReservationFn: async (_c, _a, body) => {
        if (body.customer.fullName === "Bruno") throw Object.assign(new Error("capacidad"), { statusCode: 409 });
        return { reservation: { id: "r1", public_code: "SA-1" }, items: [{}] };
      }
    }),
    /capacidad/
  );
});

test("fingerprint changes after edits and committed stats drop personal data", () => {
  const before = previewFingerprint({ records: [1], overrides: {}, decisions: {} });
  const after = previewFingerprint({ records: [1], overrides: { 2: { email: "nuevo@example.test" } }, decisions: {} });
  assert.notEqual(before, after);
  const stats = committedImportStats(
    { source_kind: "csv", stats: { channelCode: "getyourguide", filename: "a.csv", records: [{ email: "x@y.z" }] } },
    {
      counts: { reservations: 1, experiences: 1, omitted: 0 },
      reservationIds: ["r1"],
      publicCodes: ["SA-26-00001"],
      omittedLines: [],
      selectedLines: [2]
    }
  );
  assert.equal(stats.committed, true);
  assert.equal(stats.records, undefined);
  assert.equal(JSON.stringify(stats).includes("@"), false);
  assert.deepEqual(stats.result.publicCodes, ["SA-26-00001"]);
});

test("expired and discarded jobs cannot be confirmed", async () => {
  const expired = {
    id: "11111111-1111-4111-8111-111111111111",
    source_kind: "csv",
    status: "previewed",
    stats: { expiresAt: new Date(Date.now() - 1000).toISOString(), records: [{ email: "ana.ficticia@example.test" }] },
    created_at: new Date(Date.now() - 48 * 3600 * 1000).toISOString()
  };
  assert.equal(importPreviewExpired(expired), true);
  let stored = expired;
  const client = {
    async query(text, params) {
      if (/FOR UPDATE/.test(text) || (/FROM ops.import_jobs/.test(text) && !/UPDATE/.test(text))) {
        return { rows: [stored] };
      }
      if (/UPDATE ops.import_jobs/.test(text)) {
        stored = { ...stored, status: "failed", stats: JSON.parse(params[1]) };
        return { rows: [stored] };
      }
      throw new Error(`SQL inesperado: ${text}`);
    }
  };
  await assert.rejects(() => commitImportJob(client, { id: "u1" }, expired.id, {}), /venció/);
  assert.equal(stored.status, "failed");
  assert.equal(stored.stats.expired, true);
  assert.equal(JSON.stringify(stored.stats).includes("@"), false);
  stored = { ...expired, status: "failed", stats: { discarded: true } };
  await assert.rejects(() => commitImportJob(client, { id: "u1" }, expired.id, {}), /descartada/);
});

test("commit is idempotent under a second confirmation of the same job", async () => {
  const committed = {
    id: "11111111-1111-4111-8111-111111111111",
    source_kind: "csv",
    status: "committed",
    stats: {
      committed: true,
      channelCode: "getyourguide",
      result: { publicCodes: ["SA-26-00001"], reservationIds: ["r1"] },
      counts: { reservations: 1 }
    },
    created_at: new Date().toISOString()
  };
  const client = {
    async query(text) {
      if (/FOR UPDATE/.test(text)) return { rows: [committed] };
      throw new Error(`SQL inesperado: ${text}`);
    }
  };
  const first = await commitImportJob(client, { id: "u1" }, committed.id, {});
  const second = await commitImportJob(client, { id: "u1" }, committed.id, {});
  assert.equal(first.status, "committed");
  assert.equal(second.result.publicCodes[0], "SA-26-00001");
  assert.equal(first.result.reservationIds[0], second.result.reservationIds[0]);
});

test("commit rejects a stale fingerprint after concurrent preview changes", async () => {
  const job = {
    id: "11111111-1111-4111-8111-111111111111",
    source_kind: "csv",
    status: "previewed",
    stats: {
      channelCode: "getyourguide",
      format: "csv",
      headers: ["Nombre"],
      records: [["Ana"]],
      mapping: {},
      overrides: { 2: { customerName: "Ana" } }
    }
  };
  const client = {
    async query(text) {
      if (/FOR UPDATE/.test(text)) return { rows: [job] };
      throw new Error(`SQL inesperado: ${text}`);
    }
  };
  await assert.rejects(
    () => commitImportJob(client, { id: "u1" }, job.id, { fingerprint: "stale" }),
    /vista previa cambió/
  );
});

test("patchImportPreview writes only import_jobs", async () => {
  const sql = [];
  const client = {
    async query(text, params) {
      sql.push(String(text));
      if (/FROM ops.import_jobs/.test(text) && !/UPDATE/.test(text)) {
        return {
          rows: [{
            id: "11111111-1111-4111-8111-111111111111",
            source_kind: "csv",
            status: "previewed",
            stats: {
              format: "csv",
              channelCode: "getyourguide",
              headers: ["Nombre", "Experiencia", "Fecha"],
              records: [["María López", "Tour a pie guiado — Barrio Histórico", "2026-12-20"]],
              mapping: { customerName: "Nombre", experience: "Experiencia", activityDate: "Fecha" }
            },
            created_at: new Date().toISOString()
          }]
        };
      }
      if (/FROM ops.channels/.test(text)) return { rows: [{ id: "c1", code: "getyourguide", name: "GetYourGuide" }] };
      if (/UPDATE ops.import_jobs/.test(text)) {
        return { rows: [{ id: params[0], source_kind: "csv", status: "previewed", stats: JSON.parse(params[1]), created_at: new Date().toISOString() }] };
      }
      if (/^\s*select\b/i.test(text)) return { rows: [] };
      throw new Error(`SQL inesperado: ${text}`);
    }
  };
  const job = await patchImportPreview(client, { id: "u1" }, "11111111-1111-4111-8111-111111111111", {
    overrides: { 2: { passengerCount: "3" } }
  });
  assert.equal(job.rows[0].record.passengerCount, 3);
  assert.ok(sql.every((q) => !/INSERT INTO ops\.(reservations|customers|departures)/i.test(q)));
});
