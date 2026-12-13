import assert from "node:assert/strict";
import test from "node:test";
import { buildGuideAdvice, effectiveOperationKind } from "./reservation-service.js";
import { intervalsOverlap } from "./responsible-operations.js";

test("Walking Tour modality follows channel without overriding private catalog activities", () => {
  const walking = { slug: "walking-tour", operation_kind: "regular" };
  assert.equal(effectiveOperationKind(walking, "viator"), "private");
  assert.equal(effectiveOperationKind(walking, "getyourguide"), "regular");
  assert.equal(effectiveOperationKind(walking, "web"), "regular");
  assert.equal(effectiveOperationKind(walking, "agency"), "regular");
  assert.equal(effectiveOperationKind({ slug: "private-walking-tour", operation_kind: "private" }, "web"), "private");
  assert.equal(effectiveOperationKind({ slug: "exclusive-tour", operation_kind: "exclusive" }, "getyourguide"), "exclusive");
  assert.equal(effectiveOperationKind(walking, null), null);
  assert.equal(effectiveOperationKind(walking, undefined), null);
  assert.equal(effectiveOperationKind(walking, ""), null);
});

test("guide availability detects interval overlap but permits consecutive activities", () => {
  assert.equal(intervalsOverlap("2026-12-14T13:30:00Z", 90, "2026-12-14T14:00:00Z", 60), true);
  assert.equal(intervalsOverlap("2026-12-14T13:30:00Z", 90, "2026-12-14T15:00:00Z", 60), false);
  assert.equal(intervalsOverlap("2026-12-14T15:00:00Z", 60, "2026-12-14T13:30:00Z", 90), false);
  assert.equal(intervalsOverlap("2026-12-14T13:30:00Z", null, "2026-12-14T14:00:00Z", 60), false);
});

test("guide advice excludes inactive, incapable, wrong-language and unavailable guides", () => {
  const row = (id, overrides = {}) => ({
    id,
    display_name: id,
    is_active: true,
    activity_ok: true,
    language_ok: true,
    availability_ok: true,
    no_overlap: true,
    ...overrides
  });
  const advice = buildGuideAdvice([
    row("selected", { language_ok: false }),
    row("recommended"),
    row("inactive", { is_active: false }),
    row("incapable", { activity_ok: false }),
    row("overlap", { no_overlap: false }),
    row("blocked", { availability_ok: false })
  ], { selectedGuideId: "selected", language: "es", availabilityKnown: true });
  assert.equal(advice.selectedCompatible, false);
  assert.match(advice.selectedIssues.join(" "), /idioma/);
  assert.deepEqual(advice.alternatives.map((guide) => guide.guideId), ["recommended"]);

  const unknownAvailability = buildGuideAdvice([row("recommended")], {
    selectedGuideId: null,
    language: "es",
    availabilityKnown: false
  });
  assert.deepEqual(unknownAvailability.alternatives, []);
});
