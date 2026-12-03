const { test, expect } = require("./fixtures");
const {
  COPY,
  CAMPAIGN_SEARCH,
  CAMPAIGN_HASH,
  expectCampaignAttribution,
  installTrackingProbe,
  readTrackingLog,
  gtagConfigs,
  seedChosenLanguage,
  openHome,
  revealHomeKayakCard,
  expectLocalizedHome,
  simulateNetlifyI18nRedirects,
  openCabal,
  NAV_READY,
  blockCustomerNotifications,
  stubWhatsAppOpener,
  capturedWhatsApp
} = require("./helpers/site");

const WA = {
  en: {
    intro: COPY.en.waIntro,
    ride: "Horseback ride through woodland and lagoon",
    duration: "1 hour",
    dateLabel: "Date",
    timeLabel: "Departure time",
    time: "10:00",
    people: "People",
    transportLabel: "Round-trip transport",
    transportYes: "Yes (+USD 35 round trip · up to 4 guests)",
    total: "Total",
    fallback: "Please share payment instructions to confirm this booking."
  },
  es: {
    intro: COPY.es.waIntro,
    ride: "Cabalgata por el Monte y la Laguna",
    duration: "1 hora",
    dateLabel: "Fecha",
    timeLabel: "Horario",
    time: "10:00 hs",
    people: "Personas",
    transportLabel: "Transporte ida y vuelta",
    transportYes: "Sí (+USD 35 ida y vuelta · hasta 4 personas)",
    total: "Total",
    fallback: "Por favor compartan instrucciones de pago para confirmar esta reserva."
  },
  pt: {
    intro: COPY.pt.waIntro,
    ride: "Cavalgada pelo bosque e a lagoa",
    duration: "1 hora",
    dateLabel: "Data",
    timeLabel: "Horário",
    time: "10:00 h",
    people: "Pessoas",
    transportLabel: "Transporte ida e volta",
    transportYes: "Sim (+USD 35 ida e volta · até 4 pessoas)",
    total: "Total",
    fallback: "Por favor, compartilhe instruções de pagamento para confirmar esta reserva."
  }
};

function assertCampaignUrl(url) {
  expectCampaignAttribution(url);
}

async function fillUnsavedDraft(page) {
  await page.locator("#cabalCreateBtn").click();
  await expect(page.locator("#popupCabalBooking")).toBeVisible();
  await page.locator("#cabalGuestsPlus").click();
  await page.locator("#cabalGuestsPlus").click();
  await page.locator('input[name="cabalRide"][value="playa"]').check();
  await page.locator('input[name="cabalDeparture"][value="16:00"]').check();
  await page.locator('input[name="cabalTransport"][value="yes"]').check();
  await expect(page.locator("#cabalGuestsValue")).toHaveText("3");
  await expect(page.locator("#cabalPopupLiveTotal")).toContainText("USD 215");
}

function assertWhatsAppPayload(payload, lang, { guests, unit, total, transport }) {
  const copy = WA[lang];
  expect(payload.phone).toBe("59898945542");
  expect(payload.url).toContain("https://wa.me/59898945542");
  const decoded = decodeURIComponent(payload.url.split("text=")[1] || "");
  expect(payload.text).toBe(decoded);
  expect(payload.text).toContain(copy.intro);
  expect(payload.text).toContain("\n\n");
  expect(payload.text).toContain(`${copy.ride}`);
  expect(payload.text).toContain(copy.duration);
  expect(payload.text).toContain(`${copy.dateLabel}:`);
  expect(payload.text).toMatch(/\d{2} [A-Z][a-z]{2} \d{4}/);
  expect(payload.text).toContain(`${copy.timeLabel}: ${copy.time}`);
  expect(payload.text).toContain(`${copy.people}: ${guests} × USD ${unit}`);
  expect(payload.text).toContain(`${copy.transportLabel}:`);
  if (transport) {
    expect(payload.text).toContain(copy.transportYes);
  }
  expect(payload.text).toContain(`${copy.total}: USD ${total}`);
  expect(payload.text).toContain(copy.fallback);
  expect(payload.text).not.toMatch(/plexo|payment-return/i);
}

