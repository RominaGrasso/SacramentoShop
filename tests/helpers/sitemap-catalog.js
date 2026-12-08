/**
 * Expected sitemap URLs from scripts/i18n-catalog.mjs (active catalog).
 * Tests compare the served sitemap.xml to this list instead of a hardcoded count.
 */
async function loadI18nCatalog() {
  return import("../../scripts/i18n-catalog.mjs");
}

function locsFromXml(xml) {
  return [...String(xml).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
}

function assertUniqueLocs(expect, locs) {
  expect(new Set(locs).size).toBe(locs.length);
}

async function expectedSitemapLocs() {
  const { sitemapLocs } = await loadI18nCatalog();
  return sitemapLocs();
}

async function expectSitemapMatchesCatalog(expect, xml) {
  const { sitemapLocs, withdrawnExperiences, ORIGIN, LANGS } = await loadI18nCatalog();
  const expected = sitemapLocs();
  const locs = locsFromXml(xml);

  expect(locs).toEqual(expected);
  assertUniqueLocs(expect, locs);
  expect(locs).toHaveLength(expected.length);

  expect(locs).toContain(`${ORIGIN}/Actividades/hotel-radisson.html`);
  expect(locs).toContain(`${ORIGIN}/Actividades/hotel-royal.html`);
  expect(locs).toContain(`${ORIGIN}/Actividades/hotel-sheraton.html`);

  for (const { id } of withdrawnExperiences) {
    expect(xml).not.toMatch(new RegExp(id, "i"));
    for (const lang of LANGS) {
      expect(locs).not.toContain(`${ORIGIN}/${lang}/actividades/${id}/`);
    }
    expect(locs).not.toContain(`${ORIGIN}/Actividades/${id}.html`);
  }

  return { locs, expected, ORIGIN, LANGS };
}

module.exports = {
  loadI18nCatalog,
  locsFromXml,
  expectedSitemapLocs,
  expectSitemapMatchesCatalog
};
