const { test, expect } = require("./fixtures");
const {
  CAMPAIGN_SEARCH,
  CAMPAIGN_HASH,
  expectCampaignAttribution,
  installTrackingProbe,
  readTrackingLog,
  seedChosenLanguage,
  seedLanguagePreference,
  attachTrackingRequestLog,
  trackingHitsOnGateway,
  trackingHitsOnLocale,
  gtagConfigs,
  pixelInits,
  pixelPageViews,
  consentState,
  dismissWelcomeIfPresent,
  choosePromptLanguage
} = require("./helpers/site");

const LOCALES = ["en", "es", "pt"];

function expectGtagConfigured(log) {
  expect(gtagConfigs(log).length).toBe(1);
}

function expectPixelArmed(log) {
  expect(pixelInits(log).length).toBe(1);
  expect(pixelPageViews(log).length).toBeGreaterThan(0);
}

function expectPixelQuiet(log) {
  expect(pixelInits(log).length).toBe(0);
  expect(pixelPageViews(log).length).toBe(0);
}

function isGatewayUrl(url) {
  const path = new URL(url).pathname.replace(/\/+$/, "") || "/";
  return path === "/" || path === "/index.html";
}

function metaHits(hits) {
  return hits.filter((row) =>
    /facebook\.com\/tr|connect\.facebook\.net|meta\.com\/tr|\/Home\/meta-pixel\.js/i.test(row.url)
  );
}

async function waitForNoGatewayTracking(page, hits) {
  await page.evaluate(() => new Promise((resolve) => window.setTimeout(resolve, 400)));
  expect(gtagConfigs(await readTrackingLog(page)).length).toBe(0);
  expect(pixelInits(await readTrackingLog(page)).length).toBe(0);
  expect(trackingHitsOnGateway(hits)).toEqual([]);
}

