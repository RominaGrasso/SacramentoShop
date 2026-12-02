const { test, expect } = require("./fixtures");
const {
  COPY,
  seedChosenLanguage,
  blockCustomerNotifications,
  stubWhatsAppOpener,
  capturedWhatsApp,
  openHome,
  openCabal
} = require("./helpers/site");

test.describe("Cabalgata baseline", () => {
  test.beforeEach(async ({ page }) => {
    await seedChosenLanguage(page, "en");
  });

  test("navigates from home to cabalgata", async ({ page }) => {
    await openHome(page);
    const card = page.locator("#home-cabal-card");
    await expect(card).toBeVisible();

    const explore = card.locator("a.btn[href*='actividades/cabal']");
    const popupPromise = page.waitForEvent("popup");
    await explore.click();
    const cabalPage = await popupPromise;
    await cabalPage.waitForLoadState("domcontentloaded");

    await expect(cabalPage).toHaveURL(/\/en\/actividades\/cabal\/?$/);
    await expect(cabalPage.locator("#cabalCreateBtn")).toBeVisible();
    await expect(cabalPage.locator("[data-translate='cabal_about_heading']")).toHaveText(
      COPY.en.cabalHeading
    );
    await cabalPage.close();
  });

  test("translates static page copy and dynamic booking summary", async ({ page }) => {
    await openCabal(page);
    const heading = page.locator("[data-translate='cabal_about_heading']");
    await expect(heading).toHaveText(COPY.en.cabalHeading);

    await page.locator("#cabalCreateBtn").click();
    const dialog = page.locator("#popupCabalBooking");
    await expect(dialog).toBeVisible();
    await page.locator("#cabalGuestsPlus").click();
    await expect(page.locator("#cabalGuestsValue")).toHaveText("2");
    await expect(page.locator("#cabalPopupLiveTotal")).toContainText("USD 80");
    await page.locator("#saveCabalBooking").click();
    await expect(dialog).toBeHidden();
    await expect(page.locator("#cabalBookingSummary")).toContainText("USD 80");

    await page.locator('header .lang-btn[data-lang="es"]').click();
    await page.waitForURL(/\/es\/actividades\/cabal\/?$/);
    await expect(page.locator("[data-translate='cabal_about_heading']")).toHaveText(
      COPY.es.cabalHeading
    );
    await expect(page.locator("#cabalCreateBtn")).toHaveText("Creá tu experiencia");

    await page.locator('header .lang-btn[data-lang="pt"]').click();
    await page.waitForURL(/\/pt\/actividades\/cabal\/?$/);
    await expect(page.locator("[data-translate='cabal_about_heading']")).toHaveText(
      COPY.pt.cabalHeading
    );
  });

  test("opens the booking form", async ({ page }) => {
    await openCabal(page);
    await page.locator("#cabalCreateBtn").click();
    const dialog = page.locator("#popupCabalBooking");
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("aria-hidden", "false");
    await expect(dialog.locator("#cabalPopupTitle")).toBeVisible();
    await expect(dialog.locator('input[name="cabalRide"][value="monte"]')).toBeChecked();
    await expect(dialog.locator("#saveCabalBooking")).toBeVisible();
  });

  test("updates guest count and live price", async ({ page }) => {
    await openCabal(page);
    await page.locator("#cabalCreateBtn").click();
    const live = page.locator("#cabalPopupLiveTotal");

    await expect(page.locator("#cabalGuestsValue")).toHaveText("1");
    await expect(live).toContainText("USD 40");

    await page.locator("#cabalGuestsPlus").click();
    await page.locator("#cabalGuestsPlus").click();
    await expect(page.locator("#cabalGuestsValue")).toHaveText("3");
    await expect(live).toContainText("USD 120");
    await expect(live).toContainText("3 × USD 40");

    await page.locator('input[name="cabalRide"][value="playa"]').check();
    await expect(live).toContainText("USD 180");
    await expect(live).toContainText("3 × USD 60");

    await page.locator('input[name="cabalTransport"][value="yes"]').check();
    await expect(live).toContainText("USD 215");
    await expect(live).toContainText("+ USD 35");

    await page.locator("#cabalGuestsMinus").click();
    await expect(page.locator("#cabalGuestsValue")).toHaveText("2");
    await expect(live).toContainText("USD 155");
  });

  test("builds the WhatsApp booking link and message without sending it", async ({ page }) => {
    test.setTimeout(30_000);
    const capture = {};
    await blockCustomerNotifications(page, capture);
    await openCabal(page);
    await stubWhatsAppOpener(page);

    await page.locator("#cabalCreateBtn").click();
    await page.locator("#cabalGuestsPlus").click();
    await page.locator('input[name="cabalRide"][value="monte"]').check();
    await page.locator('input[name="cabalTransport"][value="yes"]').check();
    await page.locator("#saveCabalBooking").click();

    await stubWhatsAppOpener(page);
    await page.locator("#cabalBookingSummary a.total-btn").click();

    await expect
      .poll(async () => (await capturedWhatsApp(page)).length)
      .toBeGreaterThan(0);

    const payloads = await capturedWhatsApp(page);
    const payload = payloads[payloads.length - 1];
    expect(payload.phone).toMatch(/59898945542/);
    expect(payload.text).toContain(COPY.en.waIntro);
    expect(payload.text).toContain("2");
    expect(payload.text).toContain("USD 115");
    expect(payload.url).toContain("https://wa.me/59898945542");
    expect(decodeURIComponent(payload.url)).toContain(COPY.en.waIntro);
    expect(capture.paymentUrls.length).toBeGreaterThan(0);
  });

  test("returns from cabalgata to home", async ({ page }) => {
    await openCabal(page);
    await page.locator("a.btn.secondary[href$='/en/']").click();
    await expect(page).toHaveURL(/\/en\/(?:\?.*)?(?:#.*)?$/);
    await expect(page.locator("h1[data-translate='hero_title']")).toBeVisible();
  });

  test("loads essential images and assets", async ({ page }) => {
    const failed = [];
    page.on("response", (response) => {
      const url = response.url();
      const isEssential =
        /(\/Styles\/styles\.css|\/Home\/index\.js|\/Assets\/images\/(cab7\.jpeg|sacramento-logo))/.test(
          url
        );
      if (isEssential && response.status() >= 400) {
        failed.push(`${response.status()} ${url}`);
      }
    });

    await openHome(page);
    const homeLogo = page.locator("header .logo img");
    await expect(homeLogo).toBeVisible();
    expect(await homeLogo.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);

    const cabalCover = page.locator("#home-cabal-card .carousel-track img").first();
    await cabalCover.scrollIntoViewIfNeeded();
    await expect(cabalCover).toBeVisible();
    expect(await cabalCover.evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true);

    await openCabal(page);
    const gallery = page.locator(".gallery-grid img").first();
    await expect(gallery).toBeVisible();
    expect(await gallery.evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true);
    expect(failed).toEqual([]);
  });
});
