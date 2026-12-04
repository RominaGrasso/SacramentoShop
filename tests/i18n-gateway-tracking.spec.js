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
  choosePromptLanguage
} = require("./helpers/site");

const LOCALES = ["en", "es", "pt"];

function expectGtagConfigured(log) {
  expect(gtagConfigs(log).length).toBe(1);
}

function expectPixelArmed(log) {
  expect(pixelInits(log).length).toBe(1);
  expect(pixelPageViews(log).length).toBe(1);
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

function extraPageViewEvents(log) {
  return log.filter((row) => {
    if (row.source !== "dataLayer") return false;
    const args = row.args || [];
    const first = args[0];
    const command =
      row.command ||
      (first && typeof first === "object" && "0" in first ? first[0] : first);
    if (command !== "event") return false;
    const name =
      first && typeof first === "object" && "1" in first ? first[1] : args[1];
    return name === "page_view";
  });
}

async function waitForGatewayGtagWithoutPixel(page, hits) {
  await expect.poll(async () => gtagConfigs(await readTrackingLog(page)).length).toBe(1);
  expectPixelQuiet(await readTrackingLog(page));
  expect(metaHits(hits)).toEqual([]);
}

test.describe("Gateway tracking skip", () => {
  test("new user without a preference initializes Consent Mode GA4 on the gateway, without Meta Pixel", async ({
    page
  }) => {
    const hits = attachTrackingRequestLog(page);
    await installTrackingProbe(page);
    await page.goto("/");
    await expect(page.locator("#sacramentoLanguagePrompt")).toBeVisible();
    await expect(page).toHaveURL(isGatewayUrl);
    await waitForGatewayGtagWithoutPixel(page, hits);
    await expect
      .poll(async () => consentState(await readTrackingLog(page)))
      .toMatchObject({ analytics_storage: "denied", ad_storage: "denied" });
  });

  test("new user who chooses a language is tracked on gateway then on the destination", async ({ page }) => {
    const hits = attachTrackingRequestLog(page);
    await installTrackingProbe(page);
    await page.goto(`/${CAMPAIGN_SEARCH}${CAMPAIGN_HASH}`);
    await expect(page.locator("#sacramentoLanguagePrompt")).toBeVisible();
    await waitForGatewayGtagWithoutPixel(page, hits);

    await choosePromptLanguage(page, "en");
    expectCampaignAttribution(page.url());
    await page.locator("h1[data-translate='hero_title']").waitFor();
    const destinationLog = await readTrackingLog(page);
    expectGtagConfigured(destinationLog);
    expectPixelQuiet(destinationLog);
    expect(extraPageViewEvents(destinationLog)).toEqual([]);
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
      await expect.poll(async () => pixelPageViews(await readTrackingLog(page)).length).toBe(1);
      expect(trackingHitsOnGateway(hits)).toEqual([]);
      await expect.poll(() => trackingHitsOnLocale(hits, lang).length).toBeGreaterThan(0);
    });
  }

  test("invalid stored language stays on the gateway and still initializes GA4", async ({ page }) => {
    const hits = attachTrackingRequestLog(page);
    await installTrackingProbe(page);
    await seedLanguagePreference(page, { lang: "fr", chosen: true, cookies: "accepted" });
    await page.goto("/");
    await expect(page).toHaveURL(isGatewayUrl);
    await expect.poll(async () => gtagConfigs(await readTrackingLog(page)).length).toBe(1);
    await expect.poll(async () => pixelInits(await readTrackingLog(page)).length).toBe(1);
  });

  test("chosen flag without a stored language stays on the gateway and still initializes GA4", async ({
    page
  }) => {
    const hits = attachTrackingRequestLog(page);
    await installTrackingProbe(page);
    await seedLanguagePreference(page, { lang: null, chosen: true, cookies: "accepted" });
    await page.goto("/");
    await expect(page).toHaveURL(isGatewayUrl);
    await expect.poll(async () => gtagConfigs(await readTrackingLog(page)).length).toBe(1);
  });

  test("new user who accepts cookies updates consent without a second page_view, then loads Meta Pixel once", async ({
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
    await page.locator("#cookie-consent").waitFor({ state: "visible", timeout: 15_000 });
    expectGtagConfigured(await readTrackingLog(page));
    await page.locator("#cookie-consent .cookie-consent__btn--accept").click();
    await expect
      .poll(async () => consentState(await readTrackingLog(page)))
      .toMatchObject({ analytics_storage: "granted", ad_storage: "granted" });
    await expect.poll(async () => pixelInits(await readTrackingLog(page)).length).toBe(1);
    expectGtagConfigured(await readTrackingLog(page));
    expect(extraPageViewEvents(await readTrackingLog(page))).toEqual([]);
    expectPixelArmed(await readTrackingLog(page));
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

  test("gateway HTML loads tracking-consent.js without inline pixel snippets", async ({ request }) => {
    const html = await (await request.get("/")).text();
    expect(html).toContain("tracking-consent.js");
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