test.describe("Gateway tracking skip", () => {
  test("new user without a preference does not initialize GA4 or Meta Pixel on the gateway", async ({
    page
  }) => {
    const hits = attachTrackingRequestLog(page);
    await installTrackingProbe(page);
    await page.goto("/");
    await expect(page.locator("#sacramentoLanguagePrompt")).toBeVisible();
    await expect(page).toHaveURL(isGatewayUrl);
    await waitForNoGatewayTracking(page, hits);
  });

  test("new user who chooses a language is tracked only on the destination", async ({ page }) => {
    const hits = attachTrackingRequestLog(page);
    await installTrackingProbe(page);
    await page.goto(`/${CAMPAIGN_SEARCH}${CAMPAIGN_HASH}`);
    await expect(page.locator("#sacramentoLanguagePrompt")).toBeVisible();
    await waitForNoGatewayTracking(page, hits);

    await choosePromptLanguage(page, "en");
    expectCampaignAttribution(page.url());
    await page.locator("h1[data-translate='hero_title']").waitFor();
    const destinationLog = await readTrackingLog(page);
    expectGtagConfigured(destinationLog);
    expectPixelQuiet(destinationLog);
    expect(trackingHitsOnGateway(hits)).toEqual([]);
    expect(trackingHitsOnLocale(hits, "en").length).toBeGreaterThan(0);
    expect(metaHits(hits)).toEqual([]);
  });

  for (const lang of LOCALES) {
    test(`returning user with a valid ${lang} preference skips gateway tracking and redirects`, async ({
      page
    }) => {
      const hits = attachTrackingRequestLog(page);
      await installTrackingProbe(page);
      await seedChosenLanguage(page, lang);
      await page.goto(`/${CAMPAIGN_SEARCH}${CAMPAIGN_HASH}`);
      await page.waitForURL(new RegExp(`/${lang}/`));
      await page.locator("h1[data-translate='hero_title']").waitFor();
      expectCampaignAttribution(page.url());

      await expect.poll(async () => gtagConfigs(await readTrackingLog(page)).length).toBe(1);
      await expect.poll(async () => pixelInits(await readTrackingLog(page)).length).toBe(1);
      await expect.poll(async () => pixelPageViews(await readTrackingLog(page)).length).toBeGreaterThan(0);
      expect(trackingHitsOnGateway(hits)).toEqual([]);
      await expect.poll(() => trackingHitsOnLocale(hits, lang).length).toBeGreaterThan(0);
    });
  }

  test("invalid stored language stays on the gateway without tracking", async ({ page }) => {
    const hits = attachTrackingRequestLog(page);
    await installTrackingProbe(page);
    await seedLanguagePreference(page, { lang: "fr", chosen: true, cookies: "accepted" });
    await page.goto("/");
    await expect(page).toHaveURL(isGatewayUrl);
    await waitForNoGatewayTracking(page, hits);
  });

  test("chosen flag without a stored language stays on the gateway without tracking", async ({
    page
  }) => {
    const hits = attachTrackingRequestLog(page);
    await installTrackingProbe(page);
    await seedLanguagePreference(page, { lang: null, chosen: true, cookies: "accepted" });
    await page.goto("/");
    await expect(page).toHaveURL(isGatewayUrl);
    await waitForNoGatewayTracking(page, hits);
  });

  test("new user who accepts cookies records consent granted and then loads Meta Pixel", async ({
    page
  }) => {
    test.setTimeout(45_000);
    const hits = attachTrackingRequestLog(page);
    await installTrackingProbe(page);
    await page.goto("/");
    await choosePromptLanguage(page, "es");
    await page.locator("h1[data-translate='hero_title']").waitFor();
    const welcomeDismiss = page.locator("#sacramentoWelcomeModal [data-welcome-dismiss]");
    await expect(welcomeDismiss).toBeVisible();
    await welcomeDismiss.click();
    await expect(page.locator("#sacramentoWelcomeModal")).not.toHaveClass(/active/);
    expect(metaHits(hits)).toEqual([]);
    expectPixelQuiet(await readTrackingLog(page));
    await page.waitForFunction(() => typeof window.sacramentoOpenCookiePreferences === "function");
    await page.evaluate(() => window.sacramentoOpenCookiePreferences());
    await expect(page.locator("#cookie-consent")).toBeVisible();
    await page.locator("#cookie-consent .cookie-consent__btn--accept").click();
    await expect
      .poll(async () => consentState(await readTrackingLog(page)))
      .toMatchObject({ analytics_storage: "granted", ad_storage: "granted" });
    await expect.poll(async () => pixelInits(await readTrackingLog(page)).length).toBe(1);
    expect(trackingHitsOnGateway(hits)).toEqual([]);
    expect(metaHits(hits).length).toBeGreaterThan(0);
  });

  test("returning user who rejected cookies skips the gateway, denies GA4 storage, and never loads Meta Pixel", async ({
    page
  }) => {
    const hits = attachTrackingRequestLog(page);
    await installTrackingProbe(page);
    await seedLanguagePreference(page, { lang: "pt", chosen: true, cookies: "rejected" });
    await page.goto("/");
    await page.waitForURL(/\/pt\//);
    await page.locator("h1[data-translate='hero_title']").waitFor();
    await expect
      .poll(async () => consentState(await readTrackingLog(page)))
      .toMatchObject({ analytics_storage: "denied", ad_storage: "denied" });
    expectGtagConfigured(await readTrackingLog(page));
    expectPixelQuiet(await readTrackingLog(page));
    expect(trackingHitsOnGateway(hits)).toEqual([]);
    expect(metaHits(hits)).toEqual([]);
  });

  test("gateway HTML has no GA4 or Meta Pixel snippets", async ({ request }) => {
    const html = await (await request.get("/")).text();
    expect(html).not.toContain("G-72TT5VCG5S");
    expect(html).not.toContain("980635468354179");
    expect(html).not.toContain("googletagmanager.com/gtag");
    expect(html).not.toContain("meta-pixel.js");
    expect(html).not.toContain("facebook.com/tr");
    expect(html).toContain("location.replace");
  });

  test("commercial home sets Consent Mode before gtag config and keeps measurement IDs", async ({
    page
  }) => {
    await installTrackingProbe(page);
    await seedLanguagePreference(page, { lang: "en", chosen: true });
    await page.goto("/en/");
    await page.locator("h1[data-translate='hero_title']").waitFor();
    const html = await page.content();
    expect(html).toContain("tracking-consent.js");
    const log = await readTrackingLog(page);
    const consentIndex = log.findIndex(
      (row) =>
        row.source === "dataLayer" &&
        (row.command === "consent" ||
          row.args?.[0] === "consent" ||
          (row.args?.[0] && row.args[0][0] === "consent"))
    );
    const configIndex = log.findIndex(
      (row) =>
        row.source === "dataLayer" &&
        (row.command === "config" ||
          row.args?.[0] === "config" ||
          (row.args?.[0] && row.args[0][0] === "config"))
    );
    expect(consentIndex).toBeGreaterThanOrEqual(0);
    expect(configIndex).toBeGreaterThan(consentIndex);
    expectPixelQuiet(log);
  });
});
