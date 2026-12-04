const { test, expect } = require("./fixtures");
const {
  CAMPAIGN_SEARCH,
  CAMPAIGN_HASH,
  expectCampaignAttribution,
  installTrackingProbe,
  readTrackingLog,
  seedLanguagePreference,
  attachTrackingRequestLog,
  trackingHitsOnGateway,
  gtagConfigs,
  pixelInits,
  pixelPageViews,
  consentState,
  dismissWelcomeIfPresent,
  choosePromptLanguage,
  COPY
} = require("./helpers/site");

function expectPixelQuiet(log) {
  expect(pixelInits(log).length).toBe(0);
  expect(pixelPageViews(log).length).toBe(0);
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

test.describe("Tracking hotfix local scenarios", () => {
  test("1. new user sees language prompt, Consent Mode GA4, and no cookie banner on the gateway", async ({
    page
  }) => {
    const hits = attachTrackingRequestLog(page);
    await installTrackingProbe(page);
    await page.goto("/");
    await expect(page.locator("#sacramentoLanguagePrompt")).toBeVisible();
    await expect(page.locator("#cookie-consent")).toHaveCount(0);
    await expect.poll(async () => gtagConfigs(await readTrackingLog(page)).length).toBe(1);
    expectPixelQuiet(await readTrackingLog(page));
    await expect
      .poll(async () => consentState(await readTrackingLog(page)))
      .toMatchObject({ analytics_storage: "denied", ad_storage: "denied" });
    const html = await page.content();
    expect(html).toContain("tracking-consent.js");
    expect(html).not.toContain("980635468354179");
  });

  test("2. user who accepts cookies gets granted consent, one Meta PageView, and no second GA page_view", async ({
    page
  }) => {
    await installTrackingProbe(page);
    await page.goto("/");
    await choosePromptLanguage(page, "en");
    await page.locator("h1[data-translate='hero_title']").waitFor();
    await dismissWelcomeIfPresent(page);
    await expect(page.locator("#cookie-consent")).toBeVisible();
    await expect(page.locator("#cookie-consent .cookie-consent__btn--accept")).toBeVisible();
    await expect(page.locator("#cookie-consent .cookie-consent__btn--reject")).toBeVisible();
    expect(gtagConfigs(await readTrackingLog(page)).length).toBe(1);
    await page.locator("#cookie-consent .cookie-consent__btn--accept").click();
    await expect
      .poll(async () => consentState(await readTrackingLog(page)))
      .toMatchObject({ analytics_storage: "granted", ad_storage: "granted" });
    await expect.poll(async () => pixelInits(await readTrackingLog(page)).length).toBe(1);
    expect(pixelPageViews(await readTrackingLog(page)).length).toBe(1);
    expect(gtagConfigs(await readTrackingLog(page)).length).toBe(1);
    expect(extraPageViewEvents(await readTrackingLog(page))).toEqual([]);
    expect(await page.evaluate(() => localStorage.getItem("sacramentoCookieConsent"))).toBe(
      "accepted"
    );
  });

  test("3. user who rejects cookies keeps denied storage and never loads Meta Pixel", async ({
    page
  }) => {
    const hits = attachTrackingRequestLog(page);
    await installTrackingProbe(page);
    await page.goto("/");
    await choosePromptLanguage(page, "es");
    await page.locator("h1[data-translate='hero_title']").waitFor();
    await dismissWelcomeIfPresent(page);
    await expect(page.locator("#cookie-consent")).toBeVisible();
    await page.locator("#cookie-consent .cookie-consent__btn--reject").click();
    await expect
      .poll(async () => consentState(await readTrackingLog(page)))
      .toMatchObject({ analytics_storage: "denied", ad_storage: "denied" });
    expectPixelQuiet(await readTrackingLog(page));
    expect(gtagConfigs(await readTrackingLog(page)).length).toBe(1);
    expect(hits.filter((row) => /meta-pixel|facebook\.com\/tr|connect\.facebook\.net/i.test(row.url))).toEqual([]);
    expect(await page.evaluate(() => localStorage.getItem("sacramentoCookieConsent"))).toBe(
      "rejected"
    );
  });

  test("4. returning user with stored consent skips gateway tracking and does not see the banner", async ({
    page
  }) => {
    const hits = attachTrackingRequestLog(page);
    await installTrackingProbe(page);
    await seedLanguagePreference(page, { lang: "en", chosen: true, cookies: "accepted" });
    await page.goto("/");
    await page.waitForURL(/\/en\//);
    await page.locator("h1[data-translate='hero_title']").waitFor();
    await expect(page.locator("#cookie-consent")).toHaveCount(0);
    expect(trackingHitsOnGateway(hits)).toEqual([]);
    await expect.poll(async () => gtagConfigs(await readTrackingLog(page)).length).toBe(1);
    await expect.poll(async () => pixelInits(await readTrackingLog(page)).length).toBe(1);
    expect(pixelPageViews(await readTrackingLog(page)).length).toBe(1);
    await expect
      .poll(async () => consentState(await readTrackingLog(page)))
      .toMatchObject({ analytics_storage: "granted", ad_storage: "granted" });
  });

  test("5. language switch keeps consent and fires one Meta PageView on the new document", async ({
    page
  }) => {
    await installTrackingProbe(page);
    await seedLanguagePreference(page, { lang: "en", chosen: true, cookies: "accepted" });
    await page.goto("/en/");
    await page.locator("h1[data-translate='hero_title']").waitFor();
    await expect.poll(async () => pixelPageViews(await readTrackingLog(page)).length).toBe(1);
    await page.locator('header .lang-btn[data-lang="es"]').click();
    await page.waitForURL(/\/es\//);
    await expect(page.locator("h1[data-translate='hero_title']")).toHaveText(COPY.es.hero);
    await expect.poll(async () => gtagConfigs(await readTrackingLog(page)).length).toBe(1);
    await expect.poll(async () => pixelInits(await readTrackingLog(page)).length).toBe(1);
    expect(pixelPageViews(await readTrackingLog(page)).length).toBe(1);
    expect(await page.evaluate(() => localStorage.getItem("sacramentoCookieConsent"))).toBe(
      "accepted"
    );
    await expect(page.locator("#cookie-consent")).toHaveCount(0);
  });

  test("6. ad URL keeps UTM, gclid and fbclid through language choice and a legacy experience", async ({
    page
  }) => {
    await installTrackingProbe(page);
    await page.goto(`/${CAMPAIGN_SEARCH}${CAMPAIGN_HASH}`);
    await choosePromptLanguage(page, "en");
    expectCampaignAttribution(page.url());
    await page.locator("h1[data-translate='hero_title']").waitFor();
    await page.goto(`/Actividades/cabal.html${CAMPAIGN_SEARCH}${CAMPAIGN_HASH}`);
    expectCampaignAttribution(page.url());
    await expect.poll(async () => gtagConfigs(await readTrackingLog(page)).length).toBe(1);
    expectPixelQuiet(await readTrackingLog(page));
    const html = await page.content();
    expect(html).toContain("tracking-consent.js");
  });
});
