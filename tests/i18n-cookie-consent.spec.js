const fs = require("fs");
const path = require("path");
const { test, expect } = require("./fixtures");
const {
  COPY,
  seedLanguagePreference,
  choosePromptLanguage,
  dismissWelcomeIfPresent,
  openHome
} = require("./helpers/site");

const COOKIE_DELAY_MS = 8000;
const LOCALES = ["en", "es", "pt"];
const VIEWPORTS = [
  { id: "desktop", width: 1440, height: 900 },
  { id: "mobile", width: 390, height: 844 }
];

const ACCEPT_COPY = { en: "Accept", es: "Aceptar", pt: "Aceitar" };
const REJECT_COPY = { en: "Reject", es: "Rechazar", pt: "Recusar" };

function cookieSource() {
  return fs.readFileSync(path.join(__dirname, "..", "Home", "cookie-consent.js"), "utf8");
}

async function waitForCookieConsentScript(page) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await page.evaluate(() => typeof window.sacramentoOpenCookiePreferences === "function")) {
      return;
    }
    try {
      await page.clock.fastForward(50);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error("cookie consent script did not initialize");
}

test("cookie banner delay remains 8000ms as on main", () => {
  expect(cookieSource()).toMatch(/var DELAY_MS = 8000;/);
});

for (const viewport of VIEWPORTS) {
  test.describe(`cookie notice ${viewport.id}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("does not show the banner on the language gateway", async ({ page }) => {
      await page.clock.install();
      await page.goto("/");
      await expect(page.locator("#sacramentoLanguagePrompt")).toBeVisible();
      await expect(page.locator("#cookie-consent")).toHaveCount(0);
      await page.clock.fastForward(COOKIE_DELAY_MS + 250);
      await expect(page.locator("#cookie-consent")).toHaveCount(0);
      await expect(page.locator("#sacramentoLanguagePrompt")).toBeVisible();
    });

    test("new user starts the delay only after reaching the commercial home", async ({ page }) => {
      await page.clock.install();
      await page.goto("/");
      await expect(page.locator("#sacramentoLanguagePrompt")).toBeVisible();
      await expect(page.locator("#cookie-consent")).toHaveCount(0);
      await choosePromptLanguage(page, "en");
      await page.locator("h1[data-translate='hero_title']").waitFor();
      await dismissWelcomeIfPresent(page);
      await waitForCookieConsentScript(page);
      await expect(page.locator("#cookie-consent")).toHaveCount(0);
      await page.clock.fastForward(COOKIE_DELAY_MS);
      await expect(page.locator("#cookie-consent")).toBeVisible();
      await expect(page.locator("#cookie-consent .cookie-consent__btn--accept")).toHaveText(
        ACCEPT_COPY.en
      );
    });

    for (const lang of LOCALES) {
      test(`direct /${lang}/ waits ${COOKIE_DELAY_MS}ms before showing ${lang} copy`, async ({
        page
      }) => {
        await page.clock.install();
        await seedLanguagePreference(page, { lang, chosen: true });
        await page.goto(`/${lang}/`);
        await page.locator("h1[data-translate='hero_title']").waitFor();
        await waitForCookieConsentScript(page);
        await expect(page.locator("#cookie-consent")).toHaveCount(0);
        await page.clock.fastForward(COOKIE_DELAY_MS);
        await expect(page.locator("#cookie-consent")).toBeVisible();
        await expect(page.locator("#cookie-consent .cookie-consent__btn--accept")).toHaveText(
          ACCEPT_COPY[lang]
        );
        await expect(page.locator("#cookie-consent .cookie-consent__btn--reject")).toHaveText(
          REJECT_COPY[lang]
        );
      });

      test(`saved ${lang} consent is not shown again after delay, reload or language switch`, async ({
        page
      }) => {
        await page.clock.install();
        await seedLanguagePreference(page, { lang, chosen: true, cookies: "accepted" });
        await page.goto(`/${lang}/`);
        await page.locator("h1[data-translate='hero_title']").waitFor();
        await waitForCookieConsentScript(page);
        await page.clock.fastForward(COOKIE_DELAY_MS + 250);
        await expect(page.locator("#cookie-consent")).toHaveCount(0);

        await page.reload();
        await page.locator("h1[data-translate='hero_title']").waitFor();
        await waitForCookieConsentScript(page);
        await page.clock.fastForward(COOKIE_DELAY_MS + 250);
        await expect(page.locator("#cookie-consent")).toHaveCount(0);

        const next = lang === "en" ? "es" : "en";
        await page.locator(`header .lang-btn[data-lang="${next}"]`).click();
        await page.waitForURL(new RegExp(`/${next}/`));
        await expect(page.locator("h1[data-translate='hero_title']")).toHaveText(COPY[next].hero);
        await waitForCookieConsentScript(page);
        await page.clock.fastForward(COOKIE_DELAY_MS + 250);
        await expect(page.locator("#cookie-consent")).toHaveCount(0);
      });
    }
  });
}

test("technical consent update runs from cookie-consent init without waiting for the banner", async ({
  page
}) => {
  await page.addInitScript(() => {
    window.dataLayer = window.dataLayer || [];
    window.__SACRAMENTO_TRACKING_LOG__ = [];
    const orig = window.dataLayer.push.bind(window.dataLayer);
    window.dataLayer.push = function () {
      window.__SACRAMENTO_TRACKING_LOG__.push(Array.from(arguments));
      return orig.apply(window.dataLayer, arguments);
    };
  });
  await seedLanguagePreference(page, { lang: "es", chosen: true, cookies: "rejected" });
  await openHome(page, "es");
  await expect.poll(async () => {
    const log = await page.evaluate(() => window.__SACRAMENTO_TRACKING_LOG__ || []);
    return log.some((args) => {
      const first = args[0];
      const command = first && typeof first === "object" && "0" in first ? first[0] : first;
      return command === "consent";
    });
  }).toBeTruthy();
  await expect(page.locator("#cookie-consent")).toHaveCount(0);
});
