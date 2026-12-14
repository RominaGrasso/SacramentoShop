import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import express from "express";
import { useIsolatedOpsDatabase } from "./test-database.mjs";
import { applyOpsMigrations } from "./migrate.js";
import { getOpsPool } from "./db.js";
import { hashPassword } from "./passwords.js";
import { createOpsRouter } from "./router.js";
import { cookiesMiddleware } from "./parse-cookies.js";
import { CSRF_COOKIE } from "./cookie-config.js";
import { importGuidePolicy, importOpsStatus } from "./import-guide-policy.js";
import { buildCommitPlan, executeCommitPlan, mergeDecisions } from "./import-commit.js";
import {
  opsLocalParts,
  serializeUsualAvailability,
  validateUsualWeek
} from "./guide-availability.js";

const ORIGIN = "http://127.0.0.1:4173";
const hasDb = useIsolatedOpsDatabase();

function listen(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

function parseSetCookies(res) {
  const raw = res.headers.getSetCookie?.() || res.headers.get("set-cookie") || [];
  const list = Array.isArray(raw) ? raw : [raw];
  const map = {};
  for (const line of list.filter(Boolean)) {
    const [pair] = line.split(";");
    const idx = pair.indexOf("=");
    if (idx < 0) continue;
    map[pair.slice(0, idx).trim()] = decodeURIComponent(pair.slice(idx + 1).trim());
  }
  return map;
}

async function jsonFetch(url, { method = "GET", headers = {}, body, cookies } = {}) {
  const cookieHeader = cookies
    ? Object.entries(cookies).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("; ")
    : "";
  const res = await fetch(url, {
    method,
    headers: {
      Origin: ORIGIN,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...(cookies && cookies[CSRF_COOKIE] && !headers["X-CSRF-Token"]
        ? { "X-CSRF-Token": cookies[CSRF_COOKIE] }
        : {}),
      ...headers
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  const nextCookies = parseSetCookies(res);
  if (cookies) {
    for (const [key, value] of Object.entries(nextCookies)) {
      if (value) cookies[key] = value;
    }
  }
  return { status: res.status, data, cookies: cookies || nextCookies, headers: res.headers };
}

const csvHeader = "Nombre,Email,Experiencia,Fecha,Horario,Pasajeros,Referencia,Idioma,Estado operativo,Responsable,Canal,Notas,Importe";
const csv = (rows) => [csvHeader, ...rows].join("\n");

test("import guide policy matches public, operational and historical rules", () => {
  const now = Date.parse("2026-12-14T19:00:00.000Z");
  assert.equal(importGuidePolicy({ isPublicCatalog: true, language: "es", activityDate: "2026-12-20", activityTime: "11:00" }, now).requireCapability, true);
  assert.equal(importGuidePolicy({ pendingOperational: true, language: "es", activityDate: "2026-12-20", activityTime: "11:00" }, now).requireCapability, false);
  assert.equal(importGuidePolicy({ pendingOperational: true, language: "es", activityDate: "2026-12-20", activityTime: "11:00" }, now).requireLanguage, true);
  assert.equal(importGuidePolicy({ opsStatus: "completed", isPublicCatalog: true, language: "pt" }, now).skipCompatibility, true);
  assert.equal(importGuidePolicy({ bookingStatus: "cancelled" }, now).skipAssignment, true);
  const melanie = {
    activityDate: "2026-12-11",
    activityTime: "11:00",
    durationMinutes: 120,
    bookingStatus: "confirmed",
    opsStatus: "confirmed",
    isPublicCatalog: true,
    language: "es"
  };
  assert.equal(importGuidePolicy(melanie, now).skipCompatibility, true);
  assert.equal(importGuidePolicy(melanie, now).elapsed, true);
  assert.equal(importGuidePolicy(melanie, now).opsHistorical, false);
  assert.equal(importOpsStatus(melanie, importGuidePolicy(melanie, now)), "pending_review");
});

test("import flow (isolated postgres)", { skip: !hasDb }, async (t) => {
  await applyOpsMigrations();
  const pool = getOpsPool();
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "1mb" }));
  app.use(cookiesMiddleware);
  app.use("/api/ops", createOpsRouter());
  const { server, url } = await listen(app);
  t.after(() => server.close());

  const suffix = Date.now().toString(36);
  const password = "fake-password-12";
  const hash = await hashPassword(password);
  const adminEmail = `flow.admin.${suffix}@example.test`;
  const guideEmail = `flow.guide.${suffix}@example.test`;
  await pool.query(
    `INSERT INTO ops.users (email, password_hash, role, is_active, display_name, first_name, last_name)
     VALUES ($1,$3,'admin',true,'Flow Admin','Flow','Admin'),
            ($2,$3,'guide',true,'Ana Guía','Ana','Guía')`,
    [adminEmail, guideEmail, hash]
  );
  const walking = await pool.query(
    `INSERT INTO ops.activities (slug, name, operation_kind, default_capacity, default_duration_minutes, pricing_kind, is_public_catalog)
     VALUES ('walking-tour', 'Tour a pie guiado — Barrio Histórico', 'regular', 8, 120, 'per_person', true)
     RETURNING id`
  );
  const night = await pool.query(
    `INSERT INTO ops.activities (slug, name, operation_kind, default_capacity, default_duration_minutes, pricing_kind, is_public_catalog)
     VALUES ('night-walking-tour', 'Tour Nocturno: Historias, Secretos y Leyendas de Colonia', 'regular', 8, 90, 'per_person', true)
     RETURNING id`
  );
  const existingOps = await pool.query(
    `INSERT INTO ops.activities (slug, name, operation_kind, default_capacity, default_duration_minutes, pricing_kind, is_public_catalog)
     VALUES ('ops-cabalgata-existente', 'Cabalgata existente CSV', 'regular', 8, 90, 'per_person', false)
     RETURNING id`
  );
  const walkingId = walking.rows[0].id;
  const nightId = night.rows[0].id;
  const existingOpsId = existingOps.rows[0].id;
  const ana = await pool.query(
    `INSERT INTO ops.guides (display_name, languages, is_active, user_id)
     VALUES ('Ana Guía', ARRAY['es'], true, (SELECT id FROM ops.users WHERE email=$1))
     RETURNING id`,
    [guideEmail]
  );
  const anaId = ana.rows[0].id;
  const nelaUsual = serializeUsualAvailability(validateUsualWeek({
    week: {
      1: [{ start: "09:00", end: "18:00" }],
      2: [{ start: "09:00", end: "18:00" }],
      3: [{ start: "09:00", end: "18:00" }],
      4: [{ start: "09:00", end: "18:00" }],
      5: [{ start: "15:00", end: "18:00" }],
      6: [{ start: "09:00", end: "18:00" }],
      7: [{ start: "09:00", end: "18:00" }]
    }
  }));
  const nela = await pool.query(
    `INSERT INTO ops.guides (display_name, languages, is_active, usual_availability)
     VALUES ('Nela Carbajal', ARRAY['es'], true, $1)
     RETURNING id`,
    [nelaUsual]
  );
  const nelaId = nela.rows[0].id;
  await pool.query(`INSERT INTO ops.guide_activities (guide_id, activity_id) VALUES ($1,$2),($3,$2)`, [anaId, walkingId, nelaId]);
  await pool.query(
    `INSERT INTO ops.guide_availability (guide_id, kind, starts_at, ends_at)
     VALUES ($1, 'blocked', '2026-12-18T14:00:00-03:00', '2026-12-18T18:00:00-03:00')`,
    [anaId]
  );

  const login = await jsonFetch(`${url}/api/ops/auth/login`, { method: "POST", body: { email: adminEmail, password } });
  assert.equal(login.status, 200);
  const admin = login.cookies;
  const call = (path, method = "GET", body) => jsonFetch(`${url}/api/ops${path}`, { method, body, cookies: admin });

  async function previewText(csvText, channelCode = "getyourguide") {
    const created = await call("/imports", "POST", {
      sourceKind: "csv",
      channelCode,
      filename: "flow-fake.csv",
      csvText
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    return created.data.job;
  }

  async function preview(rows, channelCode = "getyourguide") {
    return previewText(csv(rows), channelCode);
  }

  async function includeAll(job) {
    const decisions = {};
    for (const row of job.rows) {
      decisions[row.line] = row.status === "invalid" || row.duplicate?.kind === "exact_duplicate"
        ? { action: "omit" }
        : { action: "include", approveSuggested: true };
    }
    const groups = {};
    for (const group of job.groups || []) {
      if (!group.blocked) groups[group.id] = "approve";
    }
    const patched = await call(`/imports/${job.id}`, "PATCH", { decisions, groupDecisions: groups });
    assert.equal(patched.status, 200, JSON.stringify(patched.data));
    return patched.data.job;
  }

  async function snapshot() {
    const { rows: [row] } = await pool.query(
      `SELECT
         (SELECT count(*)::int FROM ops.reservations) AS reservations,
         (SELECT count(*)::int FROM ops.customers) AS customers,
         (SELECT count(*)::int FROM ops.departures) AS departures,
         (SELECT count(*)::int FROM ops.notifications) AS notifications,
         (SELECT count(*)::int FROM ops.guide_activities) AS guide_activities`
    );
    return row;
  }

  await t.test("public catalog compatible guide commits", async () => {
    const ready = await includeAll(await preview([
      `Ana Ok,ana.ok.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,20/12/2026,11:00,2,FLOW-OK-1,es,confirmed,Ana Guía,GetYourGuide,,`
    ]));
    const committed = await call(`/imports/${ready.id}/commit`, "POST", { fingerprint: ready.fingerprint });
    assert.equal(committed.status, 200, JSON.stringify(committed.data));
    const saved = await pool.query(
      `SELECT r.booking_status, i.departure_id, da.guide_id
       FROM ops.reservations r
       JOIN ops.reservation_items i ON i.reservation_id = r.id
       LEFT JOIN ops.departure_assignments da ON da.departure_id = i.departure_id AND da.superseded_at IS NULL
       WHERE r.external_code='FLOW-OK-1'`
    );
    assert.equal(saved.rows[0].booking_status, "confirmed");
    assert.ok(saved.rows[0].departure_id);
    assert.equal(saved.rows[0].guide_id, anaId);
  });

  await t.test("public catalog incompatible guide is a named conflict in preview and commit", async () => {
    const before = await snapshot();
    const job = await preview([
      `Bruno Bad,bruno.bad.${suffix}@example.test,\"Tour Nocturno: Historias, Secretos y Leyendas de Colonia\",21/12/2026,20:00,2,FLOW-BAD-PUB,es,confirmed,Ana Guía,GetYourGuide,,`
    ]);
    assert.equal(job.rows[0].responsible.source, "conflict");
    const ready = await includeAll(job);
    const committed = await call(`/imports/${ready.id}/commit`, "POST", { fingerprint: ready.fingerprint });
    assert.equal(committed.status, 409, JSON.stringify(committed.data));
    assert.match(committed.data.error, /Fila /);
    assert.match(committed.data.error, /Bruno Bad/);
    assert.match(committed.data.error, /Ana Guía/);
    assert.equal(committed.data.line, job.rows[0].line);
    const after = await snapshot();
    assert.deepEqual(after, before);
    const still = await call(`/imports/${job.id}`);
    assert.equal(still.status, 200);
    assert.equal(still.data.job.committed, undefined);
    assert.equal(still.data.job.status, "previewed");
  });

  await t.test("new operational activity keeps an explicit guide without creating capabilities", async () => {
    const capsBefore = (await snapshot()).guide_activities;
    const ready = await includeAll(await preview([
      `Carla Ops,carla.ops.${suffix}@example.test,Cabalgata nueva CSV,22/12/2026,09:00,2,FLOW-OPS-NEW,es,confirmed,Ana Guía,GetYourGuide,,`
    ]));
    assert.equal(ready.rows[0].responsible.source, "explicit");
    const committed = await call(`/imports/${ready.id}/commit`, "POST", { fingerprint: ready.fingerprint });
    assert.equal(committed.status, 200, JSON.stringify(committed.data));
    const saved = await pool.query(
      `SELECT a.is_public_catalog, a.id, da.guide_id
       FROM ops.reservations r
       JOIN ops.reservation_items i ON i.reservation_id = r.id
       JOIN ops.activities a ON a.id = i.activity_id
       LEFT JOIN ops.departure_assignments da ON da.departure_id = i.departure_id AND da.superseded_at IS NULL
       WHERE r.external_code='FLOW-OPS-NEW'`
    );
    assert.equal(saved.rows[0].is_public_catalog, false);
    assert.notEqual(saved.rows[0].id, walkingId);
    assert.equal(saved.rows[0].guide_id, anaId);
    const cap = await pool.query(
      `SELECT count(*)::int AS n FROM ops.guide_activities WHERE guide_id=$1 AND activity_id=$2`,
      [anaId, saved.rows[0].id]
    );
    assert.equal(cap.rows[0].n, 0);
    assert.equal((await snapshot()).guide_activities, capsBefore);
  });

  await t.test("existing operational activity keeps an explicit guide", async () => {
    const ready = await includeAll(await preview([
      `Diego Ops,diego.ops.${suffix}@example.test,Cabalgata existente CSV,23/12/2026,09:00,2,FLOW-OPS-OLD,es,confirmed,Ana Guía,GetYourGuide,,`
    ]));
    const committed = await call(`/imports/${ready.id}/commit`, "POST", { fingerprint: ready.fingerprint });
    assert.equal(committed.status, 200, JSON.stringify(committed.data));
    const saved = await pool.query(
      `SELECT i.activity_id, da.guide_id
       FROM ops.reservations r
       JOIN ops.reservation_items i ON i.reservation_id = r.id
       LEFT JOIN ops.departure_assignments da ON da.departure_id = i.departure_id AND da.superseded_at IS NULL
       WHERE r.external_code='FLOW-OPS-OLD'`
    );
    assert.equal(saved.rows[0].activity_id, existingOpsId);
    assert.equal(saved.rows[0].guide_id, anaId);
  });

  await t.test("historical activity keeps a guide without current capability and does not notify", async () => {
    const notesBefore = (await snapshot()).notifications;
    const ready = await includeAll(await preview([
      `Elena Hist,elena.hist.${suffix}@example.test,\"Tour Nocturno: Historias, Secretos y Leyendas de Colonia\",10/01/2024,20:00,2,FLOW-HIST-1,es,completed,Ana Guía,GetYourGuide,,`
    ]));
    assert.equal(ready.rows[0].responsible.source, "explicit");
    const committed = await call(`/imports/${ready.id}/commit`, "POST", { fingerprint: ready.fingerprint });
    assert.equal(committed.status, 200, JSON.stringify(committed.data));
    const saved = await pool.query(
      `SELECT r.booking_status, da.guide_id, n.id AS note
       FROM ops.reservations r
       JOIN ops.reservation_items i ON i.reservation_id = r.id
       LEFT JOIN ops.departure_assignments da ON da.departure_id = i.departure_id AND da.superseded_at IS NULL
       LEFT JOIN ops.notifications n ON n.related_departure_id = i.departure_id
       WHERE r.external_code='FLOW-HIST-1'`
    );
    assert.equal(saved.rows[0].booking_status, "completed");
    assert.equal(saved.rows[0].guide_id, anaId);
    assert.equal(saved.rows[0].note, null);
    assert.equal((await snapshot()).notifications, notesBefore);
  });

  await t.test("future language mismatch is a named conflict", async () => {
    const before = await snapshot();
    const job = await preview([
      `Fiona Lang,fiona.lang.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,24/12/2026,11:00,2,FLOW-LANG,pt,confirmed,Ana Guía,GetYourGuide,,`
    ]);
    assert.equal(job.rows[0].responsible.source, "conflict");
    const ready = await includeAll(job);
    const committed = await call(`/imports/${ready.id}/commit`, "POST", { fingerprint: ready.fingerprint });
    assert.equal(committed.status, 409, JSON.stringify(committed.data));
    assert.match(committed.data.error, /idioma/i);
    assert.deepEqual(await snapshot(), before);
  });

  await t.test("blocked availability is a named conflict", async () => {
    const before = await snapshot();
    const job = await preview([
      `Gino Block,gino.block.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,18/12/2026,15:00,2,FLOW-AVAIL,es,confirmed,Ana Guía,GetYourGuide,,`
    ]);
    assert.equal(job.rows[0].responsible.source, "conflict");
    const ready = await includeAll(job);
    const committed = await call(`/imports/${ready.id}/commit`, "POST", { fingerprint: ready.fingerprint });
    assert.equal(committed.status, 409, JSON.stringify(committed.data));
    assert.match(committed.data.error, /Fila /);
    assert.deepEqual(await snapshot(), before);
  });

  await t.test("real overlap between two file rows is a conflict", async () => {
    const job = await preview([
      `Hugo Over,hugo.over.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,26/12/2026,11:00,2,FLOW-OV-1,es,confirmed,Ana Guía,GetYourGuide,,`,
      `Ines Over,ines.over.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,26/12/2026,12:00,2,FLOW-OV-2,es,confirmed,Ana Guía,GetYourGuide,,`
    ]);
    assert.equal(job.rows.filter((row) => row.responsible.source === "conflict").length, 2);
    const ready = await includeAll(job);
    assert.equal(ready.commit.canCommit, false);
    assert.equal(ready.commit.blockers.length, 2);
    const committed = await call(`/imports/${ready.id}/commit`, "POST", { fingerprint: ready.fingerprint });
    assert.equal(committed.status, 409, JSON.stringify(committed.data));
  });

  await t.test("shared departure joins two compatible walking reservations", async () => {
    const ready = await includeAll(await preview([
      `Julia Share,julia.share.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,27/12/2026,11:00,2,FLOW-SHARE-1,es,confirmed,Ana Guía,GetYourGuide,,`,
      `Hugo Share,hugo.share.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,27/12/2026,11:00,2,FLOW-SHARE-2,es,confirmed,Ana Guía,GetYourGuide,,`
    ]));
    const committed = await call(`/imports/${ready.id}/commit`, "POST", { fingerprint: ready.fingerprint });
    assert.equal(committed.status, 200, JSON.stringify(committed.data));
    const shared = await pool.query(
      `SELECT i.departure_id, count(*)::int AS n
       FROM ops.reservation_items i
       JOIN ops.reservations r ON r.id = i.reservation_id
       WHERE r.external_code IN ('FLOW-SHARE-1','FLOW-SHARE-2')
       GROUP BY i.departure_id`
    );
    assert.equal(shared.rows.length, 1);
    assert.equal(shared.rows[0].n, 2);
  });

  await t.test("commit revalidates public capability inside the transaction", async () => {
    const actor = { id: (await pool.query(`SELECT id FROM ops.users WHERE email=$1`, [adminEmail])).rows[0].id };
    const before = await snapshot();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const rows = mergeDecisions([{
        line: 9,
        status: "valid",
        record: {
          customerName: "Zeta Reval",
          activityId: nightId,
          activityName: "Tour Nocturno",
          isPublicCatalog: true,
          language: "es",
          activityDate: "2026-12-29",
          activityTime: "20:00",
          passengerCount: 1,
          channelCode: "getyourguide",
          externalRef: "FLOW-REVAL",
          bookingStatus: "confirmed",
          opsStatus: "confirmed"
        },
        duplicate: { kind: "new" },
        decision: { action: "include" },
        responsible: { source: "explicit", explicit: { id: anaId, name: "Ana Guía", kind: "guide" } }
      }]);
      await assert.rejects(
        () => executeCommitPlan(client, actor, buildCommitPlan(rows, []), []),
        /Fila 9: Zeta Reval.*capacidades del guía/
      );
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
    assert.deepEqual(await snapshot(), before);
  });

  await t.test("failed commit keeps the job and retries after omitting the conflict", async () => {
    const job = await preview([
      `Iris Retry,iris.retry.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,28/12/2026,11:00,2,FLOW-RETRY-OK,es,confirmed,Ana Guía,GetYourGuide,,`,
      `Juan Retry,juan.retry.${suffix}@example.test,\"Tour Nocturno: Historias, Secretos y Leyendas de Colonia\",28/12/2026,20:00,2,FLOW-RETRY-BAD,es,confirmed,Ana Guía,GetYourGuide,,`
    ]);
    const okLine = job.rows.find((row) => row.record.externalRef === "FLOW-RETRY-OK").line;
    const withOverride = await call(`/imports/${job.id}`, "PATCH", {
      overrides: { [okLine]: { passengerCount: "5" } }
    });
    assert.equal(withOverride.status, 200);
    const ready = await includeAll(withOverride.data.job);
    const failed = await call(`/imports/${ready.id}/commit`, "POST", { fingerprint: ready.fingerprint });
    assert.equal(failed.status, 409, JSON.stringify(failed.data));
    const reloaded = await call(`/imports/${job.id}`);
    assert.equal(reloaded.data.job.status, "previewed");
    assert.equal(reloaded.data.job.rows.find((row) => row.record.externalRef === "FLOW-RETRY-OK").record.passengerCount, 5);
    assert.equal(reloaded.data.job.rows.find((row) => row.record.externalRef === "FLOW-RETRY-OK").decision.action, "include");
    const badLine = reloaded.data.job.rows.find((row) => row.record.externalRef === "FLOW-RETRY-BAD").line;
    const patched = await call(`/imports/${job.id}`, "PATCH", {
      decisions: { [badLine]: { action: "omit" } }
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.data.job.rows.find((row) => row.record.externalRef === "FLOW-RETRY-OK").record.passengerCount, 5);
    const committed = await call(`/imports/${job.id}/commit`, "POST", { fingerprint: patched.data.job.fingerprint });
    assert.equal(committed.status, 200, JSON.stringify(committed.data));
    const saved = await pool.query(
      `SELECT r.external_code, i.passenger_count
       FROM ops.reservations r
       JOIN ops.reservation_items i ON i.reservation_id = r.id
       WHERE r.external_code LIKE 'FLOW-RETRY-%'`
    );
    assert.equal(saved.rows.length, 1);
    assert.equal(saved.rows[0].external_code, "FLOW-RETRY-OK");
    assert.equal(Number(saved.rows[0].passenger_count), 5);
  });

  function dmy(ymd) {
    const [year, month, day] = ymd.split("-");
    return `${day}/${month}/${year}`;
  }

  await t.test("past confirmed with currently unavailable guide keeps assignment", async () => {
    const notesBefore = (await snapshot()).notifications;
    const job = await preview([
      `Melanie Fischer,melanie.past.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,09/12/2026,11:00,2,FLOW-PAST-CONF,es,confirmed,Nela Carbajal,GetYourGuide,,`
    ]);
    assert.equal(job.rows[0].responsible.source, "explicit");
    assert.equal(job.counts.conflicts, 0);
    const ready = await includeAll(job);
    const committed = await call(`/imports/${ready.id}/commit`, "POST", { fingerprint: ready.fingerprint });
    assert.equal(committed.status, 200, JSON.stringify(committed.data));
    const saved = await pool.query(
      `SELECT r.booking_status, i.ops_status, i.requested_start, i.duration_minutes, da.guide_id, n.id AS note,
              (i.requested_start AT TIME ZONE 'America/Montevideo')::text AS local_start
       FROM ops.reservations r
       JOIN ops.reservation_items i ON i.reservation_id = r.id
       LEFT JOIN ops.departure_assignments da ON da.departure_id = i.departure_id AND da.superseded_at IS NULL
       LEFT JOIN ops.notifications n ON n.related_departure_id = i.departure_id
       WHERE r.external_code='FLOW-PAST-CONF'`
    );
    assert.equal(saved.rows[0].booking_status, "confirmed");
    assert.equal(saved.rows[0].ops_status, "pending_review");
    assert.equal(new Date(saved.rows[0].requested_start).toISOString(), "2026-12-09T14:00:00.000Z");
    assert.match(String(saved.rows[0].local_start), /^2026-12-09 11:00/);
    assert.equal(Number(saved.rows[0].duration_minutes), 120);
    assert.equal(saved.rows[0].guide_id, nelaId);
    assert.equal(saved.rows[0].note, null);
    assert.equal((await snapshot()).notifications, notesBefore);
  });

  await t.test("past completed keeps informed result and the explicit guide", async () => {
    const ready = await includeAll(await preview([
      `Melanie Done,melanie.done.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,09/12/2026,16:00,2,FLOW-PAST-DONE,es,completed,Nela Carbajal,GetYourGuide,,`
    ]));
    const committed = await call(`/imports/${ready.id}/commit`, "POST", { fingerprint: ready.fingerprint });
    assert.equal(committed.status, 200, JSON.stringify(committed.data));
    const saved = await pool.query(
      `SELECT r.booking_status, i.ops_status, da.guide_id FROM ops.reservations r
       JOIN ops.reservation_items i ON i.reservation_id = r.id
       LEFT JOIN ops.departure_assignments da ON da.departure_id = i.departure_id AND da.superseded_at IS NULL
       WHERE r.external_code='FLOW-PAST-DONE'`
    );
    assert.equal(saved.rows[0].booking_status, "completed");
    assert.equal(saved.rows[0].ops_status, "completed");
    assert.equal(saved.rows[0].guide_id, nelaId);
  });

  await t.test("past pending review and unspecified ops keep pending review", async () => {
    const ready = await includeAll(await preview([
      `Melanie Rev,melanie.rev.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,08/12/2026,16:00,2,FLOW-PAST-REV,es,review,Nela Carbajal,GetYourGuide,,`,
      `Melanie Blank,melanie.blank.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,08/12/2026,11:00,2,FLOW-PAST-BLANK,es,,Nela Carbajal,GetYourGuide,,`
    ]));
    const committed = await call(`/imports/${ready.id}/commit`, "POST", { fingerprint: ready.fingerprint });
    assert.equal(committed.status, 200, JSON.stringify(committed.data));
    const saved = await pool.query(
      `SELECT r.external_code, r.booking_status, i.ops_status FROM ops.reservations r
       JOIN ops.reservation_items i ON i.reservation_id = r.id
       WHERE r.external_code IN ('FLOW-PAST-REV','FLOW-PAST-BLANK')`
    );
    const map = Object.fromEntries(saved.rows.map((row) => [row.external_code, row]));
    assert.equal(map["FLOW-PAST-REV"].ops_status, "pending_review");
    assert.equal(map["FLOW-PAST-BLANK"].ops_status, "pending_review");
    assert.equal(map["FLOW-PAST-BLANK"].booking_status, "draft");
  });

  await t.test("in-progress activity keeps the explicit guide", async () => {
    const start = new Date(Date.now() - 20 * 60000);
    const parts = opsLocalParts(start);
    const ready = await includeAll(await preview([
      `Live Now,live.now.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,${dmy(parts.date)},${parts.time},2,FLOW-LIVE,es,confirmed,Nela Carbajal,GetYourGuide,,`
    ]));
    const committed = await call(`/imports/${ready.id}/commit`, "POST", { fingerprint: ready.fingerprint });
    assert.equal(committed.status, 200, JSON.stringify(committed.data));
    const saved = await pool.query(
      `SELECT i.ops_status, da.guide_id FROM ops.reservations r
       JOIN ops.reservation_items i ON i.reservation_id = r.id
       LEFT JOIN ops.departure_assignments da ON da.departure_id = i.departure_id AND da.superseded_at IS NULL
       WHERE r.external_code='FLOW-LIVE'`
    );
    assert.equal(saved.rows[0].guide_id, nelaId);
    assert.notEqual(saved.rows[0].ops_status, "completed");
  });

  await t.test("future availability with Nela still validates", async () => {
    const ok = await includeAll(await preview([
      `Nela Ok,nela.ok.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,19/12/2026,11:00,2,FLOW-NELA-OK,es,confirmed,Nela Carbajal,GetYourGuide,,`
    ]));
    const committed = await call(`/imports/${ok.id}/commit`, "POST", { fingerprint: ok.fingerprint });
    assert.equal(committed.status, 200, JSON.stringify(committed.data));
    const saved = await pool.query(
      `SELECT i.requested_start, (i.requested_start AT TIME ZONE 'America/Montevideo')::text AS local_start
       FROM ops.reservations r JOIN ops.reservation_items i ON i.reservation_id = r.id
       WHERE r.external_code='FLOW-NELA-OK'`
    );
    assert.equal(new Date(saved.rows[0].requested_start).toISOString(), "2026-12-19T14:00:00.000Z");
    assert.match(String(saved.rows[0].local_start), /^2026-12-19 11:00/);

    const before = await snapshot();
    const bad = await preview([
      `Nela Bad,nela.bad.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,18/12/2026,11:00,2,FLOW-NELA-BAD,es,confirmed,Nela Carbajal,GetYourGuide,,`
    ]);
    assert.equal(bad.rows[0].responsible.source, "conflict");
    const readyBad = await includeAll(bad);
    const failed = await call(`/imports/${readyBad.id}/commit`, "POST", { fingerprint: readyBad.fingerprint });
    assert.equal(failed.status, 409, JSON.stringify(failed.data));
    assert.match(failed.data.error, /disponible/i);
    assert.deepEqual(await snapshot(), before);
  });

  await t.test("midnight Uruguay grouping persists the UTC date change", async () => {
    const ready = await includeAll(await preview([
      `Midnight A,mid.a.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,20/12/2026,23:30,2,FLOW-MID-A,es,confirmed,Ana Guía,GetYourGuide,,`,
      `Midnight B,mid.b.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,20/12/2026,23:30,2,FLOW-MID-B,es,confirmed,Ana Guía,GetYourGuide,,`
    ]));
    const committed = await call(`/imports/${ready.id}/commit`, "POST", { fingerprint: ready.fingerprint });
    assert.equal(committed.status, 200, JSON.stringify(committed.data));
    const saved = await pool.query(
      `SELECT r.external_code, i.requested_start, i.departure_id, d.starts_at,
              (i.requested_start AT TIME ZONE 'America/Montevideo')::text AS local_start
       FROM ops.reservations r
       JOIN ops.reservation_items i ON i.reservation_id = r.id
       JOIN ops.departures d ON d.id = i.departure_id
       WHERE r.external_code IN ('FLOW-MID-A','FLOW-MID-B')`
    );
    assert.equal(saved.rows.length, 2);
    assert.equal(new Set(saved.rows.map((row) => row.departure_id)).size, 1);
    for (const row of saved.rows) {
      assert.equal(new Date(row.requested_start).toISOString(), "2026-12-21T02:30:00.000Z");
      assert.equal(new Date(row.starts_at).toISOString(), "2026-12-21T02:30:00.000Z");
      assert.match(String(row.local_start), /^2026-12-20 23:30/);
    }
  });

  await t.test("reopening a previewed job keeps overrides without a new upload", async () => {
    const created = await preview([
      `Keep Job,keep.job.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,21/12/2026,11:00,2,FLOW-KEEP,es,confirmed,Ana Guía,GetYourGuide,,`
    ]);
    const line = created.rows[0].line;
    const patched = await call(`/imports/${created.id}`, "PATCH", {
      overrides: { [line]: { passengerCount: "7" } }
    });
    assert.equal(patched.status, 200);
    const again = await call(`/imports/${created.id}`);
    assert.equal(again.status, 200);
    assert.equal(again.data.job.rows[0].record.passengerCount, 7);
    assert.equal(again.data.job.status, "previewed");
  });

  await t.test("explicit end time on an operational bike tour does not block a later walking tour", async () => {
    const csvText = [
      "Nombre,Email,Experiencia,Fecha,Horario,hora_fin,Pasajeros,Referencia,Idioma,Estado operativo,Responsable,Canal,Notas,Importe",
      `Sharon Maulany,sharon.${suffix}@example.test,Bike Tour,19/12/2026,10:00,13:30,4,FLOW-BIKE,es,confirmed,Ana Guía,GetYourGuide,,`,
      `Jennifer,jennifer.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,19/12/2026,14:00,,2,FLOW-WALK,es,confirmed,Ana Guía,GetYourGuide,,`
    ].join("\n");
    const job = await previewText(csvText);
    const sharon = job.rows.find((row) => row.record.externalRef === "FLOW-BIKE");
    const jennifer = job.rows.find((row) => row.record.externalRef === "FLOW-WALK");
    assert.equal(sharon.record.activityEndTime, "13:30");
    assert.equal(sharon.record.durationMinutes, 210);
    assert.equal(jennifer.record.durationMinutes, 120);
    assert.equal(sharon.responsible.source, "explicit");
    assert.equal(jennifer.responsible.source, "explicit");
    assert.equal(job.counts.conflicts, 0);
    const ready = await includeAll(job);
    const committed = await call(`/imports/${ready.id}/commit`, "POST", { fingerprint: ready.fingerprint });
    assert.equal(committed.status, 200, JSON.stringify(committed.data));
    const saved = await pool.query(
      `SELECT r.external_code, i.duration_minutes, i.requested_start, da.guide_id
       FROM ops.reservations r
       JOIN ops.reservation_items i ON i.reservation_id = r.id
       LEFT JOIN ops.departure_assignments da ON da.departure_id = i.departure_id AND da.superseded_at IS NULL
       WHERE r.external_code IN ('FLOW-BIKE','FLOW-WALK')`
    );
    const map = Object.fromEntries(saved.rows.map((row) => [row.external_code, row]));
    assert.equal(Number(map["FLOW-BIKE"].duration_minutes), 210);
    assert.equal(Number(map["FLOW-WALK"].duration_minutes), 120);
    assert.equal(map["FLOW-BIKE"].guide_id, anaId);
    assert.equal(map["FLOW-WALK"].guide_id, anaId);
    assert.equal(new Date(map["FLOW-BIKE"].requested_start).toISOString(), "2026-12-19T13:00:00.000Z");
    assert.equal(new Date(map["FLOW-WALK"].requested_start).toISOString(), "2026-12-19T17:00:00.000Z");
  });

  await t.test("unknown bike duration is a preview conflict on both same-day rows", async () => {
    const csvText = [
      "Nombre,Email,Experiencia,Fecha,Horario,hora_fin,Pasajeros,Referencia,Idioma,Estado operativo,Responsable,Canal,Notas,Importe",
      `Sharon Maulany,sharon.nodur.${suffix}@example.test,Bike Tour,24/12/2026,10:00,,4,FLOW-BIKE-NODUR,es,confirmed,Ana Guía,GetYourGuide,,`,
      `Jennifer,jennifer.nodur.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,24/12/2026,14:00,,2,FLOW-WALK-NODUR,es,confirmed,Ana Guía,GetYourGuide,,`
    ].join("\n");
    const job = await previewText(csvText);
    const sharon = job.rows.find((row) => row.record.externalRef === "FLOW-BIKE-NODUR");
    const jennifer = job.rows.find((row) => row.record.externalRef === "FLOW-WALK-NODUR");
    assert.equal(sharon.responsible.source, "conflict");
    assert.equal(jennifer.responsible.source, "conflict");
    assert.match(sharon.responsible.issues.join(" "), /no tiene duración definida/);
    assert.match(jennifer.responsible.issues.join(" "), /no tiene duración definida/);
    assert.equal(job.counts.conflicts, 2);
    const ready = await includeAll(job);
    assert.equal(ready.commit.canCommit, false);
    assert.equal(ready.commit.blockers.length, 2);
    const reopened = await call(`/imports/${ready.id}`);
    assert.equal(reopened.status, 200);
    assert.equal(reopened.data.job.commit.blockers.length, 2);
  });

  await t.test("synthetic 57-row operational CSV commits mixed statuses and keeps overrides", async () => {
    const rows = [
      `Melanie Fischer,melanie.fischer.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,11/12/2026,11:00,2,FLOW-57-MEL,es,confirmed,Nela Carbajal,GetYourGuide,,`,
      `Mix Conf,mix.conf.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,30/12/2026,11:00,2,FLOW-57-CONF,es,confirmed,Ana Guía,GetYourGuide,,`,
      `Mix Can,mix.can.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,30/12/2026,16:00,2,FLOW-57-CAN,es,cancelled,Ana Guía,GetYourGuide,,`,
      `Mix Ten,mix.ten.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,31/12/2026,,2,FLOW-57-TEN,es,pendiente,,GetYourGuide,,`,
      `Mix Hist,mix.hist.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,11/01/2024,11:00,2,FLOW-57-HIST,es,completed,Ana Guía,GetYourGuide,,`,
      `Mix Ops,mix.ops.${suffix}@example.test,Paseo en kayak CSV,02/01/2027,10:00,2,FLOW-57-OPS,es,confirmed,Ana Guía,GetYourGuide,,`,
      `Mix Share A,mix.sa.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,03/01/2027,11:00,2,FLOW-57-SA,es,confirmed,Ana Guía,GetYourGuide,,`,
      `Mix Share B,mix.sb.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,03/01/2027,11:00,2,FLOW-57-SB,es,confirmed,Ana Guía,GetYourGuide,,`,
      `Mix Mid A,mix.mid.a.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,25/12/2026,23:30,2,FLOW-57-MID-A,es,confirmed,Ana Guía,GetYourGuide,,`,
      `Mix Mid B,mix.mid.b.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,25/12/2026,23:30,2,FLOW-57-MID-B,es,confirmed,Ana Guía,GetYourGuide,,`
    ];
    while (rows.length < 57) {
      const i = rows.length + 1;
      const date = new Date(Date.UTC(2027, 0, 5 + i));
      const dd = String(date.getUTCDate()).padStart(2, "0");
      const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
      rows.push(
        `Mix Fill ${i},mix.fill${i}.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,${dd}/${mm}/2027,09:00,2,FLOW-57-F${i},es,confirmed,,GetYourGuide,,`
      );
    }
    const job = await preview(rows);
    assert.equal(job.rows.length, 57);
    const fillLine = job.rows.find((row) => row.record.externalRef === "FLOW-57-F20")?.line;
    const patched = await call(`/imports/${job.id}`, "PATCH", {
      overrides: { [fillLine]: { passengerCount: "4" } }
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.data));
    const ready = await includeAll(patched.data.job);
    const committed = await call(`/imports/${job.id}/commit`, "POST", { fingerprint: ready.fingerprint });
    assert.equal(committed.status, 200, JSON.stringify(committed.data));
    const byCode = await pool.query(
      `SELECT r.external_code, r.booking_status, r.cancelled_at, i.ops_status, i.cancelled_at AS item_cancelled,
              i.departure_id, i.requested_start, i.requested_start_is_tentative, i.passenger_count, i.duration_minutes,
              a.is_public_catalog, g.display_name AS guide_name,
              (i.requested_start AT TIME ZONE 'America/Montevideo')::text AS local_start
       FROM ops.reservations r
       JOIN ops.reservation_items i ON i.reservation_id = r.id
       JOIN ops.activities a ON a.id = i.activity_id
       LEFT JOIN ops.departure_assignments da ON da.departure_id = i.departure_id AND da.superseded_at IS NULL
       LEFT JOIN ops.guides g ON g.id = da.guide_id
       WHERE r.external_code LIKE 'FLOW-57-%'`
    );
    const map = Object.fromEntries(byCode.rows.map((row) => [row.external_code, row]));
    assert.equal(map["FLOW-57-MEL"].booking_status, "confirmed");
    assert.equal(map["FLOW-57-MEL"].ops_status, "pending_review");
    assert.equal(map["FLOW-57-MEL"].guide_name, "Nela Carbajal");
    assert.equal(new Date(map["FLOW-57-MEL"].requested_start).toISOString(), "2026-12-11T14:00:00.000Z");
    assert.match(String(map["FLOW-57-MEL"].local_start), /^2026-12-11 11:00/);
    assert.equal(Number(map["FLOW-57-MEL"].duration_minutes), 120);
    assert.equal(map["FLOW-57-CONF"].booking_status, "confirmed");
    assert.equal(map["FLOW-57-CAN"].booking_status, "cancelled");
    assert.ok(map["FLOW-57-CAN"].cancelled_at);
    assert.equal(map["FLOW-57-CAN"].departure_id, null);
    assert.equal(map["FLOW-57-TEN"].requested_start_is_tentative, true);
    assert.equal(map["FLOW-57-HIST"].booking_status, "completed");
    assert.equal(map["FLOW-57-OPS"].is_public_catalog, false);
    assert.equal(Number(map["FLOW-57-F20"].passenger_count), 4);
    const shared = byCode.rows.filter((row) => ["FLOW-57-SA", "FLOW-57-SB"].includes(row.external_code));
    assert.equal(new Set(shared.map((row) => row.departure_id)).size, 1);
    const midnight = byCode.rows.filter((row) => ["FLOW-57-MID-A", "FLOW-57-MID-B"].includes(row.external_code));
    assert.equal(new Set(midnight.map((row) => row.departure_id)).size, 1);
    assert.equal(new Date(midnight[0].requested_start).toISOString(), "2026-12-26T02:30:00.000Z");
    assert.equal(committed.data.job.counts.reservations, 57);
    void nightId;
  });
});
