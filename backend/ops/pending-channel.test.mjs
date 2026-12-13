import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { canProposeGrouping } from "./import-preview-analysis.js";
import {
  CHANNEL_PENDING_LABEL,
  effectiveOperationKind,
  isChannelPending,
  pendingFields,
  publicReservation,
  sameCustomerIdentity
} from "./reservation-service.js";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const walking = { slug: "walking-tour", operation_kind: "regular" };

test("migration 013 drops NOT NULL on channel_id instead of inserting a fake catalog channel", () => {
  const sql = fs.readFileSync(path.join(DIR, "migrations", "013_optional_channel.sql"), "utf8");
  assert.match(sql, /ALTER COLUMN channel_id DROP NOT NULL/);
  assert.doesNotMatch(sql, /INSERT INTO ops\.channels/i);
  assert.doesNotMatch(sql, /'whatsapp'|code = 'pending'|code = 'other'/);
});

test("pending commercial channel is labeled and listed as incomplete", () => {
  assert.equal(isChannelPending(null), true);
  assert.equal(isChannelPending(""), true);
  assert.equal(isChannelPending("pending"), true);
  assert.equal(isChannelPending("web"), false);
  const fields = pendingFields({ channel_id: null, customer_id: "c1", booking_status: "confirmed" }, [{ id: "i1" }]);
  assert.ok(fields.includes("canal comercial"));
  const view = publicReservation({
    reservation: {
      id: "r1",
      channel_id: null,
      channel_code: null,
      channel_name: null,
      customer_id: "c1",
      customer_first_name: "Ana",
      customer_last_name: "Ficticia",
      booking_status: "confirmed"
    },
    items: [{ id: "i1", activity_id: "a1", cancelled_at: null }],
    events: [],
    providerCosts: []
  });
  assert.equal(view.channelPending, true);
  assert.equal(view.channelName, CHANNEL_PENDING_LABEL);
  assert.ok(view.pendingFields.includes("canal comercial"));
});

test("pending duplicate identity matches the same client by name or email", () => {
  assert.equal(sameCustomerIdentity(
    { customerName: "Ana Ficticia", email: "ana.ficticia@example.test" },
    { full_name: "Ana Ficticia", email: "otra@example.test" }
  ), true);
  assert.equal(sameCustomerIdentity(
    { fullName: "Otro Nombre", email: "ana.ficticia@example.test" },
    { full_name: "Ana Ficticia", email: "ana.ficticia@example.test" }
  ), true);
  assert.equal(sameCustomerIdentity(
    { fullName: "Ana Ficticia", email: "ana.ficticia@example.test" },
    { full_name: "Bruno Ficticio", email: "bruno.ficticio@example.test" }
  ), false);
});

test("migration 014 unique-indexes pending channel by customer and external reference", () => {
  const sql = fs.readFileSync(path.join(DIR, "migrations", "014_pending_channel_duplicates.sql"), "utf8");
  assert.match(sql, /reservations_pending_external_customer_uidx/);
  assert.match(sql, /channel_id IS NULL/);
  assert.doesNotMatch(sql, /INSERT INTO ops\.channels/i);
});

test("unknown channel does not treat catalog regular as groupable", () => {
  assert.equal(effectiveOperationKind(walking, null), null);
  assert.equal(canProposeGrouping({
    activityId: "a1",
    activityDate: "2026-12-20",
    activityTime: "11:00",
    language: "es",
    passengerCount: 2,
    modalityEffective: null
  }, null), false);
  assert.equal(canProposeGrouping({
    activityId: "a1",
    activityDate: "2026-12-20",
    activityTime: "11:00",
    language: "es",
    passengerCount: 2,
    modalityEffective: "regular"
  }, "getyourguide"), true);
});
