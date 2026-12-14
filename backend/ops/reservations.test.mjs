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
import { addMoney, parseMoney, parseNonNegativeMoney, toCents } from "./money.js";
import { assertTransition } from "./reservation-states.js";
import { DEFAULT_OPS_NOTICES, PUBLIC_ACTIVITY_CATALOG, publicExperienceUrlEs } from "./public-activity-catalog.js";
import { addYmd, derivedOpsStatus, ymdInOpsTz } from "./reservation-service.js";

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

test("phase 4 UAT: profiles, canonical activities, access and historical costs", { skip: !hasDb }, async (t) => {
  const { pool, url, financeEmail, guideEmail, walking, login, adminEmail } = await setupReservationsIntegration(t);
  const admin = await login(adminEmail);
  const finance = await login(financeEmail);
  const call = (path, method = "GET", body, cookies = admin) =>
    jsonFetch(`${url}/api/ops${path}`, { method, body, cookies });
  const activityId = walking.rows[0].id;
  const rate = (amount, unit, currency = "USD") => ({ activityId, unit, amount, currency });
  const guide = (await call("/people/guides", "POST", {
    firstName: "Guiador", languages: ["es"], activityIds: [activityId], rates: [rate(70, "activity")]
  })).data.item;
  const nextGuide = (await call("/people/guides", "POST", {
    firstName: "Nuevo", languages: ["es"], activityIds: [activityId]
  })).data.item;
  await pool.query("UPDATE ops.guides SET user_id=(SELECT id FROM ops.users WHERE email=$2) WHERE id=$1", [guide.id, guideEmail]);
  const portal = await login(guideEmail);
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a41sAAAAASUVORK5CYII=";
  const logo = { contentType: "image/png", base64: png };
  const profile = await call("/people/providers", "POST", {
    name: "Proveedor UAT", address: "Calle 123", internalNotes: "Acuerdo interno", phone: "+598 99 123 456",
    logoUpload: logo, rates: [rate(1200, "passenger", "UYU")], activityIds: [activityId]
  });
  assert.equal(profile.status, 201);
  const provider = profile.data.item;
  const replacement = (await call("/people/providers", "POST", { name: "Proveedor nuevo" })).data.item;
  const providerPath = `/people/providers/${provider.id}`;
  assert.deepEqual((await call(providerPath)).data.item, provider);
  assert.equal(provider.address, "Calle 123");
  assert.equal(provider.internalNotes, "Acuerdo interno");
  assert.equal(provider.hasUploadedLogo, true);
  assert.equal(provider.rates[0].amount, "1200.00");
  assert.equal((await call(providerPath, "PATCH", { logoUpload: { ...logo, contentType: "image/jpeg" } })).status, 400);
  assert.equal((await call(providerPath, "PATCH", { logoUpload: { ...logo, base64: "A".repeat(700000) } })).status, 400);
  assert.equal((await call(providerPath, "PATCH", { rates: [rate(20, "group")] })).status, 400);
  assert.equal((await call(providerPath, "PATCH", { rates: [rate(20, "service", "EUR")] })).status, 400);
  const imageURL = `${url}/api/ops${providerPath}/logo`;
  const fetchImage = (cookies) => fetch(imageURL, { headers: {
    Origin: ORIGIN, Cookie: Object.entries(cookies).map(([key, value]) => `${key}=${value}`).join("; ")
  } });
  const image = await fetchImage(admin);
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.equal(Buffer.from(await image.arrayBuffer()).toString("base64"), png);
  assert.equal((await fetchImage(portal)).status, 403);

  const at = (hours) => new Date(Date.now() + hours * 3600000).toISOString();
  const future = at(240);
  const create = async (item, reservation = {}) => {
    const result = await call("/reservations", "POST", { channelCode: "web", ...reservation, items: [{
      activityId, language: "es", requestedStart: future, durationMinutes: 45, adultCount: 2,
      unitAmount: "9.50", pricingKind: "per_person", ...item
    }] });
    assert.equal(result.status, 201, JSON.stringify(result.data));
    return result.data.reservation;
  };
  const a = await create(
    { guideAssignment: guide.id, departureCost: { amount: "70", currency: "USD" } },
    { customer: { firstName: "Cliente", lastName: "Privado", phone: "+59899123456", email: "cliente.privado@example.test" } }
  );
  const departureId = a.items[0].departureId;
  const b = await create({
    guideAssignment: guide.id, adultCount: 3,
    departureChoice: { mode: "join", departureId }
  });
  assert.equal(departureId, b.items[0].departureId);
  // This is the existing complementary relation used by departure creation.
  await pool.query("INSERT INTO ops.departure_providers (departure_id,provider_id) VALUES ($1,$2)", [departureId, provider.id]);
  const primary = await create({ guideAssignment: `provider:${provider.id}`, requestedStart: at(288),
    departureCost: { amount: "1300", currency: "UYU" } });
  const both = await create({ guideAssignment: `provider:${provider.id}`, requestedStart: at(336) });
  await pool.query("UPDATE ops.departure_providers SET is_complementary=true WHERE departure_id=$1 AND provider_id=$2", [
    both.items[0].departureId, provider.id
  ]);
  const past = await create({ guideAssignment: guide.id, requestedStart: at(-51), opsStatus: "confirmed" });
  const done = await create({ guideAssignment: guide.id, requestedStart: at(-77), opsStatus: "completed" });
  const activities = (kind, id, query = "", cookies = admin) => call(`/people/${kind}/${id}/activities${query}`, "GET", undefined, cookies);
  const upcoming = (await activities("guides", guide.id)).data;
  assert.deepEqual(upcoming.summary, { upcoming: 1, completed: 1, upcomingPassengers: 5, pendingReview: 1 });
  assert.equal(upcoming.items[0].passengerCount, 5);
  assert.deepEqual(new Set(upcoming.items[0].reservations.map((r) => r.reservationId)), new Set([a.id, b.id]));
  assert.equal((await activities("guides", guide.id, "?period=past&status=pending_review")).data.items[0].departureId, past.items[0].departureId);
  assert.equal((await activities("guides", guide.id, "?period=past&status=completed")).data.items[0].departureId, done.items[0].departureId);
  assert.equal((await activities("guides", guide.id, "?from=2027-02-31")).status, 400);
  assert.equal((await activities("guides", nextGuide.id, "", portal)).status, 403);
  assert.equal((await activities("providers", provider.id, "", finance)).status, 403);
  assert.equal((await call(`/reservations/${a.id}`, "GET", undefined, portal)).status, 403);
  const adminReservation = (await call(`/reservations/${a.id}`)).data.reservation;
  assert.equal(adminReservation.customer.phone, "+59899123456");
  assert.equal(adminReservation.customer.email, "cliente.privado@example.test");
  const forbiddenGuideKeys = new Set([
    "phone", "email", "channelCode", "channelName", "channelLabel", "unitAmount", "saleAmount",
    "costAmount", "departureCost", "paymentOpsStatus", "collectedAmount", "balanceDue", "commissionAmount"
  ]);
  const assertGuideProjection = (value) => {
    if (Array.isArray(value)) return value.forEach(assertGuideProjection);
    if (!value || typeof value !== "object") return;
    for (const [key, nested] of Object.entries(value)) {
      assert.equal(forbiddenGuideKeys.has(key), false, `guide response exposed ${key}`);
      assertGuideProjection(nested);
    }
  };
  const guideAssignments = (await call("/guide/assignments", "GET", undefined, portal)).data;
  const namedAssignment = guideAssignments.items.find((item) => item.customerFirstName === "Cliente");
  assert.ok(namedAssignment, JSON.stringify(guideAssignments.items.map((item) => item.customerFirstName)));
  assert.equal(namedAssignment.customerLastName, "Privado");
  assertGuideProjection(guideAssignments);
  const self = (await call(`/guide/activities?guideId=${nextGuide.id}`, "GET", undefined, portal)).data.items;
  assert.equal(self[0].departureId, departureId);
  assert.equal(self[0].reservations, undefined);
  assert.equal(self[0].departureCost, undefined);
  assert.deepEqual(self[0].customers, ["Cliente Privado"]);
  assertGuideProjection(self);
  const assignedProvider = (await activities("providers", provider.id)).data;
  assert.equal(assignedProvider.summary.upcoming, 3);
  assert.equal(assignedProvider.summary.upcomingPassengers, 9);
  assert.equal(assignedProvider.items.find((item) => item.departureId === departureId).reservations.length, 2);
  assert.equal(assignedProvider.items.filter((item) => item.departureId === both.items[0].departureId).length, 1);
  assert.equal((await call(`/people/guides/${guide.id}`, "PATCH", { rates: [rate(95, "activity")] })).status, 200);
  assert.equal((await call(providerPath, "PATCH", { rates: [rate(1500, "service", "UYU")] })).data.item.rates[0].amount, "1500.00");
  assert.equal((await call(`/reservations/${primary.id}`)).data.reservation.items[0].departureCost.amount, "1300.00");
  const unchanged = (await call(`/reservations/${a.id}`)).data.reservation;
  assert.equal(unchanged.items[0].departureCost.amount, "70.00");
  assert.equal(unchanged.items[0].saleAmount, "19.00");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM ops.departure_assignments WHERE departure_id=$1 AND fee_amount IS NOT NULL", [departureId])).rows[0].n, 1);
  const patchAssignment = (reservation, owner, extra) => call(`/reservations/${reservation.id}/items/${reservation.items[0].id}`, "PATCH", {
    version: reservation.items[0].version, guideAssignment: owner, ...extra
  });
  assert.equal((await patchAssignment(b, nextGuide.id)).status, 409);
  assert.equal((await patchAssignment(b, nextGuide.id, { confirmSharedGuide: true })).status, 200);
  assert.equal((await activities("guides", guide.id)).data.items.length, 0);
  assert.equal((await activities("guides", nextGuide.id)).data.items[0].passengerCount, 5);
  assert.equal((await call("/guide/activities", "GET", undefined, portal)).data.items.length, 0);
  assert.equal((await patchAssignment(primary, `provider:${replacement.id}`)).status, 200);
  assert.equal((await activities("providers", provider.id)).data.items.length, 2);
  assert.equal((await activities("providers", replacement.id)).data.items[0].departureId, primary.items[0].departureId);
  assert.equal((await call(providerPath, "PATCH", { logoPath: null })).data.item.hasUploadedLogo, false);
});

