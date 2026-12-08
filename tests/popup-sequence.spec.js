const { test, expect } = require("./fixtures");
const {
  COPY,
  seedLanguagePreference,
  choosePromptLanguage,
  dismissWelcomeIfPresent,
  installTrackingProbe,
  readTrackingLog,
  consentState,
  pixelInits
} = require("./helpers/site");

const LANG_PROMPT = "#sacramentoLanguagePrompt";
const WELCOME = "#sacramentoWelcomeModal";
const COOKIE = "#cookie-consent";
const LOCALES = ["en", "es", "pt"];
const VIEWPORTS = [
  { id: "desktop", width: 1440, height: 900 },
  { id: "mobile", width: 390, height: 844 }
];

async function expectOnlyLanguage(page) {
  await expect(page.locator(LANG_PROMPT)).toBeVisible();
  await expect(page.locator(`${WELCOME}.active`)).toHaveCount(0);
  await expect(page.locator(`${COOKIE}.cookie-consent--visible`)).toHaveCount(0);
}

async function expectOnlyWelcome(page) {
  await expect(page.locator(`${WELCOME}.active`)).toBeVisible();
  await expect(page.locator(LANG_PROMPT)).toHaveCount(0);
  await expect(page.locator(`${COOKIE}.cookie-consent--visible`)).toHaveCount(0);
}

async function expectOnlyCookie(page) {
  await expect(page.locator(COOKIE)).toBeVisible();
  await expect(page.locator(`${WELCOME}.active`)).toHaveCount(0);
  await expect(page.locator(LANG_PROMPT)).toHaveCount(0);
}

for (const viewport of VIEWPORTS) {
  test.describe(`popup sequence ${viewport.id}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height }, locale: "en-US" });

    test("first visit uses language, then welcome, then cookies — never stacked", async ({
      page
    }) => {
      await page.goto("/");
      await expectOnlyLanguage(page);

      await choosePromptLanguage(page, "es");
      await page.locator("h1[data-translate='hero_title']").waitFor();
      await expectOnlyWelcome(page);
      await expect(page.locator("h1[data-translate='hero_title']")).toHaveText(COPY.es.hero);

      await dismissWelcomeIfPresent(page);
      await expectOnlyCookie(page);
      await expect(page.locator(`${COOKIE} .cookie-consent__btn--accept`)).toHaveText("Aceptar");
      await expect(page.locator(`${COOKIE} .cookie-consent__btn--reject`)).toHaveText("Rechazar");
    });

    test("localized first visit still shows welcome before cookies", async ({ page }) => {
      await page.goto("/pt/");
      await expectOnlyWelcome(page);
      await dismissWelcomeIfPresent(page);
      await expectOnlyCookie(page);
      await expect(page.locator(`${COOKIE} .cookie-consent__btn--accept`)).toHaveText("Aceitar");
    });

    test("returning visitor with preferences sees no popups on home or Radisson", async ({
      page
    }) => {
      await seedLanguagePreference(page, { lang: "en", chosen: true, cookies: "accepted" });
      await page.goto("/en/");
      await page.locator("h1[data-translate='hero_title']").waitFor();
      await expect(page.locator(LANG_PROMPT)).toHaveCount(0);
      await expect(page.locator(`${WELCOME}.active`)).toHaveCount(0);
      await expect(page.locator(COOKIE)).toHaveCount(0);

      await page.goto("/Actividades/hotel-radisson.html");
      await expect(page.locator(LANG_PROMPT)).toHaveCount(0);
      await expect(page.locator(`${WELCOME}.active`)).toHaveCount(0);
      await expect(page.locator(`${COOKIE}.cookie-consent--visible`)).toHaveCount(0);
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
    });

    test("accepting cookies persists and is not asked again after navigation", async ({
      page
    }) => {
      await installTrackingProbe(page);
      await page.goto("/");
      await choosePromptLanguage(page, "en");
      await dismissWelcomeIfPresent(page);
      await expectOnlyCookie(page);
      await page.locator(`${COOKIE} .cookie-consent__btn--accept`).click();
      await expect(page.locator(COOKIE)).not.toBeVisible();
      expect(await page.evaluate(() => localStorage.getItem("sacramentoCookieConsent"))).toBe(
        "accepted"
      );
      await expect
        .poll(async () => consentState(await readTrackingLog(page)))
        .toMatchObject({ analytics_storage: "granted", ad_storage: "granted" });
      await expect.poll(async () => pixelInits(await readTrackingLog(page)).length).toBe(1);

      await page.goto("/Actividades/hotel-radisson.html");
      await expect(page.locator(`${COOKIE}.cookie-consent--visible`)).toHaveCount(0);
      await expect(page.locator(LANG_PROMPT)).toHaveCount(0);
    });

    test("rejecting cookies persists, keeps GA denied, and never loads Meta Pixel", async ({
      page
    }) => {
      await installTrackingProbe(page);
      await page.goto("/");
      await choosePromptLanguage(page, "pt");
      await dismissWelcomeIfPresent(page);
      await expectOnlyCookie(page);
      await page.locator(`${COOKIE} .cookie-consent__btn--reject`).click();
      expect(await page.evaluate(() => localStorage.getItem("sacramentoCookieConsent"))).toBe(
        "rejected"
      );
      await expect
        .poll(async () => consentState(await readTrackingLog(page)))
        .toMatchObject({ analytics_storage: "denied", ad_storage: "denied" });
      expect(pixelInits(await readTrackingLog(page)).length).toBe(0);

      await page.reload();
      await expect(page.locator(`${COOKIE}.cookie-consent--visible`)).toHaveCount(0);
      await expect(page.locator(`${WELCOME}.active`)).toHaveCount(0);
    });
  });
}

for (const lang of LOCALES) {
  test(`welcome copy follows ${lang} after language selection`, async ({ page }) => {
    const titles = {
      en: /Your booking creates local impact/,
      es: /Tu reserva genera impacto local/,
      pt: /Sua reserva gera impacto local/
    };
    await page.goto("/");
    await choosePromptLanguage(page, lang);
    await expect(page.locator(`${WELCOME}.active`)).toBeVisible();
    await expect(page.locator(`${WELCOME} h2`)).toHaveText(titles[lang]);
  });
}
