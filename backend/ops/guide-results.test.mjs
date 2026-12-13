import assert from "node:assert/strict";
import test from "node:test";
import {
  assertGuideCanRecordResult,
  canGuideRecordResult,
  getGuideActivityDetail
} from "./reservation-service.js";

const guideId = "11111111-1111-4111-8111-111111111111";
const activityId = "22222222-2222-4222-8222-222222222222";
const past = "2020-12-14T13:30:00.000Z";
const future = "2035-12-14T13:30:00.000Z";

test("guides cannot record results for future activities", () => {
  assert.equal(canGuideRecordResult({ requested_start: future, ops_status: "confirmed" }), false);
  assert.throws(
    () => assertGuideCanRecordResult({ requested_start: future, ops_status: "confirmed" }, "completed"),
    (error) => error.statusCode === 409
  );
});

test("guides can record results after the activity has started", () => {
  assert.equal(canGuideRecordResult({ requested_start: past, ops_status: "confirmed" }), true);
  assert.doesNotThrow(() => assertGuideCanRecordResult({ requested_start: past, ops_status: "pending_review" }, "no_show"));
});

test("guides cannot change cancelled activities or set administrative statuses", () => {
  assert.equal(canGuideRecordResult({ requested_start: past, cancelled_at: "2020-12-14T16:00:00.000Z" }), false);
  assert.throws(
    () => assertGuideCanRecordResult({ requested_start: past, ops_status: "confirmed" }, "pending_confirmation"),
    (error) => error.statusCode === 403
  );
});

function clientWith(departure, reservations = []) {
  let call = 0;
  return {
    async query(_sql, params) {
      call += 1;
      if (call === 1) {
        assert.deepEqual(params, [guideId, activityId]);
        return { rows: departure ? [departure] : [] };
      }
      assert.deepEqual(params, [activityId]);
      return { rows: reservations };
    }
  };
}

const departure = {
  id: activityId,
  starts_at: past,
  starts_at_is_tentative: false,
  duration_minutes: 90,
  language: "en",
  status: "confirmed",
  meeting_point: "Plaza de Armas",
  activity_id: "33333333-3333-4333-8333-333333333333",
  activity_name: "Walking Tour",
  activity_slug: "walking-tour",
  operation_kind: "regular",
  default_duration_minutes: 90,
  is_public_catalog: true,
  notice_message: "Llevar material operativo.",
  has_viator: false
};

function reservation(overrides = {}) {
  return {
    id: crypto.randomUUID(),
    language: "en",
    requested_start: past,
    requested_start_is_tentative: false,
    duration_minutes: 90,
    adult_count: 2,
    child_count: 0,
    passenger_count: 2,
    start_location_kind: "meeting",
    meeting_point: "Plaza de Armas",
    pickup_point: null,
    ops_status: "confirmed",
    cancelled_at: null,
    row_version: 1,
    last_observation: null,
    reservation_id: crypto.randomUUID(),
    booking_status: "confirmed",
    cash_to_guide: "no",
    collection_payee: "sacramento",
    collection_guide_id: null,
    passenger_cash_due: null,
    passenger_cash_currency: null,
    currency: "USD",
    customer_first_name: "Ana",
    customer_last_name: "Pérez",
    ...overrides
  };
}

test("shared departures expose mixed operational results without private fields", async () => {
  const detail = await getGuideActivityDetail(clientWith(departure, [
    reservation({ ops_status: "completed" }),
    reservation({ ops_status: "no_show", customer_first_name: "Luis", last_observation: "No se presentó" })
  ]), guideId, activityId);
  assert.equal(detail.opsStatus, "mixed");
  assert.equal(detail.reservations[0].canRecordResult, true);
  assert.equal(detail.reservations[1].opsStatus, "no_show");
  assert.equal(detail.reservations[1].lastObservation, "No se presentó");
  const payload = JSON.stringify(detail);
  for (const forbidden of ["email", "phone", "channel", "publicCode", "saleAmount", "costAmount", "commission", "profit"]) {
    assert.equal(payload.includes(forbidden), false, `forbidden guide field: ${forbidden}`);
  }
});
