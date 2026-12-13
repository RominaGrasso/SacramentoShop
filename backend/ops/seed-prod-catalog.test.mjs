import assert from "node:assert/strict";
import test from "node:test";
import { applyOpsMigrations } from "./migrate.js";
import { getOpsPool } from "./db.js";
import { assertDevSeedAllowed, assertRealBootstrapEmail } from "./dev-seed-guard.js";
import {
  assertCatalogTarget,
  catalogActivityRows,
  planCatalogSeed,
  seedProdCatalog
} from "./prod-catalog.js";
import { EXCLUDED_PUBLIC_PAGES, PUBLIC_ACTIVITY_CATALOG } from "./public-activity-catalog.js";
import { useIsolatedOpsDatabase } from "./test-database.mjs";

const hasDb = useIsolatedOpsDatabase();

test("catalog rows match the 38 public experiences and exclude lodging", () => {
  const rows = catalogActivityRows();
  assert.equal(rows.length, 38);
  assert.equal(PUBLIC_ACTIVITY_CATALOG.length, 38);
  assert.equal(new Set(rows.map((row) => row.slug)).size, 38);
  for (const lodging of EXCLUDED_PUBLIC_PAGES) {
    assert.equal(
      rows.some((row) => row.slug === lodging.slug),
      false,
      lodging.slug
    );
  }
  const walking = rows.find((row) => row.slug === "walking-tour");
  assert.equal(walking.operationKind, "regular");
  assert.equal(walking.pricingKind, "per_person");
  assert.equal(walking.durationMinutes, 120);
  const privateTour = rows.find((row) => row.slug === "private-walking-tour");
  assert.equal(privateTour.operationKind, "private");
  assert.equal(privateTour.capacity, 4);
});

test("plan inserts missing slugs and does not overwrite existing operational rows", () => {
  const plan = planCatalogSeed([{ slug: "walking-tour", operation_kind: "private" }]);
  assert.equal(plan.skipped.length, 1);
  assert.equal(plan.skipped[0].slug, "walking-tour");
  assert.equal(plan.insert.length, 37);
  assert.equal(plan.insert.some((row) => row.slug === "walking-tour"), false);
});

test("catalog target rejects Neon development and requires explicit production flags", () => {
  const neonDev = "postgresql://u:p@ep-floral-firefly-arrbiovq.c-4.us-west-2.aws.neon.tech/neondb?sslmode=require";
  assert.throws(() => assertCatalogTarget(neonDev, {}), /OPS_PROD_CATALOG/);
  assert.throws(
    () =>
      assertCatalogTarget(neonDev, {
        OPS_PROD_CATALOG: "1",
        OPS_PRODUCTION_HOST: "ep-floral-firefly-arrbiovq.c-4.us-west-2.aws.neon.tech",
        NODE_ENV: "production"
      }),
    /development/
  );
  const neonProd = "postgresql://u:p@ep-prod-example.c-4.us-west-2.aws.neon.tech/neondb?sslmode=require";
  const ok = assertCatalogTarget(neonProd, {
    OPS_PROD_CATALOG: "1",
    OPS_PRODUCTION_HOST: "ep-prod-example.c-4.us-west-2.aws.neon.tech",
    NODE_ENV: "production"
  });
  assert.equal(ok.kind, "neon");
  const local = assertCatalogTarget("postgresql://romina@127.0.0.1:5432/ops_test_x?sslmode=disable", {
    NODE_ENV: "development"
  });
  assert.equal(local.kind, "local");
  assert.throws(
    () => assertCatalogTarget("postgresql://romina@127.0.0.1:5432/ops_test_x?sslmode=disable", { NODE_ENV: "production" }),
    /local/
  );
});

test("fictional seed scripts refuse production and production hosts", () => {
  assert.throws(
    () => assertDevSeedAllowed({ NODE_ENV: "production", OPS_DEV_SEED: "1", OPS_INVITE_MOCK: "1", DATABASE_URL: "postgresql://u:p@127.0.0.1/db" }),
    /production/
  );
  assert.throws(
    () =>
      assertDevSeedAllowed({
        OPS_DEV_SEED: "1",
        OPS_INVITE_MOCK: "1",
        DATABASE_URL: "postgresql://u:p@ep-prod.neon.tech/neondb",
        OPS_PRODUCTION_HOST: "ep-prod.neon.tech"
      }),
    /production/
  );
  assert.throws(() => assertRealBootstrapEmail("admin.dev@sacramentoshop.test"), /correo real/);
  assert.equal(assertRealBootstrapEmail("ops@sacraadventures.com"), "ops@sacraadventures.com");
});

test("isolated postgres applies catalog once and preserves existing duration", { skip: !hasDb }, async () => {
  await applyOpsMigrations();
  const pool = getOpsPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const dry = await seedProdCatalog(client, { apply: false });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.insert.length, 38);
    assert.equal(dry.applied, 0);
    const countBefore = await client.query("SELECT count(*)::int AS n FROM ops.activities");
    assert.equal(countBefore.rows[0].n, 0);

    const first = await seedProdCatalog(client, { apply: true });
    assert.equal(first.applied, 38);
    await client.query(
      `UPDATE ops.activities SET default_duration_minutes = 999, operation_kind = 'private' WHERE slug = 'walking-tour'`
    );
    const second = await seedProdCatalog(client, { apply: true });
    assert.equal(second.applied, 0);
    assert.equal(second.skipped.length, 38);
    const walking = await client.query(
      `SELECT default_duration_minutes, operation_kind, name FROM ops.activities WHERE slug = 'walking-tour'`
    );
    assert.equal(walking.rows[0].default_duration_minutes, 999);
    assert.equal(walking.rows[0].operation_kind, "private");
    const lodging = await client.query(
      `SELECT count(*)::int AS n FROM ops.activities WHERE slug = ANY($1::text[])`,
      [EXCLUDED_PUBLIC_PAGES.map((row) => row.slug)]
    );
    assert.equal(lodging.rows[0].n, 0);
    const people = await client.query(
      `SELECT
         (SELECT count(*)::int FROM ops.users) AS users,
         (SELECT count(*)::int FROM ops.guides) AS guides,
         (SELECT count(*)::int FROM ops.providers) AS providers,
         (SELECT count(*)::int FROM ops.reservations) AS reservations,
         (SELECT count(*)::int FROM ops.customers) AS customers`
    );
    assert.deepEqual(people.rows[0], { users: 0, guides: 0, providers: 0, reservations: 0, customers: 0 });
    await client.query("ROLLBACK");
  } finally {
    client.release();
  }
});
