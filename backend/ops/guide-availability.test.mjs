import assert from "node:assert/strict";
import test from "node:test";
import {
  availabilityForInterval,
  classifyActivitySchedule,
  durationMinutesFromRange,
  montevideoInstant,
  opsLocalParts,
  parseOpsDateTime,
  parseUsualAvailability,
  serializeUsualAvailability,
  validateUsualWeek
} from "./guide-availability.js";

const mondayMorning = "2026-12-14T12:30:00.000Z"; // 09:30 in Montevideo, UTC-3
const week = {
  1: [{ start: "09:00", end: "13:00" }, { start: "15:00", end: "18:00" }],
  2: [{ start: "09:00", end: "18:00" }],
  3: [],
  4: [],
  5: [],
  6: [],
  7: []
};

test("unconfigured usual availability is not assumed available", () => {
  const usual = parseUsualAvailability("Texto libre legado");
  assert.equal(usual.configured, false);
  assert.equal(availabilityForInterval(usual, [], mondayMorning, 90).state, "unknown");
});

test("habitual slots cover the activity interval and allow multiple ranges per day", () => {
  const usual = validateUsualWeek({ week });
  assert.equal(availabilityForInterval(usual, [], mondayMorning, 90).state, "available");
  assert.equal(availabilityForInterval(usual, [], "2026-12-14T17:00:00.000Z", 90).state, "unavailable");
});

test("blocked exceptions override usual availability", () => {
  const usual = validateUsualWeek({ week });
  const blocked = [{ kind: "blocked", startsAt: "2026-12-14T12:00:00.000Z", endsAt: "2026-12-14T16:00:00.000Z" }];
  assert.equal(availabilityForInterval(usual, blocked, mondayMorning, 90).state, "unavailable");
});

test("available exceptions override a day without usual hours", () => {
  const usual = validateUsualWeek({ week });
  const extra = [{ kind: "available", startsAt: "2026-12-16T12:00:00.000Z", endsAt: "2026-12-16T16:00:00.000Z" }];
  assert.equal(availabilityForInterval(usual, extra, "2026-12-16T12:30:00.000Z", 60).state, "available");
});

test("end time minus start time yields duration in America/Montevideo", () => {
  assert.equal(durationMinutesFromRange("2026-12-19", "10:00", "13:30"), 210);
  assert.equal(durationMinutesFromRange("2026-12-19", "14:00", "16:00"), 120);
  assert.equal(durationMinutesFromRange("2026-12-19", "23:00", "01:00"), 120);
});

test("naive civil times are America/Montevideo regardless of process offset", () => {
  assert.equal(montevideoInstant("2026-12-11", "11:00"), "2026-12-11T14:00:00.000Z");
  assert.equal(parseOpsDateTime("2026-12-11T11:00:00"), "2026-12-11T14:00:00.000Z");
  assert.equal(parseOpsDateTime("2026-12-11T11:00:00-03:00"), "2026-12-11T14:00:00.000Z");
  assert.equal(parseOpsDateTime("2026-12-11T14:00:00.000Z"), "2026-12-11T14:00:00.000Z");
  assert.equal(parseOpsDateTime("2026-12-14T23:30:00"), "2026-12-15T02:30:00.000Z");
  const local = opsLocalParts("2026-12-15T02:30:00.000Z");
  assert.equal(local.date, "2026-12-14");
  assert.equal(local.time, "23:30");
});

test("schedule classification uses known end time and does not invent duration", () => {
  const now = Date.parse("2026-12-14T16:00:00.000Z");
  assert.equal(classifyActivitySchedule({
    activityDate: "2026-12-11", activityTime: "11:00", durationMinutes: 120
  }, now).kind, "past");
  assert.equal(classifyActivitySchedule({
    startIso: "2026-12-14T15:30:00.000Z", durationMinutes: 120
  }, now).kind, "in_progress");
  assert.equal(classifyActivitySchedule({
    activityDate: "2026-12-20", activityTime: "11:00", durationMinutes: 120
  }, now).kind, "future");
  assert.equal(classifyActivitySchedule({
    activityDate: "2026-12-11"
  }, now).kind, "elapsed_date");
  assert.equal(classifyActivitySchedule({
    activityDate: "2026-12-14", activityTime: "11:00"
  }, now).kind, "in_progress");
  assert.equal(classifyActivitySchedule({
    activityDate: "2026-12-20", tentative: true, activityTime: "11:00"
  }, now).kind, "unknown");
});

test("serializing usual availability keeps timezone and configuration", () => {
  const json = serializeUsualAvailability(validateUsualWeek({ week }), { actorName: "Romina" });
  const parsed = parseUsualAvailability(json);
  assert.equal(parsed.configured, true);
  assert.equal(parsed.timezone, "America/Montevideo");
  assert.equal(parsed.week["1"].length, 2);
});
