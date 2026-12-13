import assert from "node:assert/strict";
import test from "node:test";
import {
  diffOperationalSnapshots,
  insertNotification,
  listNotifications,
  markNotificationsRead,
  notifySnapshotDiff,
  redactGuideNotification,
  sanitizeNotificationPayload
} from "./notification-service.js";

const guideA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const guideB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const admin = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const departure = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function snap(overrides = {}) {
  return {
    departureId: departure,
    activityName: "Walking Tour",
    startsAt: "2026-12-14T13:00:00.000Z",
    language: "en",
    passengerCount: 2,
    location: "meeting",
    collection: "guide:1",
    notice: "",
    cancelled: false,
    guideUserId: guideA,
    ...overrides
  };
}

test("new assignment, reassignment, passengers, schedule, collection, cancel and no-op diffs", () => {
  const created = diffOperationalSnapshots({}, { [departure]: snap() });
  assert.equal(created[0].kind, "assignment_proposed");
  assert.equal(created[0].userId, guideA);

  const moved = diffOperationalSnapshots({ [departure]: snap() }, { [departure]: snap({ guideUserId: guideB }) });
  assert.equal(moved[0].kind, "assignment_removed");
  assert.equal(moved[0].userId, guideA);
  assert.equal(moved[0].payload.canOpen, false);
  assert.equal(moved[1].kind, "assignment_proposed");
  assert.equal(moved[1].userId, guideB);

  const passengers = diffOperationalSnapshots(
    { [departure]: snap() },
    { [departure]: snap({ passengerCount: 5 }) }
  );
  assert.equal(passengers[0].kind, "assignment_updated");
  assert.deepEqual(passengers[0].payload.changes, ["pasajeros"]);

  const schedule = diffOperationalSnapshots(
    { [departure]: snap() },
    { [departure]: snap({ startsAt: "2026-12-14T16:00:00.000Z", language: "es", location: "pickup", collection: "guide:0" }) }
  );
  assert.deepEqual(schedule[0].payload.changes.sort(), ["horario", "idioma", "instrucciones de cobro", "lugar de inicio"].sort());

  const cancelled = diffOperationalSnapshots(
    { [departure]: snap() },
    { [departure]: snap({ cancelled: true }) }
  );
  assert.equal(cancelled[0].kind, "departure_cancelled");

  assert.deepEqual(diffOperationalSnapshots({ [departure]: snap() }, { [departure]: snap() }), []);
});

test("notification payloads never carry contact, channel or finance fields", () => {
  const payload = sanitizeNotificationPayload({
    activityName: "Walking Tour",
    startsAt: "2026-12-14T13:00:00.000Z",
    canOpen: true,
    email: "hidden@example.com",
    phone: "099",
    saleAmount: 80
  });
  assert.equal(payload.activityName, "Walking Tour");
  assert.equal(payload.email, undefined);
  assert.equal(payload.phone, undefined);
  assert.equal(payload.saleAmount, undefined);
});

test("grouping collapses unread events with the same key and failed ops skip inserts", async () => {
  const rows = [];
  const client = {
    async query(sql, params) {
      if (sql.includes("SELECT id FROM ops.notifications")) {
        return { rows: rows.filter((row) => row.event_key === params[1] && !row.read_at).slice(0, 1) };
      }
      if (sql.includes("UPDATE ops.notifications") && sql.includes("title = $2")) {
        Object.assign(rows[0], { title: params[1], body: params[2] });
        return { rows: [] };
      }
      if (sql.includes("INSERT INTO ops.notifications")) {
        rows.push({
          id: `n-${rows.length + 1}`,
          user_id: params[0],
          kind: params[1],
          title: params[2],
          body: params[3],
          event_key: params[4],
          read_at: null
        });
        return { rows: [{ id: rows.at(-1).id }] };
      }
      throw new Error(sql);
    }
  };
  await insertNotification(client, {
    userId: guideA,
    kind: "assignment_updated",
    title: "Se actualizó una actividad asignada",
    body: "Walking Tour: pasajeros.",
    eventKey: `assignment_updated:${guideA}:${departure}`,
    departureId: departure,
    payload: { changes: ["pasajeros"] }
  });
  await insertNotification(client, {
    userId: guideA,
    kind: "assignment_updated",
    title: "Se actualizó una actividad asignada",
    body: "Walking Tour: pasajeros, horario.",
    eventKey: `assignment_updated:${guideA}:${departure}`,
    departureId: departure,
    payload: { changes: ["pasajeros", "horario"] }
  });
  assert.equal(rows.length, 1);
  assert.match(rows[0].body, /horario/);
});