async function setupReservationsIntegration(t) {
  await applyOpsMigrations();
  const pool = getOpsPool();
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "1mb" }));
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
    `INSERT INTO ops.activities (slug, name, operation_kind, default_capacity, default_duration_minutes, pricing_kind, is_public_catalog)
     VALUES ($1, 'Walking fake', 'regular', 8, 90, 'per_person', true)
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

  async function qualifyGuide(guideId, activityId, languages = ["es"]) {
    await pool.query(`UPDATE ops.guides SET languages = $2::text[] WHERE id = $1`, [guideId, languages]);
    await pool.query(
      `INSERT INTO ops.guide_activities (guide_id, activity_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
      [guideId, activityId]
    );
  }

  return { pool, url, suffix, financeEmail, guideEmail, walking, login, adminEmail, qualifyGuide };
}

test("reservations integration (postgres)", { skip: !hasDb }, async (t) => {
  const { pool, url, suffix, financeEmail, guideEmail, walking, login, adminEmail, qualifyGuide } = await setupReservationsIntegration(t);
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

  await t.test("naive date and time persist as America/Montevideo instants", async () => {
    const created = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: {
        channelCode: "web",
        customer: { firstName: "Hora", lastName: "Uruguay" },
        items: [{
          activityId: walking.rows[0].id,
          language: "es",
          requestedDate: "2026-12-20",
          requestedTime: "11:00",
          adultCount: 1,
          unitAmount: "10.00",
          pricingKind: "per_person"
        }]
      }
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const saved = await pool.query(
      `SELECT i.requested_start, i.requested_date, i.requested_time, i.duration_minutes,
              (i.requested_start AT TIME ZONE 'America/Montevideo')::text AS local_start,
              d.starts_at
       FROM ops.reservation_items i
       LEFT JOIN ops.departures d ON d.id = i.departure_id
       WHERE i.reservation_id = $1`,
      [created.data.reservation.id]
    );
    assert.equal(new Date(saved.rows[0].requested_start).toISOString(), "2026-12-20T14:00:00.000Z");
    const requestedDate = saved.rows[0].requested_date instanceof Date
      ? saved.rows[0].requested_date.toISOString().slice(0, 10)
      : String(saved.rows[0].requested_date).slice(0, 10);
    assert.equal(requestedDate, "2026-12-20");
    assert.equal(String(saved.rows[0].requested_time).slice(0, 5), "11:00");
    assert.match(String(saved.rows[0].local_start), /^2026-12-20 11:00/);
    assert.equal(created.data.reservation.items[0].requestedDate, "2026-12-20");
    assert.equal(created.data.reservation.items[0].requestedTime, "11:00");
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

  await t.test("compatible departures require an explicit, transactionally revalidated choice", async () => {
    const catalogWalking = await pool.query(
      `INSERT INTO ops.activities (slug, name, operation_kind, default_capacity, default_duration_minutes, pricing_kind, is_public_catalog)
       VALUES ('walking-tour', 'Tour a pie guiado — Barrio Histórico', 'regular', 2, 120, 'per_person', true)
       ON CONFLICT (slug) DO UPDATE SET
         operation_kind = EXCLUDED.operation_kind,
         default_capacity = EXCLUDED.default_capacity,
         default_duration_minutes = EXCLUDED.default_duration_minutes
       RETURNING id`
    );
    const walkingId = catalogWalking.rows[0].id;
    const guide = await pool.query(
      `INSERT INTO ops.guides (display_name, is_active) VALUES ($1, true) RETURNING id`,
      [`Compatible ${suffix}`]
    );
    const alternateGuide = await pool.query(
      `INSERT INTO ops.guides (display_name, languages, is_active) VALUES ($1, ARRAY['es'], true) RETURNING id`,
      [`Alternativo ${suffix}`]
    );
    await pool.query(`UPDATE ops.guides SET languages=ARRAY['es'] WHERE id=$1`, [guide.rows[0].id]);
    await pool.query(
      `INSERT INTO ops.guide_activities (guide_id, activity_id) VALUES ($1,$3),($2,$3)`,
      [guide.rows[0].id, alternateGuide.rows[0].id, walkingId]
    );
    const start = new Date(Date.now() + 8 * 86400000).toISOString().replace(/\.\d{3}Z$/, ".000Z");
    const item = (extra = {}) => ({
      activityId: walkingId, language: "es", requestedStart: start,
      adultCount: 1, unitAmount: "10.00", pricingKind: "per_person",
      guideAssignment: guide.rows[0].id, ...extra
    });
    const create = (channelCode, entry, cookies = adminCookies) => jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST", cookies, body: { channelCode, items: [entry] }
    });
    const first = await create("web", item({ departureCost: { amount: "50", currency: "USD" } }));
    assert.equal(first.status, 201);
    const departureId = first.data.reservation.items[0].departureId;

    const suggestions = await jsonFetch(`${url}/api/ops/reservations/compatible-departures`, {
      method: "POST", cookies: adminCookies, body: {
        channelCode: "getyourguide", items: [item({ guideAssignment: alternateGuide.rows[0].id })]
      }
    });
    assert.equal(suggestions.status, 200);
    assert.equal(suggestions.data.matches[0].candidates[0].departureId, departureId);
    assert.equal(suggestions.data.matches[0].candidates[0].totalPassengers, 2);
    const viatorSuggestions = await jsonFetch(`${url}/api/ops/reservations/compatible-departures`, {
      method: "POST", cookies: adminCookies, body: { channelCode: "viator", items: [item()] }
    });
    assert.deepEqual(viatorSuggestions.data.matches, []);
    const rejectedViatorJoin = await create("viator", item({ departureChoice: { mode: "join", departureId } }));
    assert.equal(rejectedViatorJoin.status, 409);
    const viatorPrivate = await create("viator", item({
      requestedStart: new Date(Date.parse(start) + 2 * 3600000).toISOString(),
      departureChoice: { mode: "independent" }
    }));
    assert.equal(viatorPrivate.status, 201);
    assert.equal(viatorPrivate.data.reservation.items[0].operationKind, "private");

    const independent = await create("getyourguide", item({
      requestedStart: new Date(Date.parse(start) + 3 * 3600000).toISOString(),
      departureChoice: { mode: "independent" },
      confirmGuideWarnings: true
    }));
    assert.equal(independent.status, 201);
    assert.notEqual(independent.data.reservation.items[0].departureId, departureId);

    const joined = await create("getyourguide", item({
      guideAssignment: alternateGuide.rows[0].id,
      departureChoice: { mode: "join", departureId },
      departureCost: { amount: "999", currency: "USD" }
    }));
    assert.equal(joined.status, 201, JSON.stringify(joined.data));
    assert.equal(joined.data.reservation.items[0].departureId, departureId);
    assert.equal(joined.data.reservation.items[0].assignedGuideId, guide.rows[0].id);
    const grouped = await pool.query(
      `SELECT count(DISTINCT r.id)::int AS reservations,
              count(DISTINCT r.channel_id)::int AS channels,
              sum(COALESCE(i.adult_count,0)+COALESCE(i.child_count,0))::int AS passengers
       FROM ops.reservation_items i JOIN ops.reservations r ON r.id=i.reservation_id
       WHERE i.departure_id=$1 AND i.cancelled_at IS NULL`,
      [departureId]
    );
    assert.deepEqual(grouped.rows[0], { reservations: 2, channels: 2, passengers: 2 });
    assert.equal((await pool.query(
      `SELECT count(*)::int AS count FROM ops.departure_assignments
       WHERE departure_id=$1 AND superseded_at IS NULL AND fee_amount IS NOT NULL`,
      [departureId]
    )).rows[0].count, 1);

    const privateActivity = await pool.query(
      `INSERT INTO ops.activities (slug,name,operation_kind,default_capacity,pricing_kind,is_active)
       VALUES ($1,'Privada compatible','private',8,'per_person',true) RETURNING id`,
      [`private-compatible-${suffix}`]
    );
    const privateReservation = await create("web", item({
      activityId: privateActivity.rows[0].id,
      requestedStart: new Date(Date.parse(start) + 5 * 3600000).toISOString(),
      departureChoice: { mode: "independent" },
      guideAssignment: "pending"
    }));
    assert.equal(privateReservation.status, 201);
    const excluded = await jsonFetch(`${url}/api/ops/reservations/compatible-departures`, {
      method: "POST", cookies: adminCookies, body: { channelCode: "web", items: [
        item({ activityId: privateActivity.rows[0].id }),
        item({ language: "en" }),
        item({ requestedStart: new Date(Date.parse(start) + 3600000).toISOString() })
      ] }
    });
    assert.deepEqual(excluded.data.matches, []);

    const raceStart = new Date(Date.parse(start) + 86400000).toISOString();
    const raceBase = await create("web", item({ requestedStart: raceStart }));
    const raceDeparture = raceBase.data.reservation.items[0].departureId;
    const raceChoice = item({
      requestedStart: raceStart,
      departureChoice: { mode: "join", departureId: raceDeparture }
    });
    const race = await Promise.all([
      create("web", raceChoice, adminCookies),
      create("buquebus", raceChoice, peerCookies)
    ]);
    assert.deepEqual(race.map((response) => response.status).sort(), [201, 409]);
    assert.ok(race.find((response) => response.status === 409).data.code === "DEPARTURE_NO_LONGER_COMPATIBLE");
  });

  await t.test("guide conflicts use full intervals, exclude the same departure and allow consecutive work", async () => {
    const { rows: [guide] } = await pool.query(
      `INSERT INTO ops.guides (display_name, languages, is_active) VALUES ($1, ARRAY['es'], true) RETURNING id`,
      [`Interval ${suffix}`]
    );
    await pool.query(
      `INSERT INTO ops.guide_activities (guide_id, activity_id) VALUES ($1,$2)`,
      [guide.id, walking.rows[0].id]
    );
    const startsAt = new Date(Date.now() + 12 * 86400000);
    const create = (offsetMinutes, extra = {}) => jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: {
        channelCode: "web",
        items: [{
          activityId: walking.rows[0].id,
          language: "es",
          requestedStart: new Date(startsAt.getTime() + offsetMinutes * 60000).toISOString(),
          durationMinutes: 90,
          adultCount: 1,
          guideAssignment: guide.id,
          departureChoice: { mode: "independent" },
          ...extra
        }]
      }
    });
    const first = await create(0);
    assert.equal(first.status, 201);
    const joinSameDeparture = await jsonFetch(`${url}/api/ops/reservations`, {
      method: "POST",
      cookies: adminCookies,
      body: {
        channelCode: "getyourguide",
        items: [{
          activityId: walking.rows[0].id,
          language: "es",
          requestedStart: startsAt.toISOString(),
          durationMinutes: 90,
          adultCount: 1,
          guideAssignment: guide.id,
          departureChoice: { mode: "join", departureId: first.data.reservation.items[0].departureId }
        }]
      }
    });
    assert.equal(joinSameDeparture.status, 201, JSON.stringify(joinSameDeparture.data));
    const overlap = await create(30);
    assert.equal(overlap.status, 409);
    assert.equal(overlap.data.code, "GUIDE_WARNINGS_CONFIRM");
    assert.match(overlap.data.warnings.join(" "), /Interval .*Walking fake.*–/);
    const confirmed = await create(30, { confirmGuideWarnings: true });
    assert.equal(confirmed.status, 201);
    const consecutive = await create(120);
    assert.equal(consecutive.status, 201);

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
    await qualifyGuide(g1.rows[0].id, walking.rows[0].id);
    await qualifyGuide(g2.rows[0].id, walking.rows[0].id);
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
            guideAssignment: g1.rows[0].id,
            departureChoice: { mode: "join", departureId: a.data.reservation.items[0].departureId }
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
    await qualifyGuide(g.rows[0].id, walking.rows[0].id, ["es", "en"]);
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
    await qualifyGuide(g.rows[0].id, night.rows[0].id);
    await qualifyGuide(other.rows[0].id, walking.rows[0].id);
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
    await qualifyGuide(g.rows[0].id, walking.rows[0].id);
    await qualifyGuide(next.rows[0].id, walking.rows[0].id);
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
    const { pool, url, suffix, guideEmail, walking, login, adminEmail, qualifyGuide } = await setupReservationsIntegration(t);
    const adminCookies = await login(adminEmail);
    const today = ymdInOpsTz();
    const tomorrow = addYmd(today, 1);
    const start = new Date(`${today}T23:30:00-03:00`).toISOString();
    const later = new Date(`${today}T18:00:00-03:00`).toISOString();
    const boardUrl = `${url}/api/ops/catalog/board?date=${today}`;
    const before = await jsonFetch(boardUrl, { cookies: adminCookies });
    assert.equal(before.status, 200);
    const guide = await pool.query(`INSERT INTO ops.guides (display_name) VALUES ($1) RETURNING id`, [`Board ${suffix}`]);
    await qualifyGuide(guide.rows[0].id, walking.rows[0].id);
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
    const b = await create({
      ...sharedBody,
      departureChoice: { mode: "join", departureId: a.data.reservation.items[0].departureId }
    });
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
