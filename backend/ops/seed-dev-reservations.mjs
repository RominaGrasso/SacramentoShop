import { loadBackendEnv } from "../load-env.js";
import { applyOpsMigrations } from "./migrate.js";
import { createOpsPool } from "./db.js";
import { assertDevSeedAllowed } from "./dev-seed-guard.js";
import { normalizeEmail } from "./passwords.js";
import {
  createReservation,
  linkItemToDeparture,
  updateItem,
  cancelReservation
} from "./reservation-service.js";
import { DEFAULT_OPS_NOTICES, PUBLIC_ACTIVITY_CATALOG } from "./public-activity-catalog.js";

loadBackendEnv();
assertDevSeedAllowed();

await applyOpsMigrations();
const pool = createOpsPool(process.env.DATABASE_URL);
if (!pool) {
  console.error("[ops-seed-reservations] DATABASE_URL missing");
  process.exit(1);
}

const client = await pool.connect();
const actorEmail = normalizeEmail(process.env.OPS_BOOTSTRAP_EMAIL);
try {
  await client.query("BEGIN");
  const admin = await client.query(`SELECT id, email, role FROM ops.users WHERE email = $1`, [actorEmail]);
  if (!admin.rows[0]) throw new Error("seed admin missing — run npm run ops:seed-dev first");
  const actor = admin.rows[0];

  const upsertActivity = async (row) => {
    const result = await client.query(
      `INSERT INTO ops.activities (slug, name, operation_kind, default_duration_minutes, default_capacity, is_active, is_public_catalog, pricing_kind, default_currency)
       VALUES ($1,$2,$3,$4,$5,true,$6,$7,$8)
       ON CONFLICT (slug) DO UPDATE SET
         name = EXCLUDED.name,
         operation_kind = EXCLUDED.operation_kind,
         default_duration_minutes = EXCLUDED.default_duration_minutes,
         default_capacity = EXCLUDED.default_capacity,
         is_public_catalog = EXCLUDED.is_public_catalog,
         pricing_kind = EXCLUDED.pricing_kind,
         updated_at = now()
       RETURNING *`,
      [
        row.slug,
        row.name,
        row.kind,
        row.duration,
        row.capacity,
        row.publicCatalog,
        row.pricingKind,
        row.currency || "USD"
      ]
    );
    return result.rows[0];
  };

  for (const row of PUBLIC_ACTIVITY_CATALOG) {
    await upsertActivity({
      slug: row.slug,
      name: row.name,
      kind: row.kind,
      duration: row.duration,
      capacity: row.kind === "private" ? 4 : 8,
      publicCatalog: true,
      pricingKind: row.pricingKind
    });
  }
  const walking = await upsertActivity({
    slug: "walking-tour",
    name: "Tour a pie guiado — Barrio Histórico",
    kind: "regular",
    duration: 120,
    capacity: 8,
    publicCatalog: true,
    pricingKind: "per_person"
  });
  const golf = await upsertActivity({
    slug: "golf-cart-city-tour",
    name: "City Tour privado en carrito de golf",
    kind: "private",
    duration: 150,
    capacity: 4,
    publicCatalog: true,
    pricingKind: "fixed"
  });
  const bodega = await upsertActivity({
    slug: "bodega-boutique",
    name: "Bodega familiar: visita guiada",
    kind: "provider_managed",
    duration: 180,
    capacity: 12,
    publicCatalog: true,
    pricingKind: "per_person"
  });
  const cabalgata = await upsertActivity({
    slug: "cabalgata",
    name: "Cabalgata",
    kind: "provider_managed",
    duration: 120,
    capacity: 6,
    publicCatalog: true,
    pricingKind: "per_person"
  });
  const kayakProvider = await upsertActivity({
    slug: "kayak-provider",
    name: "Kayak (proveedor externo)",
    kind: "provider_managed",
    duration: 90,
    capacity: 10,
    publicCatalog: false,
    pricingKind: "per_person"
  });
  await upsertActivity({
    slug: "special-transfer",
    name: "Traslado especial (no publicado)",
    kind: "private",
    duration: 40,
    capacity: 8,
    publicCatalog: false,
    pricingKind: "fixed"
  });
  for (const notice of DEFAULT_OPS_NOTICES) {
    const act = await client.query(`SELECT id FROM ops.activities WHERE slug = $1`, [notice.slug]);
    if (!act.rows[0]) continue;
    const existing = await client.query(
      `SELECT id FROM ops.activity_ops_notices WHERE activity_id = $1 AND is_active = true LIMIT 1`,
      [act.rows[0].id]
    );
    if (existing.rows[0]) {
      await client.query(`UPDATE ops.activity_ops_notices SET message = $2, updated_at = now() WHERE id = $1`, [
        existing.rows[0].id,
        notice.message
      ]);
    } else {
      await client.query(`INSERT INTO ops.activity_ops_notices (activity_id, message, is_active) VALUES ($1, $2, true)`, [
        act.rows[0].id,
        notice.message
      ]);
    }
  }
  const providerNames = ["Cabalgatas Las Liebres", "Kayak Colonia", "Bodega boutique", "Sunset Boat Colonia"];
  for (const name of providerNames) {
    const found = await client.query(`SELECT id FROM ops.providers WHERE name = $1 LIMIT 1`, [name]);
    if (!found.rows[0]) {
      await client.query(`INSERT INTO ops.providers (name, is_active) VALUES ($1, true)`, [name]);
    }
  }

  for (const name of ["Adrián", "Nela", "Selena", "Carlos"]) {
    const found = await client.query(`SELECT id FROM ops.guides WHERE display_name = $1 OR display_name LIKE $2 LIMIT 1`, [
      name,
      `${name} %`
    ]);
    if (found.rows[0]) {
      await client.query(`UPDATE ops.guides SET display_name = $2, is_active = true, updated_at = now() WHERE id = $1`, [
        found.rows[0].id,
        name
      ]);
    } else {
      await client.query(`INSERT INTO ops.guides (display_name, is_active) VALUES ($1, true)`, [name]);
    }
  }

  const already = await client.query(
    `SELECT 1 FROM ops.reservations WHERE external_code = 'GYG-FAKE-1001' LIMIT 1`
  );
  if (already.rows[0]) {
    await client.query("COMMIT");
    console.log("[ops-seed-reservations] catalog updated, fictitious reservations already present");
  } else {

  const existingProvider = await client.query(`SELECT id FROM ops.providers WHERE name = 'Kayak Colonia Ficticio'`);
  let providerId = existingProvider.rows[0]?.id;
  if (!providerId) {
    const provider = await client.query(
      `INSERT INTO ops.providers (name, is_active, notes)
       VALUES ('Kayak Colonia Ficticio', true, 'Proveedor de prueba — no real')
       RETURNING id`
    );
    providerId = provider.rows[0].id;
  }

  const start = new Date();
  start.setUTCDate(start.getUTCDate() + 10);
  start.setUTCHours(14, 0, 0, 0);
  const walkingStart = start.toISOString();

  const webWalk = await createReservation(client, actor, {
    channelCode: "web",
    bookingStatus: "confirmed",
    paymentOpsStatus: "paid",
    currency: "USD",
    collectedAmount: "70.00",
    customer: { firstName: "Ana", lastName: "Pérez", email: "ana.perez.fake@example.test", country: "AR" },
    items: [
      {
        activityId: walking.id,
        language: "es",
        requestedStart: walkingStart,
        requestedStartIsTentative: false,
        adultCount: 2,
        childCount: 0,
        pricingKind: "per_person",
        unitAmount: "35.00",
        meetingPoint: "Portón de Campo"
      }
    ]
  });
  const gygWalk = await createReservation(client, actor, {
    channelCode: "getyourguide",
    externalCode: "GYG-FAKE-1001",
    bookingStatus: "confirmed",
    paymentOpsStatus: "paid",
    currency: "USD",
    collectedAmount: "105.00",
    customer: { firstName: "John", lastName: "Smith", email: "john.smith.fake@example.test", country: "US" },
    items: [
      {
        activityId: walking.id,
        language: "es",
        requestedStart: walkingStart,
        requestedStartIsTentative: false,
        adultCount: 3,
        pricingKind: "per_person",
        unitAmount: "35.00"
      }
    ]
  });
  const dep = await client.query(
    `INSERT INTO ops.departures (activity_id, language, starts_at, starts_at_is_tentative, duration_minutes, meeting_point, capacity, status, currency)
     VALUES ($1, 'es', $2, false, 120, 'Portón de Campo', 8, 'confirmed', 'USD')
     RETURNING id`,
    [walking.id, walkingStart]
  );
  await linkItemToDeparture(client, actor, webWalk.reservation.id, webWalk.items[0].id, { departureId: dep.rows[0].id });
  await linkItemToDeparture(client, actor, gygWalk.reservation.id, gygWalk.items[0].id, { departureId: dep.rows[0].id });

  await createReservation(client, actor, {
    channelCode: "whatsapp",
    bookingStatus: "confirmed",
    paymentOpsStatus: "deposit",
    currency: "USD",
    collectedAmount: "80.00",
    customer: { firstName: "Lucía", lastName: "Gómez", phone: "+59890000001", country: "UY" },
    items: [
      {
        activityId: golf.id,
        language: "es",
        requestedStart: new Date(start.getTime() + 86400000).toISOString(),
        adultCount: 3,
        pricingKind: "fixed",
        unitAmount: "160.00",
        pickupPoint: "Hotel ficticio Centro"
      }
    ]
  });

  const comboStart = new Date(start.getTime() + 2 * 86400000);
  const combo = await createReservation(client, actor, {
    channelCode: "agency",
    bookingStatus: "confirmed",
    paymentOpsStatus: "unpaid",
    currency: "USD",
    customer: { firstName: "Marcos", lastName: "Silva", email: "marcos.silva.fake@example.test", country: "BR" },
    items: [
      {
        activityId: bodega.id,
        language: "es",
        requestedStart: comboStart.toISOString(),
        adultCount: 2,
        pricingKind: "per_person",
        unitAmount: "90.00"
      },
      {
        activityId: cabalgata.id,
        language: "es",
        requestedStart: new Date(comboStart.getTime() + 4 * 3600000).toISOString(),
        adultCount: 2,
        pricingKind: "per_person",
        unitAmount: "55.00"
      },
      {
        activityId: walking.id,
        language: "es",
        requestedStart: new Date(comboStart.getTime() + 86400000).toISOString(),
        adultCount: 2,
        childCount: 1,
        pricingKind: "per_person",
        unitAmount: "35.00"
      }
    ]
  });
  await updateItem(client, actor, combo.reservation.id, combo.items[2].id, {
    requestedStart: new Date(comboStart.getTime() + 28 * 3600000).toISOString(),
    requestedStartIsTentative: false,
    adultCount: 2,
    childCount: 1,
    pricingKind: "per_person",
    unitAmount: "35.00",
    activityId: walking.id
  });

  await createReservation(client, actor, {
    channelCode: "email",
    bookingStatus: "draft",
    paymentOpsStatus: "unpaid",
    customer: { firstName: "Sofía", lastName: "López" },
    items: [
      {
        activityId: walking.id,
        language: "en",
        tentativeRangeStart: "2026-12-20",
        tentativeRangeEnd: "2026-12-22",
        requestedStartIsTentative: true
      }
    ]
  });

  await createReservation(client, actor, {
    channelCode: "web",
    bookingStatus: "pending_confirmation",
    paymentOpsStatus: "unpaid",
    customer: { firstName: "Pedro", lastName: "Núñez", email: "pedro.nunez.fake@example.test", country: "CL" },
    items: [
      {
        activityId: golf.id,
        language: "es",
        requestedStart: new Date(start.getTime() + 5 * 86400000).toISOString(),
        adultCount: 2,
        pricingKind: "fixed",
        unitAmount: "160.00"
      }
    ]
  });

  const cancelled = await createReservation(client, actor, {
    channelCode: "buquebus",
    externalCode: "BB-FAKE-77",
    bookingStatus: "confirmed",
    paymentOpsStatus: "refunded",
    collectedAmount: "0.00",
    customer: { firstName: "Elena", lastName: "Ruiz", country: "ES" },
    items: [
      {
        activityId: walking.id,
        language: "es",
        requestedStart: new Date(start.getTime() + 8 * 86400000).toISOString(),
        adultCount: 2,
        pricingKind: "per_person",
        unitAmount: "35.00"
      }
    ]
  });
  await cancelReservation(client, actor, cancelled.reservation.id);

  await createReservation(client, actor, {
    channelCode: "getyourguide",
    externalCode: "GYG-FAKE-DUPLICATE",
    bookingStatus: "confirmed",
    paymentOpsStatus: "paid",
    collectedAmount: "70.00",
    customer: { firstName: "Nora", lastName: "Vidal", country: "UY" },
    items: [
      {
        activityId: walking.id,
        language: "es",
        requestedStart: walkingStart,
        adultCount: 2,
        pricingKind: "per_person",
        unitAmount: "35.00"
      }
    ]
  });

  const kayak = await createReservation(client, actor, {
    channelCode: "web",
    bookingStatus: "confirmed",
    paymentOpsStatus: "paid",
    collectedAmount: "80.00",
    customer: { firstName: "Tomás", lastName: "Ferrari", country: "IT" },
    items: [
      {
        activityId: kayakProvider.id,
        language: "es",
        requestedStart: new Date(start.getTime() + 3 * 86400000).toISOString(),
        adultCount: 2,
        pricingKind: "per_person",
        unitAmount: "40.00"
      }
    ]
  });
  await linkItemToDeparture(client, actor, kayak.reservation.id, kayak.items[0].id, {
    create: { capacity: 10, providerId, providerCost: "50.00" }
  });

  await client.query("COMMIT");
  console.log("[ops-seed-reservations] ready", {
    walkingShared: dep.rows[0].id,
    combo: combo.reservation.public_code,
    duplicateCode: "GYG-FAKE-DUPLICATE"
  });
  }
} catch (err) {
  await client.query("ROLLBACK");
  console.error("[ops-seed-reservations]", err.message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
