import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import express from "express";
import { loadBackendEnv } from "../load-env.js";
import { applyOpsMigrations } from "./migrate.js";
import { getOpsPool } from "./db.js";
import { hashPassword } from "./passwords.js";
import { createOpsRouter } from "./router.js";
import { cookiesMiddleware } from "./parse-cookies.js";
import { CSRF_COOKIE } from "./cookie-config.js";
import { addMoney, parseMoney, parseNonNegativeMoney, toCents } from "./money.js";
import { assertTransition } from "./reservation-states.js";
import { DEFAULT_OPS_NOTICES, PUBLIC_ACTIVITY_CATALOG, publicExperienceUrlEs } from "./public-activity-catalog.js";
import { addYmd, derivedOpsStatus, ymdInOpsTz } from "./reservation-service.js";

loadBackendEnv();

const ORIGIN = "http://127.0.0.1:4173";
const hasDb = Boolean(String(process.env.DATABASE_URL || "").trim());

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
    ? Object.entries(cookies)
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join("; ")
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

test("money helpers never use implicit float addition", () => {
  assert.equal(parseMoney("10.1"), "10.10");
  assert.equal(addMoney("10.10", "0.20"), "10.30");
  assert.equal(toCents("1.01"), 101);
  assert.equal(parseNonNegativeMoney("", "precio"), null);
  assert.equal(parseNonNegativeMoney("0", "precio"), "0.00");
  assert.throws(() => parseNonNegativeMoney("no", "precio"));
  assert.throws(() => parseNonNegativeMoney("-1", "precio"));
});

test("pending review is derived from known end time and is never auto-completed", () => {
  const past = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
  assert.equal(
    derivedOpsStatus({ ops_status: "confirmed", requested_start: past, duration_minutes: 60, requested_start_is_tentative: false }),
    "pending_review"
  );
  assert.equal(
    derivedOpsStatus({ ops_status: "confirmed", requested_start: past, duration_minutes: null }),
    "confirmed"
  );
  assert.equal(
    derivedOpsStatus({ ops_status: "completed", requested_start: past, duration_minutes: 60 }),
    "completed"
  );
});

test("booking transitions reject paid-as-confirmed coupling", () => {
  assert.doesNotThrow(() => assertTransition("booking", "draft", "confirmed"));
  assert.throws(() => assertTransition("booking", "cancelled", "confirmed"));
  assert.doesNotThrow(() => assertTransition("payment", "unpaid", "paid"));
});

async function setupReservationsIntegration(t) {
  await applyOpsMigrations();
  const pool = getOpsPool();
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json());
  app.use(cookiesMiddleware);
  app.use("/api/ops", createOpsRouter());
  const { server, url } = await listen(app);
  const suffix = Date.now().toString(36);
  const password = "fake-password-12";
  const hash = await hashPassword(password);
  const adminEmail = `res.admin.${suffix}@example.test`;
  const financeEmail = `res.fin.${suffix}@example.test`;
  const guideEmail = `res.guide.${suffix}@example.test`;
  await pool.query(
    `INSERT INTO ops.users (email, password_hash, role, is_active, display_name, first_name, last_name)
     VALUES ($1, $4, 'admin', true, 'Res Admin', 'Res', 'Admin'), ($2, $4, 'finance', true, 'Res Fin', 'Res', 'Fin'), ($3, $4, 'guide', true, 'Res Guide', 'Res', 'Guide')`,
    [adminEmail, financeEmail, guideEmail, hash]
  );
  const walking = await pool.query(
    `INSERT INTO ops.activities (slug, name, operation_kind, default_capacity, pricing_kind, is_public_catalog)
     VALUES ($1, 'Walking fake', 'regular', 2, 'per_person', true)
     RETURNING id`,
    [`walking-${suffix}`]
  );
  const login = async (email) => {
    const res = await jsonFetch(`${url}/api/ops/auth/login`, { method: "POST", body: { email, password } });
    assert.equal(res.status, 200);
    return res.cookies;
  };

  t.after(async () => {
    server.close();
  });

  return { pool, url, suffix, financeEmail, guideEmail, walking, login, adminEmail };
}

