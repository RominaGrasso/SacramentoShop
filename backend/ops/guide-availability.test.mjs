import assert from "node:assert/strict";
import test from "node:test";
import {
  availabilityForInterval,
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

test("serializing usual availability keeps timezone and configuration", () => {
  const json = serializeUsualAvailability(validateUsualWeek({ week }), { actorName: "Romina" });
  const parsed = parseUsualAvailability(json);
  assert.equal(parsed.configured, true);
  assert.equal(parsed.timezone, "America/Montevideo");
  assert.equal(parsed.week["1"].length, 2);
});
