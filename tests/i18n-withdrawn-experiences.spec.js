const fs = require("fs");
const path = require("path");
const { test, expect } = require("./fixtures");
const {
  seedChosenLanguage,
  openHome,
  revealHomeCard,
  isRemotePreview,
  WITHDRAWN_EXPERIENCE_SLUGS
} = require("./helpers/site");
const { expectSitemapMatchesCatalog } = require("./helpers/sitemap-catalog");

const ORIGIN = "https://sacraadventures.com";
const LOCALES = ["en", "es", "pt"];
const KEPT = ["sio", "mision-night", "fullday-colonia", "fullday-punta", "sunset-boat", "asado-boat", "plaza1"];

test.describe("Withdrawn experiences are unpublished", () => {
  test("sitemap and catalog omit withdrawn experiences", async ({ request }) => {
    const xml = await (await request.get("/sitemap.xml")).text();
    const { locs } = await expectSitemapMatchesCatalog(expect, xml);
    expect(xml).not.toMatch(/la-josefina|coffee1|corporate-boat|toros-night|sio-night/);
    expect(locs).toContain(`${ORIGIN}/en/actividades/sio/`);
    expect(locs).toContain(`${ORIGIN}/Actividades/mision-night.html`);
    expect(locs).toContain(`${ORIGIN}/en/actividades/fullday-colonia/`);
    expect(locs).toContain(`${ORIGIN}/en/actividades/fullday-punta/`);
    expect(locs).toContain(`${ORIGIN}/en/actividades/sunset-boat/`);
    expect(locs).toContain(`${ORIGIN}/en/actividades/asado-boat/`);
    expect(locs).toContain(`${ORIGIN}/en/actividades/plaza1/`);
    expect(locs).toContain(`${ORIGIN}/Actividades/bar.html`);

    const catalog = await (await request.get("/Home/i18n-catalog.js")).text();
    for (const slug of WITHDRAWN_EXPERIENCE_SLUGS) {
      expect(catalog).not.toContain(`"id":"${slug}"`);
    }
    expect(catalog).toContain('"id":"sio"');
    expect(catalog).toContain('"id":"sunset-boat"');
  });

  test("withdrawn files are absent from the published tree", () => {
    const root = path.join(__dirname, "..");
    for (const slug of WITHDRAWN_EXPERIENCE_SLUGS) {
      expect(fs.existsSync(path.join(root, "Actividades", `${slug}.html`)), slug).toBe(false);
      for (const lang of LOCALES) {
        expect(
          fs.existsSync(path.join(root, lang, "actividades", slug, "index.html")),
          `${lang}/${slug}`
        ).toBe(false);
      }
    }
  });

  test("local static server returns real 404 (python has no Netlify 410 engine)", async ({
    request
  }) => {
    test.skip(isRemotePreview(), "This assertion is for the local python static server only");
    for (const slug of WITHDRAWN_EXPERIENCE_SLUGS) {
      const res = await request.get(`/Actividades/${slug}.html`);
      expect(res.status(), `${slug} local HTTP`).toBe(404);
      expect(res.status()).not.toBe(200);
      expect(res.status()).not.toBe(301);
    }
  });

  test("Deploy Preview real HTTP must be 410 or 404, never a bookable 200", async ({
    request
  }) => {
    test.skip(!isRemotePreview(), "Requires PLAYWRIGHT_BASE_URL against a Netlify Deploy Preview");
    test.info().annotations.push({
      type: "netlify-410",
      description:
        "This is the only test that measures Netlify's real status. Playwright route mocks are not evidence of 410."
    });
    for (const slug of WITHDRAWN_EXPERIENCE_SLUGS) {
      const res = await request.get(`/Actividades/${slug}.html`, { maxRedirects: 0 });
      expect([404, 410], slug).toContain(res.status());
      expect(res.status()).not.toBe(200);
      expect(res.status()).not.toBe(301);
    }
  });

  test("Playwright route simulation returns 410 without a booking form (not Netlify)", async ({
    page
  }) => {
    test.skip(isRemotePreview(), "Local helper only; attachAutomationRoutes injects 410");
    test.info().annotations.push({
      type: "mock",
      description: "410 here is injected by tests/helpers/site.js attachAutomationRoutes, not by Netlify."
    });
    for (const slug of WITHDRAWN_EXPERIENCE_SLUGS) {
      const res = await page.goto(`/en/actividades/${slug}/`);
      expect(res.status(), slug).toBe(410);
      await expect(page.locator("h1")).toContainText(/no longer available/i);
      await expect(page.locator("#createMenuBtn, [id^='create'], #bookNowBottom")).toHaveCount(0);
    }
  });

  test("Home, categories and search have no withdrawn or broken full-day cards", async ({
    page
  }) => {
    await seedChosenLanguage(page, "en");
    await openHome(page, "en");
    const html = await page.content();
    expect(html).not.toMatch(/la-josefina|coffee1\.html|corporate-boat|toros-night|sio-night/i);
    expect(html).not.toContain("fullday1.html");
    expect(html).not.toContain("fullday2.html");
    expect(html).not.toContain("fullday3.html");
    expect(html).not.toContain("fullday4.html");
    expect(html).not.toContain("home-corporate-boat-card");
    expect(html).not.toContain("homeCorporateBoatExploreBtn");

    await revealHomeCard(page, page.locator(".card:has(#homeLupajackExploreBtn)"));
    await revealHomeCard(page, page.locator(".card:has(#homeMateAsadoExploreBtn)"));
    await page.locator("#homeLupajackExploreBtn").click();
    await expect(page.locator("#popupLupajackSoon")).toHaveClass(/active/);
    await page.locator("#lupajackSoonPopupOk").click();
    await page.locator("#homeMateAsadoExploreBtn").click();
    await expect(page.locator("#popupLupajackSoon")).toHaveClass(/active/);

    const mision = page.locator("#home-featured-mision");
    await expect(mision).toHaveCount(1);
    await expect(mision).toContainText(/Posada La Misi[oó]n/i);
    await expect(mision.locator('a[href*="mision-night"]')).toHaveCount(1);

    for (const slug of KEPT) {
      expect(html, slug).toMatch(
        new RegExp(`/actividades/${slug}(?=[/?#."'\\s>]|$)`, "i")
      );
    }
  });
});