test("reservations integration (postgres)", { skip: !hasDb }, async (t) => {
  const { pool, url, suffix, financeEmail, guideEmail, walking, login, adminEmail } = await setupReservationsIntegration(t);
  const adminCookies = await login(adminEmail);
  const peerCookies = await login(adminEmail);

  await t.test("create incomplete reservation with public code", async () => {
    const res = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: {
        channelCode: "web",
        customer: { firstName: "Fake", lastName: "Guest" },
        items: [{ activityId: walking.rows[0].id, language: "es" }]
      }
    });
    assert.equal(res.status, 201);
    assert.match(res.data.reservation.publicCode, /^SA-\d{2}-\d{5}$/);
    assert.equal(res.data.reservation.isIncomplete, true);
    assert.ok(res.data.reservation.pendingFields.length > 0);
    assert.equal(res.data.reservation.saleAmount, null);
  });

  await t.test("duplicate external code is 409", async () => {
    const body = {
      channelCode: "getyourguide",
      externalCode: `GYG-${suffix}`,
      items: [{ activityId: walking.rows[0].id, adultCount: 1, unitAmount: "10.00", pricingKind: "per_person" }]
    };
    const a = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body
    });
    assert.equal(a.status, 201);
    const b = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body
    });
    assert.equal(b.status, 409);
    assert.equal(b.data.existingCode, a.data.reservation.publicCode);
  });

  await t.test("guide cannot access reservations; finance cannot cancel", async () => {
    const guide = await login(guideEmail);
    const denied = await jsonFetch(`${url}/api/ops/reservations`, { cookies: guide });
    assert.equal(denied.status, 403);
    const finance = await login(financeEmail);
    const created = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: { channelCode: "web", items: [{ activityId: walking.rows[0].id, adultCount: 1, unitAmount: "10.00", pricingKind: "per_person" }] }
    });
    const cancel = await jsonFetch(`${url}/api/ops/reservations/${created.data.reservation.id}/cancel`, {
      method: "POST",
      cookies: finance,
      headers: { "X-CSRF-Token": finance[CSRF_COOKIE] },
      body: {}
    });
    assert.equal(cancel.status, 403);
    const badField = await jsonFetch(`${url}/api/ops/reservations/${created.data.reservation.id}`, {
      method: "PATCH",
      cookies: finance,
      headers: { "X-CSRF-Token": finance[CSRF_COOKIE] },
      body: { bookingStatus: "confirmed", version: created.data.reservation.version }
    });
    assert.equal(badField.status, 403);
  });

  await t.test("cancel is logical and writes history", async () => {
    const created = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: { channelCode: "web", items: [{ activityId: walking.rows[0].id, adultCount: 1, unitAmount: "10.00", pricingKind: "per_person" }] }
    });
    const cancelled = await jsonFetch(`${url}/api/ops/reservations/${created.data.reservation.id}/cancel`, {
      method: "POST",
      cookies: adminCookies,
      body: {}
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.data.reservation.bookingStatus, "cancelled");
    assert.ok(cancelled.data.reservation.cancelledAt);
    assert.ok(cancelled.data.reservation.history.some((h) => h.type === "cancelled"));
  });

  await t.test("reschedule one item of a multi-experience reservation", async () => {
    const created = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: {
        channelCode: "agency",
        items: [
          { activityId: walking.rows[0].id, adultCount: 2, language: "es", requestedStart: "2026-12-20T14:00:00.000Z", unitAmount: "10.00", pricingKind: "per_person" },
          { activityId: walking.rows[0].id, adultCount: 2, language: "en", requestedStart: "2026-12-21T14:00:00.000Z", unitAmount: "10.00", pricingKind: "per_person" }
        ]
      }
    });
    const second = created.data.reservation.items[1];
    const patched = await jsonFetch(`${url}/api/ops/reservations/${created.data.reservation.id}/items/${second.id}`, {
      method: "PATCH",
      cookies: adminCookies,
      body: { requestedStart: "2026-12-22T16:00:00.000Z", version: second.version }
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.data.reservation.items.length, 2);
    assert.ok(patched.data.reservation.history.some((h) => h.type === "rescheduled"));
  });

  await t.test("shared departure occupancy rejects overbooking concurrently", async () => {
    const start = "2026-12-28T15:00:00.000Z";
    const a = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: { channelCode: "web", items: [{ activityId: walking.rows[0].id, language: "es", requestedStart: start, adultCount: 2, unitAmount: "10.00", pricingKind: "per_person" }] }
    });
    const b = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: peerCookies,
      body: { channelCode: "buquebus", items: [{ activityId: walking.rows[0].id, language: "es", requestedStart: start, adultCount: 1, unitAmount: "10.00", pricingKind: "per_person" }] }
    });
    const dep = await jsonFetch(`${url}/api/ops/catalog/departures`, {
      method: "POST",
      cookies: adminCookies,
      body: { activityId: walking.rows[0].id, language: "es", startsAt: start, capacity: 2 }
    });
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.equal(dep.status, 201);
    const [first, second] = await Promise.all([
      jsonFetch(
        `${url}/api/ops/reservations/${a.data.reservation.id}/items/${a.data.reservation.items[0].id}/link-departure`,
        { method: "POST", cookies: adminCookies, body: { departureId: dep.data.departure.id } }
      ),
      jsonFetch(
        `${url}/api/ops/reservations/${b.data.reservation.id}/items/${b.data.reservation.items[0].id}/link-departure`,
        { method: "POST", cookies: peerCookies, body: { departureId: dep.data.departure.id } }
      )
    ]);
    const statuses = [first.status, second.status].sort();
    assert.deepEqual(statuses, [200, 409]);
  });

  await t.test("optimistic concurrency on header", async () => {
    const created = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: { channelCode: "web", notes: "v1", items: [{ activityId: walking.rows[0].id }] }
    });
    assert.equal(created.status, 201);
    const stale = await jsonFetch(`${url}/api/ops/reservations/${created.data.reservation.id}`, {
      method: "PATCH",
      cookies: adminCookies,
      body: { notes: "stale", version: created.data.reservation.version - 1 }
    });
    assert.equal(stale.status, 409);
  });

  await t.test("invalid money is 400 and empty cost stays unknown not zero", async () => {
    const bad = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: {
        channelCode: "web",
        items: [{ activityId: walking.rows[0].id, adultCount: 1, unitAmount: "no", pricingKind: "per_person" }]
      }
    });
    assert.equal(bad.status, 400);
    const created = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: {
        channelCode: "web",
        paymentOpsStatus: "unpaid",
        cashToGuide: "yes",
        passengerCashDue: "160.00",
        currency: "USD",
        customer: { firstName: "Pago", lastName: "Guía" },
        items: [
          {
            activityId: walking.rows[0].id,
            adultCount: 3,
            unitAmount: "160.00",
            pricingKind: "fixed",
            costAmount: "",
            language: "en"
          }
        ]
      }
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.reservation.cashToGuide, "yes");
    assert.equal(created.data.reservation.passengerCashDue, "160.00");
    assert.equal(created.data.reservation.collectedAmount, null);
    assert.equal(created.data.reservation.items[0].costAmount, null);
    assert.equal(created.data.reservation.items[0].saleAmount, "160.00");
    const fetched = await jsonFetch(`${url}/api/ops/reservations/${created.data.reservation.id}`, {
      cookies: adminCookies
    });
    assert.equal(fetched.data.reservation.passengerCashDue, "160.00");
    assert.equal(fetched.data.reservation.cashToGuide, "yes");
  });

  await t.test("shared departure guide change requires explicit confirm", async () => {
    const g1 = await pool.query(`INSERT INTO ops.guides (display_name, is_active) VALUES ($1, true) RETURNING id`, [
      `Nela ${suffix}`
    ]);
    const g2 = await pool.query(`INSERT INTO ops.guides (display_name, is_active) VALUES ($1, true) RETURNING id`, [
      `Selena ${suffix}`
    ]);
    const catalog = await jsonFetch(`${url}/api/ops/catalog/guides`, { cookies: adminCookies });
    assert.equal(catalog.status, 200);
    assert.ok(catalog.data.items.some((g) => g.id === g1.rows[0].id));
    const start = "2026-12-18T14:00:00.000Z";
    const a = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: {
        channelCode: "web",
        items: [
          {
            activityId: walking.rows[0].id,
            language: "es",
            requestedStart: start,
            adultCount: 1,
            unitAmount: "10.00",
            pricingKind: "per_person",
            guideAssignment: g1.rows[0].id
          }
        ]
      }
    });
    assert.equal(a.status, 201);
    const b = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: {
        channelCode: "buquebus",
        items: [
          {
            activityId: walking.rows[0].id,
            language: "es",
            requestedStart: start,
            adultCount: 1,
            unitAmount: "10.00",
            pricingKind: "per_person",
            guideAssignment: g1.rows[0].id
          }
        ]
      }
    });
    assert.equal(b.status, 201);
    assert.equal(a.data.reservation.items[0].departureId, b.data.reservation.items[0].departureId);
    const denied = await jsonFetch(
      `${url}/api/ops/reservations/${b.data.reservation.id}/items/${b.data.reservation.items[0].id}`,
      {
        method: "PATCH",
        cookies: adminCookies,
        body: { guideAssignment: g2.rows[0].id, version: b.data.reservation.items[0].version }
      }
    );
    assert.equal(denied.status, 409);
    assert.equal(denied.data.code, "SHARED_GUIDE_CONFIRM");
    const allowed = await jsonFetch(
      `${url}/api/ops/reservations/${b.data.reservation.id}/items/${b.data.reservation.items[0].id}`,
      {
        method: "PATCH",
        cookies: adminCookies,
        body: {
          guideAssignment: g2.rows[0].id,
          confirmSharedGuide: true,
          version: b.data.reservation.items[0].version
        }
      }
    );
    assert.equal(allowed.status, 200);
    const again = await jsonFetch(`${url}/api/ops/reservations/${a.data.reservation.id}`, { cookies: adminCookies });
    assert.equal(again.data.reservation.items[0].guideAssignment, g2.rows[0].id);
  });

  await t.test("catalog channels expose Viator and hide agency", async () => {
    const res = await jsonFetch(`${url}/api/ops/catalog/channels`, { cookies: adminCookies });
    assert.equal(res.status, 200);
    const codes = res.data.items.map((row) => row.code);
    assert.ok(codes.includes("viator"));
    assert.ok(codes.includes("civitatis"));
    assert.ok(codes.includes("web"));
    assert.equal(codes.includes("agency"), false);
    assert.equal(codes.includes("email"), false);
    assert.equal(codes.includes("other"), false);
    const web = res.data.items.find((row) => row.code === "web");
    assert.equal(web.name, "Web propia");
  });

  await t.test("collection payee persists and pending due is derived", async () => {
    const g = await pool.query(`INSERT INTO ops.guides (display_name, is_active) VALUES ($1, true) RETURNING id`, [
      `Carlos ${suffix}`
    ]);
    const created = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: {
        channelCode: "viator",
        paymentOpsStatus: "unpaid",
        collectionPayee: "guide",
        collectionGuideId: g.rows[0].id,
        passengerCashDue: "45.00",
        passengerCashCurrency: "USD",
        customer: { firstName: "Pago", lastName: "Viator" },
        items: [
          {
            activityId: walking.rows[0].id,
            adultCount: 2,
            unitAmount: "80.00",
            pricingKind: "fixed",
            language: "en",
            guideAssignment: g.rows[0].id
          }
        ]
      }
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.reservation.collectionPayee, "guide");
    assert.equal(created.data.reservation.cashToGuide, "yes");
    assert.equal(created.data.reservation.passengerCashDue, "45.00");
    assert.equal(created.data.reservation.items[0].saleAmount, "80.00");
    assert.equal(created.data.reservation.guideShouldCollect, true);
    assert.equal(created.data.reservation.channelCode, "viator");
    const paid = await jsonFetch(`${url}/api/ops/reservations/${created.data.reservation.id}`, {
      method: "PATCH",
      cookies: adminCookies,
      body: {
        version: created.data.reservation.version,
        paymentOpsStatus: "paid",
        collectionPayee: "guide",
        collectionGuideId: g.rows[0].id
      }
    });
    assert.equal(paid.status, 200);
    assert.equal(paid.data.reservation.paymentOpsStatus, "paid");
    assert.equal(paid.data.reservation.passengerCashDue, "45.00");
    assert.equal(paid.data.reservation.guideShouldCollect, false);
  });

  await t.test("pickup and meeting point are mutually exclusive and persist", async () => {
    const created = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: {
        channelCode: "web",
        items: [
          {
            activityId: walking.rows[0].id,
            adultCount: 1,
            unitAmount: "10.00",
            pricingKind: "per_person",
            startLocationKind: "pickup",
            pickupPoint: "Hotel Centro"
          }
        ]
      }
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.reservation.items[0].startLocationKind, "pickup");
    assert.equal(created.data.reservation.items[0].pickupPoint, "Hotel Centro");
    const meeting = await jsonFetch(
      `${url}/api/ops/reservations/${created.data.reservation.id}/items/${created.data.reservation.items[0].id}`,
      {
        method: "PATCH",
        cookies: adminCookies,
        body: {
          startLocationKind: "meeting",
          version: created.data.reservation.items[0].version
        }
      }
    );
    assert.equal(meeting.status, 200);
    assert.equal(meeting.data.reservation.items[0].startLocationKind, "meeting");
    assert.equal(meeting.data.reservation.items[0].meetingPoint, "Plaza de Armas");
    assert.equal(meeting.data.reservation.items[0].pickupPoint, "Hotel Centro");
    const unset = await jsonFetch(
      `${url}/api/ops/reservations/${created.data.reservation.id}/items/${meeting.data.reservation.items[0].id}`,
      {
        method: "PATCH",
        cookies: adminCookies,
        body: { startLocationKind: "unset", version: meeting.data.reservation.items[0].version }
      }
    );
    assert.equal(unset.data.reservation.items[0].startLocationKind, "unset");
    assert.equal(unset.data.reservation.items[0].pickupPoint, "Hotel Centro");
  });

  await t.test("provider responsible does not require a guide", async () => {
    const provider = await pool.query(`INSERT INTO ops.providers (name, is_active) VALUES ($1, true) RETURNING id`, [
      `Bodega ${suffix}`
    ]);
    const created = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: {
        channelCode: "web",
        items: [
          {
            activityId: walking.rows[0].id,
            adultCount: 2,
            unitAmount: "20.00",
            pricingKind: "per_person",
            guideAssignment: `provider:${provider.rows[0].id}`
          }
        ]
      }
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.reservation.items[0].responsibleKind, "provider");
    assert.equal(created.data.reservation.items[0].assignedProviderId, provider.rows[0].id);
    assert.equal(created.data.reservation.items[0].assignedGuideId, null);
    assert.ok(!created.data.reservation.pendingFields.some((p) => p.startsWith("asignación")));
  });

  await t.test("full public catalog and Tour Nocturno notice", async () => {
    for (const row of PUBLIC_ACTIVITY_CATALOG) {
      await pool.query(
        `INSERT INTO ops.activities (slug, name, operation_kind, default_duration_minutes, is_active, is_public_catalog, pricing_kind)
         VALUES ($1,$2,$3,$4,true,true,$5)
         ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, is_active = true, is_public_catalog = true`,
        [row.slug, row.name, row.kind, row.duration, row.pricingKind]
      );
    }
    const catalog = await jsonFetch(`${url}/api/ops/catalog/activities`, { cookies: adminCookies });
    const slugSet = new Set(catalog.data.items.map((row) => row.slug));
    for (const row of PUBLIC_ACTIVITY_CATALOG) {
      assert.ok(slugSet.has(row.slug), row.slug);
      const found = catalog.data.items.find((a) => a.slug === row.slug);
      assert.equal(found.name, row.name);
      assert.equal(found.isPublicCatalog, true);
      assert.equal(found.publicUrl, publicExperienceUrlEs(row.slug));
    }
    const night = await pool.query(`SELECT id FROM ops.activities WHERE slug = 'night-walking-tour'`);
    await jsonFetch(`${url}/api/ops/catalog/notices`, {
      method: "POST",
      cookies: adminCookies,
      body: { activityId: night.rows[0].id, message: DEFAULT_OPS_NOTICES[0].message, isActive: true }
    });
    const notices = await jsonFetch(`${url}/api/ops/catalog/notices`, { cookies: adminCookies });
    const led = notices.data.items.find((n) => n.activitySlug === "night-walking-tour" && n.isActive);
    assert.equal(
      led.message,
      "Atención: Esta actividad requiere levantar velas LED para su realización. Coordinar con Romina"
    );
    const custom = await pool.query(
      `INSERT INTO ops.activities (slug, name, operation_kind, is_active, is_public_catalog)
       VALUES ($1, 'Traslado interno', 'private', true, false)
       RETURNING id`,
      [`custom-${suffix}`]
    );
    const catalog2 = await jsonFetch(`${url}/api/ops/catalog/activities`, { cookies: adminCookies });
    const unpublished = catalog2.data.items.find((row) => row.id === custom.rows[0].id);
    assert.equal(unpublished.publicUrl, null);
    const fakeWalk = catalog2.data.items.find((row) => row.id === walking.rows[0].id);
    assert.equal(fakeWalk.publicUrl, null);
  });

  await t.test("reservation saves without a start location", async () => {
    const created = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: {
        channelCode: "web",
        customer: { firstName: "Sin", lastName: "Lugar" },
        items: [
          {
            activityId: walking.rows[0].id,
            language: "es",
            startLocationKind: "unset"
          }
        ]
      }
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.reservation.items[0].startLocationKind, "unset");
    assert.equal(created.data.reservation.isIncomplete, true);
  });

  await t.test("guide assignments hide finance and other guides", async () => {
    const gUser = await pool.query(`SELECT id FROM ops.users WHERE email = $1`, [guideEmail]);
    const g = await pool.query(
      `INSERT INTO ops.guides (display_name, is_active, user_id) VALUES ($1, true, $2) RETURNING id`,
      [`Guía portal ${suffix}`, gUser.rows[0].id]
    );
    const other = await pool.query(`INSERT INTO ops.guides (display_name, is_active) VALUES ($1, true) RETURNING id`, [
      `Otro ${suffix}`
    ]);
    const night = await pool.query(`SELECT id FROM ops.activities WHERE slug = 'night-walking-tour'`);
    const mine = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: {
        channelCode: "web",
        paymentOpsStatus: "unpaid",
        collectionPayee: "guide",
        collectionGuideId: g.rows[0].id,
        passengerCashDue: "80.00",
        passengerCashCurrency: "USD",
        customer: { firstName: "Inés" },
        items: [
          {
            activityId: night.rows[0].id,
            adultCount: 2,
            unitAmount: "120.00",
            pricingKind: "per_person",
            language: "es",
            startLocationKind: "meeting",
            guideAssignment: g.rows[0].id
          }
        ]
      }
    });
    assert.equal(mine.status, 201);
    const theirs = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: {
        channelCode: "web",
        items: [
          {
            activityId: walking.rows[0].id,
            adultCount: 1,
            unitAmount: "10.00",
            pricingKind: "per_person",
            guideAssignment: other.rows[0].id
          }
        ]
      }
    });
    assert.equal(theirs.status, 201);
    const guideCookies = await login(guideEmail);
    const list = await jsonFetch(`${url}/api/ops/guide/assignments`, { cookies: guideCookies });
    assert.equal(list.status, 200);
    assert.ok(list.data.items.some((item) => item.itemId === mine.data.reservation.items[0].id));
    assert.ok(!list.data.items.some((item) => item.itemId === theirs.data.reservation.items[0].id));
    const dto = list.data.items.find((item) => item.itemId === mine.data.reservation.items[0].id);
    assert.equal(dto.saleAmount, undefined);
    assert.equal(dto.unitAmount, undefined);
    assert.equal(dto.costAmount, undefined);
    assert.equal(dto.commissionAmount, undefined);
    assert.equal(dto.balanceDue, undefined);
    assert.equal(dto.collection.kind, "charge");
    assert.equal(dto.collection.amount, "80.00");
    assert.equal(dto.meetingPoint, "Plaza de Armas");
    assert.ok(list.data.notices.some((n) => n.activitySlug === "night-walking-tour"));
    const otherRes = await jsonFetch(`${url}/api/ops/reservations/${theirs.data.reservation.id}`, {
      cookies: guideCookies
    });
    assert.equal(otherRes.status, 403);
    const steal = await jsonFetch(
      `${url}/api/ops/guide/assignments/${theirs.data.reservation.items[0].id}/ops-status`,
      {
        method: "PATCH",
        cookies: guideCookies,
        body: { opsStatus: "completed" }
      }
    );
    assert.equal(steal.status, 403);
    const mark = await jsonFetch(
      `${url}/api/ops/guide/assignments/${mine.data.reservation.items[0].id}/ops-status`,
      {
        method: "PATCH",
        cookies: guideCookies,
        body: { opsStatus: "no_show" }
      }
    );
    assert.equal(mark.status, 200);
    const adminView = await jsonFetch(`${url}/api/ops/reservations/${mine.data.reservation.id}`, {
      cookies: adminCookies
    });
    assert.equal(adminView.data.reservation.items[0].opsStatus, "no_show");
    assert.equal(adminView.data.reservation.paymentOpsStatus, "unpaid");
    assert.ok(adminView.data.reservation.history.some((h) => h.type === "ops_status_changed"));
  });

  await t.test("reassignment removes previous guide access", async () => {
    const gUser = await pool.query(`SELECT id FROM ops.users WHERE email = $1`, [guideEmail]);
    let g = await pool.query(`SELECT id FROM ops.guides WHERE user_id = $1`, [gUser.rows[0].id]);
    if (!g.rows[0]) {
      g = await pool.query(
        `INSERT INTO ops.guides (display_name, is_active, user_id) VALUES ($1, true, $2) RETURNING id`,
        [`Guía previa ${suffix}`, gUser.rows[0].id]
      );
    }
    const next = await pool.query(`INSERT INTO ops.guides (display_name, is_active) VALUES ($1, true) RETURNING id`, [
      `Guía nueva ${suffix}`
    ]);
    const created = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: {
        channelCode: "web",
        items: [
          {
            activityId: walking.rows[0].id,
            adultCount: 1,
            unitAmount: "10.00",
            pricingKind: "per_person",
            guideAssignment: g.rows[0].id
          }
        ]
      }
    });
    assert.equal(created.status, 201);
    const itemId = created.data.reservation.items[0].id;
    const guideCookies = await login(guideEmail);
    const before = await jsonFetch(`${url}/api/ops/guide/assignments`, { cookies: guideCookies });
    assert.equal(before.status, 200);
    assert.ok(before.data.items.some((item) => item.itemId === itemId));
    const moved = await jsonFetch(`${url}/api/ops/reservations/${created.data.reservation.id}/items/${itemId}`, {
      method: "PATCH",
      cookies: adminCookies,
      body: { guideAssignment: next.rows[0].id, version: created.data.reservation.items[0].version }
    });
    assert.equal(moved.status, 200);
    const after = await jsonFetch(`${url}/api/ops/guide/assignments`, { cookies: guideCookies });
    assert.equal(after.status, 200);
    assert.ok(!after.data.items.some((item) => item.itemId === itemId));
    const steal = await jsonFetch(`${url}/api/ops/guide/assignments/${itemId}/ops-status`, {
      method: "PATCH",
      cookies: guideCookies,
      body: { opsStatus: "completed" }
    });
    assert.equal(steal.status, 403);
  });
});