test.describe("Cabalgata widget restore", () => {
  test("restores an unsaved draft and open popup after a language switch", async ({ page }) => {
    await seedChosenLanguage(page, "en");
    await openCabal(page, "en");
    await fillUnsavedDraft(page);
    expect(await page.evaluate(() => localStorage.getItem("cabal_booking_config"))).toBeNull();

    await page.evaluate(() => {
      const btn = document.querySelector('header .lang-btn[data-lang="es"]');
      if (btn) btn.click();
    });
    await page.waitForURL(/\/es\/actividades\/cabal\/?/);
    const popup = page.locator("#popupCabalBooking");
    await expect(popup).toBeVisible();
    await expect(page.locator("#cabalGuestsValue")).toHaveText("3");
    await expect(page.locator('input[name="cabalRide"][value="playa"]')).toBeChecked();
    await expect(page.locator('input[name="cabalDeparture"][value="16:00"]')).toBeChecked();
    await expect(page.locator('input[name="cabalTransport"][value="yes"]')).toBeChecked();
    await expect(page.locator("#cabalPopupLiveTotal")).toContainText("USD 215");
    expect(await page.evaluate(() => sessionStorage.getItem("cabal_booking_ui"))).toBeNull();
    expect(await page.evaluate(() => localStorage.getItem("cabal_booking_config"))).toBeNull();
    await expect(page.locator("#cabalBookingSummary")).toContainText(
      "Tocá Creá tu experiencia"
    );
  });

  test("keeps a saved selection in the summary after a language switch", async ({ page }) => {
    await seedChosenLanguage(page, "en");
    await openCabal(page, "en");
    await page.locator("#cabalCreateBtn").click();
    await page.locator("#cabalGuestsPlus").click();
    await page.locator('input[name="cabalRide"][value="monte"]').check();
    await page.locator('input[name="cabalTransport"][value="yes"]').check();
    await page.locator("#saveCabalBooking").click();
    await expect(page.locator("#popupCabalBooking")).toBeHidden();
    await expect(page.locator("#cabalBookingSummary")).toContainText("USD 115");

    await page.locator('header .lang-btn[data-lang="pt"]').click();
    await page.waitForURL(/\/pt\/actividades\/cabal\/?/);
    await expect(page.locator("#popupCabalBooking")).toBeHidden();
    await expect(page.locator("#cabalBookingSummary")).toContainText("USD 115");
    await expect(page.locator("#cabalBookingSummary")).toContainText("2");
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("cabal_booking_config")));
    expect(saved).toMatchObject({ ride: "monte", guests: 2, transport: true });
  });
});

