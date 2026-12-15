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

test("guide portal sees only own assignments after profile, import, invite and activation", { skip: !hasDb }, async (t) => {
  await applyOpsMigrations();
  const pool = getOpsPool();
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "1mb" }));
  app.use(cookiesMiddleware);
  app.use("/api/ops", createOpsRouter());
  const { server, url } = await listen(app);
  t.after(() => server.close());

  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const href = typeof input === "string" ? input : String(input?.url || "");
    if (href.includes("api.resend.com")) {
      throw new Error("no debe enviarse correo en pruebas");
    }
    return previousFetch(input, init);
  };
  t.after(() => {
    globalThis.fetch = previousFetch;
  });

  const prevReturn = process.env.OPS_RETURN_RESET_URL;
  process.env.OPS_RETURN_RESET_URL = "1";
  t.after(() => {
    if (prevReturn == null) delete process.env.OPS_RETURN_RESET_URL;
    else process.env.OPS_RETURN_RESET_URL = prevReturn;
  });

  const suffix = Date.now().toString(36);
  const password = "fake-password-12";
  const activatedPassword = "fake-password-44";
  const adminEmail = `portal.admin.${suffix}@example.test`;
  await pool.query(
    `INSERT INTO ops.users (email, password_hash, role, is_active, display_name, first_name, last_name)
     VALUES ($1, $2, 'admin', true, 'Portal Admin', 'Portal', 'Admin')`,
    [adminEmail, await hashPassword(password)]
  );
  const walking = await pool.query(
    `INSERT INTO ops.activities (slug, name, operation_kind, default_capacity, default_duration_minutes, pricing_kind, is_public_catalog)
     VALUES ('walking-tour', 'Tour a pie guiado — Barrio Histórico', 'regular', 8, 120, 'per_person', true)
     RETURNING id`
  );
  const activityId = walking.rows[0].id;

  const login = async (email, pass = password) => {
    const res = await jsonFetch(`${url}/api/ops/auth/login`, { method: "POST", body: { email, password: pass } });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return res;
  };
  const call = (path, { method = "GET", body, cookies } = {}) =>
    jsonFetch(`${url}/api/ops${path}`, { method, body, cookies });

  const admin = (await login(adminEmail)).cookies;

  const adrianProfile = await call("/people/guides", {
    method: "POST",
    cookies: admin,
    body: { firstName: "Adrián", lastName: "Verde", languages: ["es"], isActive: true, activityIds: [activityId] }
  });
  assert.equal(adrianProfile.status, 201, JSON.stringify(adrianProfile.data));
  const carlosProfile = await call("/people/guides", {
    method: "POST",
    cookies: admin,
    body: { firstName: "Carlos", lastName: "Test", languages: ["es"], isActive: true, activityIds: [activityId] }
  });
  assert.equal(carlosProfile.status, 201, JSON.stringify(carlosProfile.data));
  const adrianId = adrianProfile.data.item.id;
  const carlosId = carlosProfile.data.item.id;
  const unlinked = await pool.query(`SELECT user_id FROM ops.guides WHERE id = ANY($1::uuid[])`, [[adrianId, carlosId]]);
  assert.equal(unlinked.rows.every((row) => row.user_id == null), true);

  const csv = [
    "Nombre,Email,Experiencia,Fecha,Horario,Pasajeros,Referencia,Idioma,Estado operativo,Responsable,Canal,Notas,Importe",
    `Huésped Portal,huesped.portal.${suffix}@example.test,Tour a pie guiado — Barrio Histórico,20/12/2026,11:00,2,PORTAL-IMP-${suffix},es,confirmed,Adrián Verde,GetYourGuide,,`
  ].join("\n");
  const preview = await call("/imports", {
    method: "POST",
    cookies: admin,
    body: { sourceKind: "csv", channelCode: "getyourguide", filename: "portal.csv", csvText: csv }
  });
  assert.equal(preview.status, 201, JSON.stringify(preview.data));
  const job = preview.data.job;
  assert.equal(job.rows[0].record.assignee?.id, adrianId, JSON.stringify(job.rows[0]));
  const decisions = {};
  for (const row of job.rows) decisions[row.line] = { action: "include", approveSuggested: true };
  const ready = await call(`/imports/${job.id}`, { method: "PATCH", cookies: admin, body: { decisions } });
  assert.equal(ready.status, 200, JSON.stringify(ready.data));
  const committed = await call(`/imports/${job.id}/commit`, {
    method: "POST",
    cookies: admin,
    body: { fingerprint: ready.data.job.fingerprint }
  });
  assert.equal(committed.status, 200, JSON.stringify(committed.data));

  const imported = await pool.query(
    `SELECT i.departure_id, da.guide_id, da.assignment_role, da.assignment_status, da.superseded_at
     FROM ops.reservations r
     JOIN ops.reservation_items i ON i.reservation_id = r.id
     JOIN ops.departure_assignments da ON da.departure_id = i.departure_id
     WHERE r.external_code = $1`,
    [`PORTAL-IMP-${suffix}`]
  );
  assert.equal(imported.rows.length, 1);
  assert.equal(imported.rows[0].guide_id, adrianId);
  assert.equal(imported.rows[0].assignment_role, "lead");
  assert.equal(imported.rows[0].assignment_status, "accepted");
  assert.equal(imported.rows[0].superseded_at, null);
  const importedDeparture = imported.rows[0].departure_id;

  const manualAdrian = await call("/reservations", {
    method: "POST",
    cookies: admin,
    body: {
      channelCode: "web",
      customer: { firstName: "Manual", lastName: "Adrián" },
      items: [{
        activityId,
        language: "es",
        requestedDate: "2026-12-20",
        requestedTime: "16:00",
        adultCount: 1,
        unitAmount: "10.00",
        pricingKind: "per_person",
        guideAssignment: adrianId
      }]
    }
  });
  assert.equal(manualAdrian.status, 201, JSON.stringify(manualAdrian.data));
  const manualCarlos = await call("/reservations", {
    method: "POST",
    cookies: admin,
    body: {
      channelCode: "web",
      customer: { firstName: "Manual", lastName: "Carlos" },
      items: [{
        activityId,
        language: "es",
        requestedDate: "2026-12-21",
        requestedTime: "11:00",
        adultCount: 1,
        unitAmount: "10.00",
        pricingKind: "per_person",
        guideAssignment: carlosId
      }]
    }
  });
  assert.equal(manualCarlos.status, 201, JSON.stringify(manualCarlos.data));
  const carlosDeparture = manualCarlos.data.reservation.items[0].departureId;
  const manualAdrianDeparture = manualAdrian.data.reservation.items[0].departureId;

  async function inviteAndActivate(email, guideId) {
    const invited = await call("/users", {
      method: "POST",
      cookies: admin,
      body: { email, role: "guide", guideId }
    });
    assert.equal(invited.status, 201, JSON.stringify(invited.data));
    assert.equal(invited.data.user.guideId, guideId);
    assert.equal(invited.data.inviteSent, false);
    const linked = await pool.query(`SELECT user_id FROM ops.guides WHERE id = $1`, [guideId]);
    assert.equal(linked.rows[0].user_id, invited.data.user.id);
    assert.ok(invited.data.resetUrl);
    const token = new URL(invited.data.resetUrl).searchParams.get("token");
    const reset = await jsonFetch(`${url}/api/ops/auth/reset`, {
      method: "POST",
      body: { token, password: activatedPassword }
    });
    assert.equal(reset.status, 200);
    assert.equal(reset.data.role, "guide");
    const session = await login(email, activatedPassword);
    assert.equal(session.data.user.role, "guide");
    assert.equal(session.data.user.guideId, guideId);
    return session.cookies;
  }

  const adrianEmail = `adrian.portal.${suffix}@example.test`;
  const carlosEmail = `carlos.portal.${suffix}@example.test`;
  const adrianCookies = await inviteAndActivate(adrianEmail, adrianId);
  const carlosCookies = await inviteAndActivate(carlosEmail, carlosId);

  const me = await call("/guide/me", { cookies: adrianCookies });
  assert.equal(me.status, 200);
  assert.equal(me.data.guide.id, adrianId);

  const week = await call("/guide/activities?period=all&from=2026-12-14&to=2026-12-20", { cookies: adrianCookies });
  assert.equal(week.status, 200, JSON.stringify(week.data));
  const weekIds = new Set(week.data.items.map((item) => item.departureId));
  assert.equal(weekIds.has(importedDeparture), true, JSON.stringify(week.data.items));
  assert.equal(weekIds.has(manualAdrianDeparture), true);
  assert.equal(weekIds.has(carlosDeparture), false);

  const allAdrian = await call("/guide/activities?period=all", { cookies: adrianCookies });
  const adrianIds = new Set(allAdrian.data.items.map((item) => item.departureId));
  assert.equal(adrianIds.has(importedDeparture), true);
  assert.equal(adrianIds.has(manualAdrianDeparture), true);
  assert.equal(adrianIds.has(carlosDeparture), false);
  for (const item of allAdrian.data.items) {
    assert.equal(item.reservations, undefined);
  }

  const allCarlos = await call("/guide/activities?period=all", { cookies: carlosCookies });
  const carlosIds = new Set(allCarlos.data.items.map((item) => item.departureId));
  assert.equal(carlosIds.has(carlosDeparture), true);
  assert.equal(carlosIds.has(importedDeparture), false);
  assert.equal(carlosIds.has(manualAdrianDeparture), false);

  const adminAdrian = await call(`/people/guides/${adrianId}/activities?period=all`, { cookies: admin });
  assert.equal(adminAdrian.status, 200);
  assert.deepEqual(
    new Set(adminAdrian.data.items.map((item) => item.departureId)),
    adrianIds
  );

  const otherWeek = await call("/guide/activities?period=all&from=2026-12-07&to=2026-12-13", { cookies: adrianCookies });
  assert.equal(otherWeek.data.items.length, 0);
  assert.ok(otherWeek.data.summary.upcoming >= 1);

  assert.equal((await call(`/people/guides/${carlosId}/activities?period=all`, { cookies: adrianCookies })).status, 403);
  assert.equal((await call(`/people/guides/${adrianId}/activities?period=all`, { cookies: carlosCookies })).status, 403);
  assert.equal((await call(`/guide/activities?guideId=${carlosId}&period=all`, { cookies: adrianCookies })).data.items.every(
    (item) => item.departureId !== carlosDeparture
  ), true);

  const assignmentOnUserId = await pool.query(
    `SELECT count(*)::int AS n FROM ops.departure_assignments WHERE guide_id = $1`,
    [(await pool.query(`SELECT id FROM ops.users WHERE email = $1`, [adrianEmail])).rows[0].id]
  );
  assert.equal(assignmentOnUserId.rows[0].n, 0);
});