test("ops board counts unique departures and skips cancelled or no-guide-needed", { skip: !hasDb }, async (t) => {
    const { pool, url, suffix, guideEmail, walking, login, adminEmail } = await setupReservationsIntegration(t);
    const adminCookies = await login(adminEmail);
    const today = ymdInOpsTz();
    const tomorrow = addYmd(today, 1);
    const start = new Date(`${today}T23:30:00-03:00`).toISOString();
    const later = new Date(`${today}T18:00:00-03:00`).toISOString();
    const boardUrl = `${url}/api/ops/catalog/board?date=${today}`;
    const before = await jsonFetch(boardUrl, { cookies: adminCookies });
    assert.equal(before.status, 200);
    const guide = await pool.query(`INSERT INTO ops.guides (display_name) VALUES ($1) RETURNING id`, [`Board ${suffix}`]);
    const provider = await pool.query(`INSERT INTO ops.providers (name) VALUES ($1) RETURNING id`, [`Board ${suffix}`]);
    const create = (item) => jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: { channelCode: "web", items: [{
        activityId: walking.rows[0].id,
        adultCount: 1,
        unitAmount: "10.00",
        pricingKind: "per_person",
        ...item
      }] }
    });
    const sharedBody = {
      language: "es",
      requestedStart: start,
      guideAssignment: guide.rows[0].id
    };
    const a = await create(sharedBody);
    const b = await create(sharedBody);
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    const sharedSlot = a.data.reservation.items[0].departureId;
    assert.ok(sharedSlot);
    assert.equal(sharedSlot, b.data.reservation.items[0].departureId);
    for (const { data: { reservation } } of [a, b]) {
      const completed = await jsonFetch(`${url}/api/ops/reservations/${reservation.id}/items/${reservation.items[0].id}/ops-status`, {
        method: "PATCH", cookies: adminCookies, body: { opsStatus: "completed" }
      });
      assert.equal(completed.status, 200);
    }
    const none = await create({ language: "en", requestedDate: today, adultCount: 2, guideAssignment: "none" });
    const pending = await create({ requestedStart: later });
    const external = await create({ language: "pt", requestedStart: later, guideAssignment: `provider:${provider.rows[0].id}` });
    const nextDay = await create({ requestedDate: tomorrow });
    const doomed = await create({ requestedStart: later, adultCount: 4 });
    assert.equal(none.status, 201);
    assert.equal(pending.status, 201);
    assert.equal(external.status, 201);
    assert.equal(nextDay.status, 201);
    assert.equal(doomed.status, 201);
    const cancellation = await jsonFetch(`${url}/api/ops/reservations/${doomed.data.reservation.id}/cancel`, {
      method: "POST",
      cookies: adminCookies,
      body: {}
    });
    assert.equal(cancellation.status, 200);
    const board = await jsonFetch(boardUrl, { cookies: adminCookies });
    assert.equal(board.status, 200);
    assert.equal(board.data.timezone, "America/Montevideo");
    assert.deepEqual(board.data.kpis, {
      experiencesToday: before.data.kpis.experiencesToday + 4,
      passengersToday: before.data.kpis.passengersToday + 6,
      completedToday: before.data.kpis.completedToday + 1,
      withoutResponsibleToday: before.data.kpis.withoutResponsibleToday + 1
    });
    const sharedRows = board.data.todayItems.filter((item) => item.slotKey === sharedSlot);
    assert.equal(sharedRows.length, 1);
    assert.equal(sharedRows[0].reservations.length, 2);
    assert.equal(sharedRows[0].passengerCount, 2);
    assert.equal(sharedRows[0].localTime, "23:30");
    const noneRow = board.data.todayItems.find((item) => item.itemId === none.data.reservation.items[0].id);
    assert.equal(noneRow.localTime, null);
    assert.equal(noneRow.needsResponsible, false);
    assert.equal(noneRow.responsibleLabel, "No requiere responsable");
    assert.equal(board.data.tomorrow.date, tomorrow);
    assert.equal(board.data.tomorrow.experiences, before.data.tomorrow.experiences + 1);
    const agenda = await jsonFetch(`${url}/api/ops/catalog/agenda?from=${today}&to=${today}`, { cookies: adminCookies });
    assert.equal(agenda.status, 200);
    assert.equal(agenda.data.activities.find((item) => item.itemId === doomed.data.reservation.items[0].id).opsStatus, "cancelled");
    assert.ok(agenda.data.activities.every((item) => item.requestedDate === today));
    const invalid = await jsonFetch(`${url}/api/ops/catalog/board?date=2026-02-31`, { cookies: adminCookies });
    assert.equal(invalid.status, 400);
    const guideDenied = await jsonFetch(boardUrl, { cookies: await login(guideEmail) });
    assert.equal(guideDenied.status, 403);
});
