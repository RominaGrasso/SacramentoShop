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
import { createReservation } from "./reservation-service.js";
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
  return { status: res.status, data, cookies: cookies || nextCookies };
}

test("import integration (isolated postgres)", { skip: !hasDb }, async (t) => {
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
  const adminEmail = `imp.admin.${suffix}@example.test`;
  const financeEmail = `imp.fin.${suffix}@example.test`;
  const guideEmail = `imp.guide.${suffix}@example.test`;
  const otherGuideEmail = `imp.guide2.${suffix}@example.test`;
  await pool.query(
    `INSERT INTO ops.users (email, password_hash, role, is_active, display_name, first_name, last_name)
     VALUES ($1,$5,'admin',true,'Imp Admin','Imp','Admin'),
            ($2,$5,'finance',true,'Imp Fin','Imp','Fin'),
            ($3,$5,'guide',true,'Imp Guide','Imp','Guide'),
            ($4,$5,'guide',true,'Imp Other','Imp','Other')`,
    [adminEmail, financeEmail, guideEmail, otherGuideEmail, hash]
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
  const bodega = await pool.query(
    `INSERT INTO ops.activities (slug, name, operation_kind, default_capacity, default_duration_minutes, pricing_kind, is_public_catalog)
     VALUES ('bodega-boutique', 'Bodega familiar: visita guiada', 'provider_managed', 12, 180, 'per_person', true)
     RETURNING id`
  );
  const walkingId = walking.rows[0].id;
  const nightId = night.rows[0].id;
  const bodegaId = bodega.rows[0].id;

  const guide = await pool.query(
    `INSERT INTO ops.guides (display_name, languages, is_active, user_id)
     VALUES ('Ana Guía', ARRAY['es'], true, (SELECT id FROM ops.users WHERE email=$1))
     RETURNING id`,
    [guideEmail]
  );
  const otherGuide = await pool.query(
    `INSERT INTO ops.guides (display_name, languages, is_active, user_id)
     VALUES ('Luis Guía', ARRAY['es'], true, (SELECT id FROM ops.users WHERE email=$1))
     RETURNING id`,
    [otherGuideEmail]
  );
  await pool.query(
    `INSERT INTO ops.guide_activities (guide_id, activity_id) VALUES ($1,$3),($2,$3)`,
    [guide.rows[0].id, otherGuide.rows[0].id, walkingId]
  );
  await pool.query(
    `INSERT INTO ops.providers (name, is_active, collaboration) VALUES ('Bodega Sur', true, 'service')`
  );

  const login = async (email) => {
    const res = await jsonFetch(`${url}/api/ops/auth/login`, { method: "POST", body: { email, password } });
    assert.equal(res.status, 200);
    return res.cookies;
  };
  const admin = await login(adminEmail);
  const finance = await login(financeEmail);
  const portal = await login(guideEmail);
  const otherPortal = await login(otherGuideEmail);
  const call = (path, method = "GET", body, cookies = admin) =>
    jsonFetch(`${url}/api/ops${path}`, { method, body, cookies });

  await t.test("roles, origin, CSRF and job ids", async () => {
    assert.equal((await call("/imports", "POST", { sourceKind: "csv", csvText: "a,b\n1,2" }, finance)).status, 403);
    assert.equal((await call("/imports", "GET", undefined, portal)).status, 403);
    const missingCsrf = await jsonFetch(`${url}/api/ops/imports`, {
      method: "POST",
      cookies: { ...admin, [CSRF_COOKIE]: "" },
      headers: { "X-CSRF-Token": "no" },
      body: { sourceKind: "csv", csvText: "Nombre,Experiencia,Fecha\nAna Ficticia,Tour a pie guiado — Barrio Histórico,20/12/2026\n" }
    });
    assert.equal(missingCsrf.status, 403);
    const badOrigin = await jsonFetch(`${url}/api/ops/imports`, {
      method: "POST",
      cookies: admin,
      headers: { Origin: "http://evil.example" },
      body: { sourceKind: "csv", csvText: "Nombre,Experiencia,Fecha\nAna Ficticia,Tour a pie guiado — Barrio Histórico,20/12/2026\n" }
    });
    assert.equal(badOrigin.status, 403);
    assert.equal((await call("/imports/not-a-uuid")).status, 404);
  });

  const csv = (rows) => ["Nombre,Email,Experiencia,Fecha,Horario,Pasajeros,Referencia,Idioma,Estado operativo,Responsable,Canal,Notas,Importe", ...rows].join("\n");

  async function preview(csvText, channelCode = "") {
    const created = await call("/imports", "POST", { sourceKind: "csv", channelCode, filename: "fake.csv", csvText });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    return created.data.job;
  }

  async function includeAll(job) {
    const decisions = {};
    for (const row of job.rows) {
      if (row.status === "invalid" || row.duplicate?.kind === "exact_duplicate") {
        decisions[row.line] = { action: "omit" };
      } else {
        decisions[row.line] = { action: "include", approveSuggested: true };
      }
    }
    const groups = {};
    for (const group of job.groups || []) {
      if (!group.blocked) groups[group.id] = "approve";
    }
    const patched = await call(`/imports/${job.id}`, "PATCH", { decisions, groupDecisions: groups });
    assert.equal(patched.status, 200, JSON.stringify(patched.data));
    return patched.data.job;
  }

  await t.test("successful import, pending channel, package, grouping, historical and provider", async () => {
    const job = await preview(csv([
      "Ana Ficticia,ana.ficticia@example.test,Tour a pie guiado — Barrio Histórico,20/12/2026,11:00,2,PKG-FAKE-1,es,confirmed,,,Pendiente,80",
      "Ana Ficticia,ana.ficticia@example.test,\"Tour Nocturno: Historias, Secretos y Leyendas de Colonia\",20/12/2026,20:00,2,PKG-FAKE-1,es,confirmed,,,Paquete,80",
      "Bruno Ficticio,bruno.ficticio@example.test,Tour a pie guiado — Barrio Histórico,20/12/2026,11:00,2,SHARE-FAKE-1,es,confirmed,Ana Guía,GetYourGuide,,",
      "Elena Ficticia,elena.ficticia@example.test,Tour a pie guiado — Barrio Histórico,20/12/2026,11:00,2,SHARE-FAKE-2,es,confirmed,Ana Guía,GetYourGuide,,",
      "Carla Ficticia,carla.ficticia@example.test,Tour a pie guiado — Barrio Histórico,10/01/2024,11:00,2,HIST-FAKE-1,es,completed,,GetYourGuide,Histórica,",
      "Diego Ficticio,diego.ficticio@example.test,Bodega familiar: visita guiada,22/12/2026,15:00,4,PROV-FAKE-1,es,confirmed,Bodega Sur,GetYourGuide,=HYPERLINK(\"http://example.test\"),"
    ]));
    assert.equal(job.channelCode, null);
    assert.equal(job.channelName, "Pendiente de identificar");
    const ready = await includeAll(job);
    const committed = await call(`/imports/${job.id}/commit`, "POST", { fingerprint: ready.fingerprint });
    assert.equal(committed.status, 200, JSON.stringify(committed.data));
    assert.equal(committed.data.job.committed, true);
    assert.equal(JSON.stringify(committed.data.job).includes("@"), false);

    const pending = await call("/reservations?channel=pending");
    assert.ok(pending.data.items.some((item) => item.channelPending && item.externalCode === "PKG-FAKE-1"));
    const pkg = (await call(`/reservations/${pending.data.items.find((item) => item.externalCode === "PKG-FAKE-1").id}`)).data.reservation;
    assert.equal(pkg.items.length, 2);
    assert.equal(pkg.channelPending, true);
    const amounts = pkg.items.map((item) => item.saleAmount).filter(Boolean);
    assert.equal(amounts.length, 1);

    const shared = await pool.query(
      `SELECT i.departure_id, count(*)::int AS n
       FROM ops.reservation_items i
       JOIN ops.reservations r ON r.id = i.reservation_id
       WHERE r.external_code IN ('SHARE-FAKE-1','SHARE-FAKE-2') AND i.activity_id = $1
       GROUP BY i.departure_id`,
      [walkingId]
    );
    assert.equal(shared.rows.length, 1);
    assert.equal(shared.rows[0].n, 2);

    const assigned = await pool.query(
      `SELECT n.user_id, u.email FROM ops.notifications n JOIN ops.users u ON u.id = n.user_id`
    );
    const leads = await pool.query(
      `SELECT g.display_name, g.user_id IS NOT NULL AS linked, da.assignment_status
       FROM ops.departure_assignments da
       JOIN ops.guides g ON g.id = da.guide_id
       WHERE da.superseded_at IS NULL`
    );
    assert.ok(
      assigned.rows.some((row) => row.email === guideEmail),
      JSON.stringify({ notifications: assigned.rows, leads: leads.rows })
    );
    assert.equal(assigned.rows.some((row) => row.email === otherGuideEmail), false);

    const mine = await call("/guide/assignments", "GET", undefined, portal);
    const other = await call("/guide/assignments", "GET", undefined, otherPortal);
    assert.ok(mine.data.items.length >= 1);
    assert.equal(other.data.items.length, 0);

    const hist = await pool.query(`SELECT booking_status FROM ops.reservations WHERE external_code='HIST-FAKE-1'`);
    assert.equal(hist.rows[0].booking_status, "completed");

    const provider = await pool.query(
      `SELECT i.responsible_kind FROM ops.reservation_items i
       JOIN ops.reservations r ON r.id = i.reservation_id
       WHERE r.external_code='PROV-FAKE-1'`
    );
    assert.equal(provider.rows[0].responsible_kind, "provider");

    const classified = await call(`/reservations/${pkg.id}`, "PATCH", {
      version: pkg.version,
      channelCode: "getyourguide",
      items: pkg.items.map((item) => ({ id: item.id, version: item.version }))
    });
    assert.equal(classified.status, 200, JSON.stringify(classified.data));
    assert.equal(classified.data.reservation.channelCode, "getyourguide");
    assert.equal(classified.data.reservation.channelPending, false);
  });

  await t.test("reimport from another job is idempotent", async () => {
    const again = await preview(csv([
      "Bruno Ficticio,bruno.ficticio@example.test,Tour a pie guiado — Barrio Histórico,20/12/2026,11:00,2,SHARE-FAKE-1,es,confirmed,Ana Guía,GetYourGuide,,"
    ]), "getyourguide");
    assert.ok(
      ["exact_duplicate", "existing_with_differences"].includes(again.rows[0].duplicate.kind),
      again.rows[0].duplicate.kind
    );
    const ready = await includeAll(again);
    assert.equal(ready.commit.canCommit, false);
  });

  await t.test("concurrent confirmation of the same commercial reference", async () => {
    const row = "Nora Ficticia,nora.ficticia@example.test,Tour a pie guiado — Barrio Histórico,21/12/2026,11:00,2,CONC-FAKE-1,es,confirmed,,GetYourGuide,,";
    const first = await includeAll(await preview(csv([row]), "getyourguide"));
    const second = await includeAll(await preview(csv([row]), "getyourguide"));
    const [a, b] = await Promise.all([
      call(`/imports/${first.id}/commit`, "POST", { fingerprint: first.fingerprint }),
      call(`/imports/${second.id}/commit`, "POST", { fingerprint: second.fingerprint })
    ]);
    const statuses = [a.status, b.status].sort();
    assert.ok(statuses.includes(200));
    assert.ok(statuses.includes(409));
    const count = await pool.query(`SELECT count(*)::int AS n FROM ops.reservations WHERE external_code='CONC-FAKE-1'`);
    assert.equal(count.rows[0].n, 1);
  });

  await t.test("concurrent pending-channel jobs with the same client and reference keep one reservation", async () => {
    const row = "Nora Ficticia,nora.ficticia@example.test,Tour a pie guiado — Barrio Histórico,25/12/2026,11:00,2,CONC-PEND-1,es,confirmed,,,";
    const first = await includeAll(await preview(csv([row])));
    const second = await includeAll(await preview(csv([row])));
    const [a, b] = await Promise.all([
      call(`/imports/${first.id}/commit`, "POST", { fingerprint: first.fingerprint }),
      call(`/imports/${second.id}/commit`, "POST", { fingerprint: second.fingerprint })
    ]);
    const statuses = [a.status, b.status].sort();
    assert.ok(statuses.includes(200), JSON.stringify([a.data, b.data]));
    assert.ok(statuses.includes(409), JSON.stringify([a.data, b.data]));
    const count = await pool.query(
      `SELECT count(*)::int AS n FROM ops.reservations WHERE external_code='CONC-PEND-1' AND channel_id IS NULL`
    );
    assert.equal(count.rows[0].n, 1);
  });

  await t.test("pending channel allows the same reference for different customers", async () => {
    const ana = await includeAll(await preview(csv([
      "Ana Ficticia,ana.pendiente@example.test,Tour a pie guiado — Barrio Histórico,26/12/2026,11:00,2,PEND-SHARE-REF,es,confirmed,,,"
    ])));
    const bruno = await includeAll(await preview(csv([
      "Bruno Ficticio,bruno.pendiente@example.test,Tour a pie guiado — Barrio Histórico,26/12/2026,11:00,2,PEND-SHARE-REF,es,confirmed,,,"
    ])));
    assert.equal((await call(`/imports/${ana.id}/commit`, "POST", { fingerprint: ana.fingerprint })).status, 200);
    assert.equal((await call(`/imports/${bruno.id}/commit`, "POST", { fingerprint: bruno.fingerprint })).status, 200);
    const count = await pool.query(`SELECT count(*)::int AS n FROM ops.reservations WHERE external_code='PEND-SHARE-REF'`);
    assert.equal(count.rows[0].n, 2);
  });

  await t.test("reimport of a pending reservation for the same client is a duplicate", async () => {
    const first = await includeAll(await preview(csv([
      "Pia Ficticia,pia.ficticia@example.test,Tour a pie guiado — Barrio Histórico,27/12/2026,11:00,2,PEND-DUP-1,es,confirmed,,,"
    ])));
    assert.equal((await call(`/imports/${first.id}/commit`, "POST", { fingerprint: first.fingerprint })).status, 200);
    const again = await preview(csv([
      "Pia Ficticia,pia.ficticia@example.test,Tour a pie guiado — Barrio Histórico,27/12/2026,11:00,2,PEND-DUP-1,es,confirmed,,,"
    ]));
    assert.ok(
      ["exact_duplicate", "existing_with_differences"].includes(again.rows[0].duplicate.kind),
      again.rows[0].duplicate.kind
    );
    assert.ok(again.rows[0].duplicate.existingReservationId);
    assert.equal((await includeAll(again)).commit.canCommit, false);
  });

  await t.test("intermediate failure rolls back reservations", async () => {
    const actor = { id: (await pool.query(`SELECT id FROM ops.users WHERE email=$1`, [adminEmail])).rows[0].id };
    const client = await pool.connect();
    const before = (await pool.query(`SELECT count(*)::int AS n FROM ops.reservations`)).rows[0].n;
    try {
      await client.query("BEGIN");
      let created = 0;
      const rows = mergeDecisions([
        {
          line: 2,
          status: "valid",
          record: {
            customerName: "Pablo Ficticio",
            activityId: walkingId,
            activityDate: "2026-12-23",
            activityTime: "11:00",
            passengerCount: 1,
            language: "es",
            channelCode: "getyourguide",
            externalRef: "ROLL-1",
            bookingStatus: "confirmed",
            opsStatus: "confirmed"
          },
          duplicate: { kind: "new" },
          decision: { action: "include" },
          responsible: { source: "pending" }
        },
        {
          line: 3,
          status: "valid",
          record: {
            customerName: "Rita Ficticia",
            activityId: nightId,
            activityDate: "2026-12-23",
            activityTime: "20:00",
            passengerCount: 1,
            language: "es",
            channelCode: "getyourguide",
            externalRef: "ROLL-2",
            bookingStatus: "confirmed",
            opsStatus: "confirmed"
          },
          duplicate: { kind: "new" },
          decision: { action: "include" },
          responsible: { source: "pending" }
        }
      ]);
      await assert.rejects(() => executeCommitPlan(client, actor, buildCommitPlan(rows, []), [], {
        createReservationFn: async (c, a, body) => {
          const bundle = await createReservation(c, a, body);
          created += 1;
          if (created === 2) throw Object.assign(new Error("fallo intermedio"), { statusCode: 409 });
          return bundle;
        }
      }), /fallo intermedio/);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
    const after = (await pool.query(`SELECT count(*)::int AS n FROM ops.reservations`)).rows[0].n;
    assert.equal(after, before);
  });

  await t.test("discarded jobs cannot be confirmed", async () => {
    const job = await preview(csv([
      "Sara Ficticia,sara.ficticia@example.test,Tour a pie guiado — Barrio Histórico,24/12/2026,11:00,2,,,es,confirmed,,,"
    ]));
    assert.equal((await call(`/imports/${job.id}`, "DELETE")).status, 200);
    const again = await call(`/imports/${job.id}/commit`, "POST", { fingerprint: job.fingerprint });
    assert.equal(again.status, 409);
  });

  void bodegaId;
});
