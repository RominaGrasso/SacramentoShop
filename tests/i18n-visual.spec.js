const fs = require("fs");
const path = require("path");
const { test, expect } = require("./fixtures");
const { seedChosenLanguage, openHome, openCabal } = require("./helpers/site");

const OUT_DIR = path.join(__dirname, "..", "test-results", "poc-visual");

function savePath(name) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  return path.join(OUT_DIR, name);
}

const viewports = [
  { id: "desktop", width: 1440, height: 900 },
  { id: "mobile", width: 390, height: 844 }
];

test.describe("i18n PoC visual snapshots", () => {
  for (const viewport of viewports) {
    test.describe(viewport.id, () => {
      test.use({ viewport: { width: viewport.width, height: viewport.height } });

      test(`language selector on ${viewport.id}`, async ({ page }) => {
        await page.goto("/");
        await expect(page.locator("#sacramentoLanguagePrompt")).toBeVisible();
        await page.screenshot({
          path: savePath(`selector-${viewport.id}.png`),
          fullPage: true
        });
      });

      test(`home EN on ${viewport.id}`, async ({ page }) => {
        await seedChosenLanguage(page, "en");
        await openHome(page, "en");
        await page.screenshot({
          path: savePath(`home-en-${viewport.id}.png`),
          fullPage: true
        });
      });

      test(`romantic EN on ${viewport.id}`, async ({ page }) => {
        await seedChosenLanguage(page, "en");
        await page.goto("/en/actividades/romantic/");
        await expect(page.locator("h1").first()).toBeVisible();
        await page.screenshot({
          path: savePath(`romantic-en-${viewport.id}.png`),
          fullPage: true
        });
      });

      test(`barbot PT on ${viewport.id}`, async ({ page }) => {
        await seedChosenLanguage(page, "pt");
        await page.goto("/pt/actividades/barbot/");
        await expect(page.locator("h1").first()).toBeVisible();
        await page.screenshot({
          path: savePath(`barbot-pt-${viewport.id}.png`),
          fullPage: true
        });
      });

      test(`cabalgata popup on ${viewport.id}`, async ({ page }) => {
        await seedChosenLanguage(page, "en");
        await openCabal(page, "en");
        await page.locator("#cabalCreateBtn").click();
        await expect(page.locator("#popupCabalBooking")).toBeVisible();
        await page.screenshot({
          path: savePath(`cabal-popup-en-${viewport.id}.png`),
          fullPage: true
        });
      });
    });
  }
});