test("reading a notification only updates read_at for the session user", async () => {
  const sqls = [];
  const client = {
    async query(sql, params) {
      sqls.push({ sql, params });
      if (sql.includes("UPDATE ops.notifications SET read_at")) {
        assert.equal(params[0], guideA);
        return { rows: [] };
      }
      if (sql.includes("FROM ops.notifications WHERE user_id")) {
        return { rows: [{ id: "n1", kind: "assignment_proposed", title: "Nueva", body: "Nueva", read_at: new Date(), created_at: new Date(), related_departure_id: departure, payload: { canOpen: true } }] };
      }
      if (sql.includes("FROM ops.departure_assignments")) {
        return { rows: [{ departure_id: departure }] };
      }
      if (sql.includes("COUNT(*)")) {
        return { rows: [{ unread: 0 }] };
      }
      throw new Error(sql);
    }
  };
  const listed = await markNotificationsRead(client, { id: guideA, role: "guide", guideId: "g1" }, ["n1"]);
  assert.equal(listed.items[0].relatedDepartureId, departure);
  assert.ok(sqls[0].sql.includes("user_id = $1"));
});

test("historical notifications lose activity details after unassignment, not only the open link", () => {
  const redacted = redactGuideNotification({
    kind: "assignment_proposed",
    title: "Nueva actividad asignada",
    body: "Walking Tour quedó en tu agenda.",
    related_departure_id: departure,
    payload: { activityName: "Walking Tour", startsAt: "2026-12-14T13:00:00.000Z", canOpen: true }
  }, { assigned: false });
  assert.equal(redacted.relatedDepartureId, null);
  assert.equal(redacted.payload.activityName, undefined);
  assert.equal(redacted.payload.startsAt, undefined);
  assert.doesNotMatch(redacted.title, /Walking Tour/);
  assert.doesNotMatch(redacted.body, /Walking Tour|pasajero|cobrar/i);
  const live = redactGuideNotification({
    kind: "assignment_updated",
    title: "Se actualizó una actividad asignada",
    body: "Walking Tour: horario.",
    related_departure_id: departure,
    payload: { activityName: "Walking Tour", changes: ["horario"] }
  }, { assigned: true });
  assert.equal(live.relatedDepartureId, departure);
  assert.equal(live.payload.activityName, "Walking Tour");
});

test("guides lose open access after unassignment and never see another user's rows", async () => {
  const other = [];
  await notifySnapshotDiff(
    {
      async query(sql, params) {
        if (sql.includes("UPDATE ops.notifications") && sql.includes("title = $3")) {
          other.push({ type: "revoke", params });
          return { rows: [] };
        }
        if (sql.includes("SELECT id FROM ops.notifications")) return { rows: [] };
        if (sql.includes("INSERT INTO ops.notifications")) {
          other.push({ type: "insert", params });
          return { rows: [{ id: "n-new" }] };
        }
        throw new Error(sql);
      }
    },
    { id: admin, role: "admin" },
    { [departure]: snap() },
    { [departure]: snap({ guideUserId: guideB }) }
  );
  assert.equal(other[0].type, "revoke");
  assert.equal(other[0].params[0], guideA);
  assert.equal(other.filter((row) => row.type === "insert").length, 2);

  const listed = await listNotifications(
    {
      async query(sql, params) {
        if (sql.includes("FROM ops.notifications")) assert.equal(params[0], guideA);
        if (sql.includes("COUNT(*)")) return { rows: [{ unread: 0 }] };
        if (sql.includes("FROM ops.departure_assignments")) {
          assert.equal(params[0], "g1");
          return { rows: [] };
        }
        return {
          rows: [{
            id: "hist",
            kind: "assignment_proposed",
            title: "Nueva actividad asignada",
            body: "Walking Tour quedó en tu agenda.",
            read_at: null,
            created_at: new Date(),
            related_departure_id: departure,
            payload: { canOpen: true, activityName: "Walking Tour", startsAt: "2026-12-14T13:00:00.000Z" }
          }]
        };
      }
    },
    { id: guideA, role: "guide", guideId: "g1" }
  );
  assert.equal(listed.items[0].relatedDepartureId, null);
  assert.equal(listed.items[0].payload.canOpen, false);
  assert.equal(listed.items[0].payload.startsAt, undefined);
  assert.equal(listed.items[0].payload.activityName, undefined);
  assert.doesNotMatch(listed.items[0].title, /Walking Tour/);
  assert.doesNotMatch(listed.items[0].body, /Walking Tour/);
});
