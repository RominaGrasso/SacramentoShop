import assert from "node:assert/strict";
import test from "node:test";
import { canonicalUrl, pages } from "../../scripts/i18n-catalog.mjs";
import {
  OPS_SLUG_TO_I18N_PAGE_ID,
  PUBLIC_ACTIVITY_CATALOG,
  publicExperienceUrlEs
} from "./public-activity-catalog.js";

test("every public ops experience maps to a canonical Spanish i18n URL", () => {
  assert.equal(PUBLIC_ACTIVITY_CATALOG.length, 38);
  assert.equal(Object.keys(OPS_SLUG_TO_I18N_PAGE_ID).length, 38);
  const pageIds = new Set(pages.filter((page) => page.kind === "experience").map((page) => page.id));
  for (const row of PUBLIC_ACTIVITY_CATALOG) {
    const pageId = OPS_SLUG_TO_I18N_PAGE_ID[row.slug];
    assert.ok(pageId, row.slug);
    assert.ok(pageIds.has(pageId), `${row.slug} → ${pageId}`);
    const page = pages.find((p) => p.id === pageId);
    const url = publicExperienceUrlEs(row.slug);
    assert.equal(url, canonicalUrl(page, "es"));
    assert.match(url, /^https:\/\/sacraadventures\.com\/es\/actividades\/.+\/$/);
    assert.ok(!url.includes(row.slug) || pageId === row.slug, "ops slug must not be invented as a path unless it is the page id");
  }
  assert.equal(publicExperienceUrlEs("walking-tour"), "https://sacraadventures.com/es/actividades/walkingtour/");
  assert.equal(
    publicExperienceUrlEs("night-walking-tour"),
    "https://sacraadventures.com/es/actividades/night-walkingtour/"
  );
  assert.equal(publicExperienceUrlEs("cabalgata"), "https://sacraadventures.com/es/actividades/cabal/");
  assert.equal(publicExperienceUrlEs("food-tour"), "https://sacraadventures.com/es/actividades/food1/");
  assert.equal(publicExperienceUrlEs("plaza-anita"), "https://sacraadventures.com/es/actividades/plaza1/");
  assert.equal(publicExperienceUrlEs("golf-cart-city-tour"), "https://sacraadventures.com/es/actividades/golfcart/");
  assert.equal(publicExperienceUrlEs("kayak-provider"), null);
  assert.equal(publicExperienceUrlEs("special-transfer"), null);
});
