import assert from "node:assert/strict";
import test from "node:test";
import {
  projectGuideAssignment,
  projectGuideScheduleActivity,
  publicReservation
} from "./reservation-service.js";

const forbidden = new Set([
  "phone",
  "email",
  "channelCode",
  "channelName",
  "channelLabel",
  "unitAmount",
  "saleAmount",
  "costAmount",
  "departureCost",
  "paymentOpsStatus",
  "collectedAmount",
  "balanceDue",
  "commissionAmount"
]);

function assertPrivate(value) {
  if (Array.isArray(value)) return value.forEach(assertPrivate);
  if (!value || typeof value !== "object") return;
  for (const [key, nested] of Object.entries(value)) {
    assert.equal(forbidden.has(key), false, `guide projection exposed ${key}`);
    assertPrivate(nested);
  }
}

test("guide projections omit customer contact, channel and internal finance while admin retains contact", () => {
  const admin = publicReservation({
    reservation: {
      id: "reservation-1",
      customer_id: "customer-1",
      customer_first_name: "Ana",
      customer_last_name: "Pérez",
      customer_email: "ana@example.test",
      customer_phone: "+59899123456",
      payment_ops_status: "unpaid"
    },
    items: [],
    events: [],
    providerCosts: []
  });
  assert.equal(admin.customer.email, "ana@example.test");
  assert.equal(admin.customer.phone, "+59899123456");

  const assignment = projectGuideAssignment({
    id: "item-1",
    reservation_id: "reservation-1",
    customer_first_name: "Ana",
    customer_last_name: "Pérez",
    customer_email: "ana@example.test",
    customer_phone: "+59899123456",
    channel_name: "Web",
    unit_amount: "100.00",
    cost_amount: "30.00",
    activity_name: "Walking Tour",
    activity_slug: "walking-tour",
    language: "es",
    adult_count: 2,
    child_count: 0,
    start_location_kind: "meeting",
    ops_status: "confirmed",
    payment_ops_status: "unpaid"
  }, "guide-1");

  const schedule = projectGuideScheduleActivity({
    slotKey: "departure-1",
    departureId: "departure-1",
    activityName: "Walking Tour",
    activitySlug: "walking-tour",
    requestedDate: "2026-12-14",
    localTime: "10:30",
    language: "es",
    passengerCount: 2,
    startLocationKind: "meeting",
    meetingPoint: "Plaza de Armas",
    opsStatus: "confirmed",
    opsStatusLabel: "Confirmada",
    opsStatusColor: "blue",
    channelLabel: "Web",
    costAmount: "30.00",
    reservations: [{
      customerName: "Ana Pérez",
      email: "ana@example.test",
      phone: "+59899123456"
    }]
  });

  assert.equal(assignment.customerFirstName, "Ana");
  assert.equal(assignment.customerLastName, "Pérez");
  assert.deepEqual(schedule.customers, ["Ana Pérez"]);
  assertPrivate(assignment);
  assertPrivate(schedule);
});
