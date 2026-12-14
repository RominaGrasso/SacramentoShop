import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { customerWriteModel, reservationItemWriteModel } from "./incomplete.js";
import { listMigrationFiles } from "./migrate.js";
import { redactConnectionString } from "./redact.js";
import { createOpsRouter } from "./router.js";
import { namesFromUserRow, splitPersonName } from "./person-name.js";

const DIR = path.dirname(fileURLToPath(import.meta.url));

test("redactConnectionString hides user and password", () => {
  const out = redactConnectionString(
    "postgresql://ops_user:super-secret@ep-example.neon.tech/neondb?sslmode=require"
  );
  assert.equal(out.includes("super-secret"), false);
  assert.equal(out.includes("ops_user"), false);
  assert.match(out, /\*\*\*/);
  assert.match(out, /neon\.tech/);
});

test("incomplete reservation items do not invent pax or datetimes", () => {
  const row = reservationItemWriteModel({});
  assert.equal(row.passenger_count, null);
  assert.equal(row.passenger_count_pending, true);
  assert.equal(row.requested_start, null);
  assert.equal(row.requested_start_is_tentative, true);
  assert.equal(row.language, null);
});

test("pending customer stays unidentified without a fabricated name", () => {
  const row = customerWriteModel({ email: "  ", phone: "" });
  assert.equal(row.identification_status, "pending");
  assert.equal(row.full_name, null);
  assert.equal(row.email, null);
});

test("migration 001 defines core ops tables and business rules", () => {
  const files = listMigrationFiles();
  assert.equal(files[0].id, "001_init");
  assert.ok(files.some((f) => f.id === "002_auth_sessions"));
  assert.ok(files.some((f) => f.id === "003_user_names"));
  assert.ok(files.some((f) => f.id === "004_reservations_ops"));
  assert.ok(files.some((f) => f.id === "005_collection_and_guides"));
  assert.ok(files.some((f) => f.id === "006_sales_channels_and_payee"));
  assert.ok(files.some((f) => f.id === "012_ops_notifications"));
  assert.ok(files.some((f) => f.id === "013_optional_channel"));
  assert.ok(files.some((f) => f.id === "015_import_original"));
  const sql003 = fs.readFileSync(path.join(DIR, "migrations", "003_user_names.sql"), "utf8");
  assert.match(sql003, /first_name/);
  assert.match(sql003, /last_name/);
  const sql = fs.readFileSync(path.join(DIR, "migrations", "001_init.sql"), "utf8");
  for (const table of [
    "ops.customers",
    "ops.reservations",
    "ops.reservation_items",
    "ops.departures",
    "ops.departure_assignments",
    "ops.users",
    "ops.guides",
    "ops.activity_rate_history",
    "ops.reservation_events",
    "ops.import_jobs"
  ]) {
    assert.match(sql, new RegExp(table.replace(".", "\\.")));
  }
  assert.match(sql, /reservations_channel_external_uidx/);
  assert.match(sql, /departure_assignments_live_guide_uidx/);
  assert.match(sql, /passenger_count_pending/);
  assert.match(sql, /starts_at_is_tentative/);
  assert.match(sql, /identification_status/);
  assert.match(sql, /operation_kind/);
  assert.match(sql, /assignment_status TEXT NOT NULL DEFAULT 'proposed'/);
  assert.match(sql, /superseded_at/);
  assert.doesNotMatch(sql, /DELETE FROM ops\.reservations/i);
});

test("GET /api/ops/health does not require a database and leaks no secrets", async () => {
  const router = createOpsRouter();
  const layer = router.stack.find((l) => l.route?.path === "/health");
  assert.ok(layer);
  const req = { method: "GET" };
  let status = 0;
  let body = null;
  const res = {
    status(code) {
      status = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    }
  };
  layer.route.stack[0].handle(req, res, () => {});
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.module, "ops");
  assert.equal(body.pii, false);
  assert.equal(body.timezone, "America/Montevideo");
  const dumped = JSON.stringify(body);
  assert.equal(dumped.includes("postgresql://"), false);
  assert.deepEqual(Object.keys(body).sort(), ["db", "module", "ok", "pii", "timezone"]);
  assert.equal(JSON.stringify(body).includes("neon.tech"), false);
  assert.equal(JSON.stringify(body).includes("floral-firefly"), false);
});

test("GET /api/ops/ready unauthenticated payload has no connection details", async () => {
  const router = createOpsRouter();
  const layer = router.stack.find((l) => l.route?.path === "/ready");
  assert.ok(layer);
  const req = { method: "GET" };
  let status = 0;
  let body = null;
  const res = {
    status(code) {
      status = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    }
  };
  await layer.route.stack[0].handle(req, res, () => {});
  assert.ok(status === 200 || status === 503);
  const dumped = JSON.stringify(body);
  assert.equal(dumped.includes("postgresql://"), false);
  assert.equal(dumped.includes("Password"), false);
  assert.equal(dumped.includes("neon.tech"), false);
  for (const key of Object.keys(body)) {
    assert.ok(["ok", "module", "db", "pii", "timezone"].includes(key), key);
  }
});

test("person names reuse the guide profile when linked", () => {
  const linked = namesFromUserRow({
    first_name: "X",
    last_name: "Y",
    role: "guide",
    guide_id: "g1",
    guide_name: "Adrián Guía"
  });
  assert.equal(linked.firstName, "Adrián");
  assert.equal(linked.lastName, "Guía");
  assert.equal(linked.fullName, "Adrián Guía");
  assert.equal(linked.nameFromGuide, true);
  assert.equal(linked.roleLabel, "Guía");
  const split = splitPersonName("Lucía Colonia Extra");
  assert.equal(split.firstName, "Lucía");
  assert.equal(split.lastName, "Colonia Extra");
});