test.describe("Language tab isolation and navigation", () => {
  test("two tabs on different locales do not share sacramentoViewLang", async ({
    page,
    context
  }) => {
    await seedChosenLanguage(page, "en");
    await openHome(page, "es");
    const tabB = await context.newPage();
    await tabB.goto("/en/");
    await tabB.locator("h1[data-translate='hero_title']").waitFor();

    expect(await page.evaluate(() => sessionStorage.getItem("sacramentoViewLang"))).toBe("es");
    expect(await tabB.evaluate(() => sessionStorage.getItem("sacramentoViewLang"))).toBe("en");
    expect(await page.evaluate(() => localStorage.getItem("selectedLanguage"))).toBe("en");
    expect(await tabB.evaluate(() => localStorage.getItem("selectedLanguage"))).toBe("en");
    await expect(page.locator("html")).toHaveAttribute("lang", "es");
    await expect(tabB.locator("html")).toHaveAttribute("lang", "en");
    await tabB.close();
  });

  test("refresh keeps the URL locale and does not rewrite selectedLanguage", async ({ page }) => {
    await seedChosenLanguage(page, "en");
    await openHome(page, "pt");
    await page.reload();
    await expect(page).toHaveURL(/\/pt\/(?:\?.*)?(?:#.*)?$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "pt");
    expect(await page.evaluate(() => localStorage.getItem("selectedLanguage"))).toBe("en");
    expect(await page.evaluate(() => sessionStorage.getItem("sacramentoViewLang"))).toBe("pt");
  });

  test("legacy kayak and back-home stay on the active view language", async ({ page }) => {
    await simulateNetlifyI18nRedirects(page);
    await seedChosenLanguage(page, "en");
    await openHome(page, "es");
    const card = await revealHomeKayakCard(page);
    await expect(card).toBeVisible();
    const kayak = card.locator("a.btn").first();
    const href = await kayak.getAttribute("href");
    expect(href).toMatch(/\/es\/actividades\/kayak\/?$/);
    expect(href).not.toContain("sacramento_lang");
    expect(await kayak.getAttribute("rel")).toMatch(/noopener/);
    expect(await kayak.getAttribute("target")).toBe("_blank");

    const popupPromise = page.waitForEvent("popup");
    await kayak.click();
    const activity = await popupPromise;
    await simulateNetlifyI18nRedirects(activity);
    await activity.waitForURL(/\/es\/actividades\/kayak\/?$/i, NAV_READY);
    await expect(activity.locator("html")).toHaveAttribute("lang", "es");

    const logo = activity.locator("a.logo");
    await expect(logo).toHaveAttribute("href", /\/es\/(?:\?.*)?(?:#.*)?$/);
    expect(await logo.getAttribute("href")).not.toMatch(/sacramento_lang=/);
    await logo.click();
    await expectLocalizedHome(activity, "es");
    expect(await activity.evaluate(() => localStorage.getItem("selectedLanguage"))).toBe("en");
    expect(await activity.evaluate(() => sessionStorage.getItem("sacramentoViewLang"))).toBe("es");
    await activity.close();
  });
});

test.describe("Campaign attribution", () => {
  test("keeps UTM, gclid, fbclid and hash when choosing a language", async ({ page }) => {
    await page.goto(`/${CAMPAIGN_SEARCH}${CAMPAIGN_HASH}`);
    await page.locator('#sacramentoLanguagePrompt [data-lang="es"]').click();
    await page.waitForURL(/\/es\//);
    assertCampaignUrl(page.url());
  });

  test("keeps campaign params on the returning-user gateway redirect", async ({ page }) => {
    await seedChosenLanguage(page, "pt");
    await page.goto(`/${CAMPAIGN_SEARCH}${CAMPAIGN_HASH}`);
    await page.waitForURL(/\/pt\//);
    assertCampaignUrl(page.url());
  });

  test("keeps campaign params when switching language in the header", async ({ page }) => {
    await seedChosenLanguage(page, "en");
    await page.goto(`/en/${CAMPAIGN_SEARCH}${CAMPAIGN_HASH}`);
    await page.locator('header .lang-btn[data-lang="es"]').click();
    await page.waitForURL(/\/es\//);
    assertCampaignUrl(page.url());
  });
});

test.describe("Tracking probes", () => {
  test("single localized home load records one gtag config and one pixel PageView", async ({
    page
  }) => {
    await installTrackingProbe(page);
    await seedChosenLanguage(page, "en");
    await page.goto("/en/");
    await page.locator("h1[data-translate='hero_title']").waitFor();
    await expect.poll(async () => gtagConfigs(await readTrackingLog(page)).length).toBe(1);
    const log = await readTrackingLog(page);
    const pixelViews = log.filter(
      (row) =>
        row.source === "fbq" &&
        Array.isArray(row.args) &&
        (row.args[0] === "track" || row.args[0] === "init")
    );
    expect(pixelViews.filter((row) => row.args[0] === "init").length).toBeLessThanOrEqual(1);
    await expect
      .poll(async () => {
        const rows = await readTrackingLog(page);
        return rows.filter(
          (row) =>
            row.source === "fbq" &&
            Array.isArray(row.args) &&
            (row.args[1] === "PageView" || row.args[0] === "track")
        ).length;
      })
      .toBeGreaterThan(0);
  });

  test("gateway redirect with a saved preference is a client navigation, not a second explicit choice", async ({
    page
  }) => {
    await installTrackingProbe(page);
    await seedChosenLanguage(page, "es");
    await page.goto("/");
    await page.waitForURL(/\/es\//);
    const log = await readTrackingLog(page);
    expect(gtagConfigs(log).length).toBe(1);
    expect(page.url()).toContain("/es/");
  });
});

test.describe("Cabalgata WhatsApp copy", () => {
  for (const lang of ["en", "es", "pt"]) {
    test(`builds the ${lang} WhatsApp message without sending it`, async ({ page }) => {
      test.setTimeout(30_000);
      const capture = {};
      await seedChosenLanguage(page, lang);
      await blockCustomerNotifications(page, capture);
      await openCabal(page, lang);
      await stubWhatsAppOpener(page);
      await page.locator("#cabalCreateBtn").click();
      await page.locator("#cabalGuestsPlus").click();
      await page.locator('input[name="cabalRide"][value="monte"]').check();
      await page.locator('input[name="cabalTransport"][value="yes"]').check();
      await page.locator("#saveCabalBooking").click();
      await stubWhatsAppOpener(page);
      await page.locator("#cabalBookingSummary a.total-btn").click();
      await expect.poll(async () => (await capturedWhatsApp(page)).length).toBeGreaterThan(0);
      const payload = (await capturedWhatsApp(page)).at(-1);
      assertWhatsAppPayload(payload, lang, {
        guests: 2,
        unit: 40,
        total: 115,
        transport: true
      });
    });
  }

  test("WhatsApp message follows the page language after restoring the widget", async ({
    page
  }) => {
    test.setTimeout(30_000);
    const capture = {};
    await seedChosenLanguage(page, "en");
    await blockCustomerNotifications(page, capture);
    await openCabal(page, "en");
    await page.locator("#cabalCreateBtn").click();
    await page.locator("#cabalGuestsPlus").click();
    await page.locator('input[name="cabalRide"][value="monte"]').check();
    await page.locator('input[name="cabalTransport"][value="yes"]').check();
    await page.locator("#saveCabalBooking").click();
    await page.locator('header .lang-btn[data-lang="es"]').click();
    await page.waitForURL(/\/es\/actividades\/cabal\/?/);
    await expect(page.locator("#cabalBookingSummary")).toContainText("USD 115");
    await stubWhatsAppOpener(page);
    await page.locator("#cabalBookingSummary a.total-btn").click();
    await expect.poll(async () => (await capturedWhatsApp(page)).length).toBeGreaterThan(0);
    const payload = (await capturedWhatsApp(page)).at(-1);
    assertWhatsAppPayload(payload, "es", {
      guests: 2,
      unit: 40,
      total: 115,
      transport: true
    });
  });
});
