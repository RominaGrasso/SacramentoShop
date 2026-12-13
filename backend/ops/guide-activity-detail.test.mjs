import assert from "node:assert/strict";
import test from "node:test";
import { getGuideActivityDetail } from "./reservation-service.js";

const guideId = "11111111-1111-4111-8111-111111111111";
const activityId = "22222222-2222-4222-8222-222222222222";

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
  starts_at: "2030-12-14T13:30:00.000Z",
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
    requested_start: departure.starts_at,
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

test("projects a grouped guide detail with independent collection instructions", async () => {
  const rows = [
    reservation(),
    reservation({
      adult_count: 3,
      customer_first_name: "Luis",
      customer_last_name: "Gómez",
      cash_to_guide: "yes",
      collection_payee: "guide",
      collection_guide_id: guideId,
      passenger_cash_due: "1500.00",
      passenger_cash_currency: "UYU"
    }),
    reservation({
      adult_count: 1,
      customer_first_name: "Marta",
      cash_to_guide: "undecided",
      collection_payee: "undecided"
    })
  ];
  const detail = await getGuideActivityDetail(clientWith(departure, rows), guideId, activityId);
  assert.equal(detail.passengerCount, 6);
  assert.equal(detail.notice, "Llevar material operativo.");
  assert.equal(detail.reservations.length, 3);
  assert.equal(detail.reservations[0].collection.kind, "none");
  assert.deepEqual(detail.reservations[1].collection, {
    kind: "charge",
    message: "Debés cobrarle al pasajero",
    amount: "1500.00",
    currency: "UYU"
  });
  assert.equal(detail.reservations[2].collection.kind, "undefined");
  const payload = JSON.stringify(detail);
  for (const forbidden of ["email", "phone", "channel", "publicCode", "sale", "cost", "commission", "profit"]) {
    assert.equal(payload.includes(forbidden), false, `forbidden guide field: ${forbidden}`);
  }
});

test("returns no detail when the activity does not belong to the authenticated guide", async () => {
  const detail = await getGuideActivityDetail(clientWith(null), guideId, activityId);
  assert.equal(detail, null);
});
