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
import { importGuidePolicy } from "./import-guide-policy.js";
import { buildCommitPlan, executeCommitPlan, mergeDecisions } from "./import-commit.js";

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
  assert.equal(importGuidePolicy({ isPublicCatalog: true, language: "es", activityDate: "2026-12-20", activityTime: "11:00" }).requireCapability, true);
  assert.equal(importGuidePolicy({ pendingOperational: true, language: "es", activityDate: "2026-12-20", activityTime: "11:00" }).requireCapability, false);
  assert.equal(importGuidePolicy({ pendingOperational: true, language: "es", activityDate: "2026-12-20", activityTime: "11:00" }).requireLanguage, true);
  assert.equal(importGuidePolicy({ opsStatus: "completed", isPublicCatalog: true, language: "pt" }).skipCompatibility, true);
  assert.equal(importGuidePolicy({ bookingStatus: "cancelled" }).skipAssignment, true);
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
  await pool.query(`INSERT INTO ops.guide_activities (guide_id, activity_id) VALUES ($1,$2)`, [anaId, walkingId]);
  await pool.query(
    `INSERT INTO ops.guide_availability (guide_id, kind, starts_at, ends_at)
     VALUES ($1, 'blocked', '2026-12-18T14:00:00-03:00', '2026-12-18T18:00:00-03:00')`,
    [anaId]
  );

  const login = await jsonFetch(`${url}/api/ops/auth/login`, { method: "POST", body: { email: adminEmail, password } });
  assert.equal(login.status, 200);
  const admin = login.cookies;
  const call = (path, method = "GET", body) => jsonFetch(`${url}/api/ops${path}`, { method, body, cookies: admin });

  async function preview(rows, channelCode = "getyourguide") {
    const created = await call("/imports", "POST", {
      sourceKind: "csv",
      channelCode,
      filename: "flow-fake.csv",
      csvText: csv(rows)
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    return created.data.job;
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
    assert.ok(job.rows.some((row) => row.responsible.source === "conflict"));
    const ready = await includeAll(job);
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

  await t.test("synthetic 57-row operational CSV commits mixed statuses and keeps overrides", async () => {
    const rows = [
      `Mix Conf,mix.conf.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,30/12/2026,11:00,2,FLOW-57-CONF,es,confirmed,Ana Guía,GetYourGuide,,`,
      `Mix Can,mix.can.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,30/12/2026,16:00,2,FLOW-57-CAN,es,cancelled,Ana Guía,GetYourGuide,,`,
      `Mix Ten,mix.ten.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,31/12/2026,,2,FLOW-57-TEN,es,pendiente,,GetYourGuide,,`,
      `Mix Hist,mix.hist.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,11/01/2024,11:00,2,FLOW-57-HIST,es,completed,Ana Guía,GetYourGuide,,`,
      `Mix Ops,mix.ops.${suffix}@example.test,Paseo en kayak CSV,02/01/2027,10:00,2,FLOW-57-OPS,es,confirmed,Ana Guía,GetYourGuide,,`,
      `Mix Share A,mix.sa.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,03/01/2027,11:00,2,FLOW-57-SA,es,confirmed,Ana Guía,GetYourGuide,,`,
      `Mix Share B,mix.sb.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,03/01/2027,11:00,2,FLOW-57-SB,es,confirmed,Ana Guía,GetYourGuide,,`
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
    const fillLine = job.rows.find((row) => row.record.externalRef === "FLOW-57-F8")?.line;
    const patched = await call(`/imports/${job.id}`, "PATCH", {
      overrides: { [fillLine]: { passengerCount: "4" } }
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.data));
    const ready = await includeAll(patched.data.job);
    const committed = await call(`/imports/${job.id}/commit`, "POST", { fingerprint: ready.fingerprint });
    assert.equal(committed.status, 200, JSON.stringify(committed.data));
    const byCode = await pool.query(
      `SELECT r.external_code, r.booking_status, r.cancelled_at, i.ops_status, i.cancelled_at AS item_cancelled,
              i.departure_id, i.requested_start_is_tentative, i.passenger_count, a.is_public_catalog
       FROM ops.reservations r
       JOIN ops.reservation_items i ON i.reservation_id = r.id
       JOIN ops.activities a ON a.id = i.activity_id
       WHERE r.external_code LIKE 'FLOW-57-%'`
    );
    const map = Object.fromEntries(byCode.rows.map((row) => [row.external_code, row]));
    assert.equal(map["FLOW-57-CONF"].booking_status, "confirmed");
    assert.equal(map["FLOW-57-CAN"].booking_status, "cancelled");
    assert.ok(map["FLOW-57-CAN"].cancelled_at);
    assert.equal(map["FLOW-57-CAN"].departure_id, null);
    assert.equal(map["FLOW-57-TEN"].requested_start_is_tentative, true);
    assert.equal(map["FLOW-57-HIST"].booking_status, "completed");
    assert.equal(map["FLOW-57-OPS"].is_public_catalog, false);
    assert.equal(Number(map["FLOW-57-F8"].passenger_count), 4);
    const shared = byCode.rows.filter((row) => ["FLOW-57-SA", "FLOW-57-SB"].includes(row.external_code));
    assert.equal(new Set(shared.map((row) => row.departure_id)).size, 1);
    assert.equal(committed.data.job.counts.reservations, 57);
    void nightId;
  });
});
