const { test, expect } = require("./fixtures");
const {
  seedChosenLanguage,
  openExperience,
  openHome,
  revealHomeKayakCard,
  isRemotePreview,
  stubWhatsAppOpener,
  capturedWhatsApp,
  CAMPAIGN_SEARCH,
  CAMPAIGN_HASH,
  expectCampaignAttribution
} = require("./helpers/site");
const { interceptPayments, CHECKOUT_URL } = require("./helpers/payments");

const ORIGIN = "https://sacraadventures.com";
const LOCALES = ["en", "es", "pt"];
const VIEWPORTS = [
  { id: "desktop", width: 1440, height: 900 },
  { id: "mobile", width: 390, height: 844 }
];

const EXPERIENCES = [
  {
    slug: "kayak",
    title: {
      en: /Kayak Experience in Colonia del Sacramento/,
      es: /Paseo en Kayak en Colonia del Sacramento/,
      pt: /Passeio de Caiaque em Colonia del Sacramento/
    },
    h1: "kayak_experience_name",
    meta: "kayak_meta_description",
    create: "#kayakCreateBtn",
    price: /USD 80/
  },
  {
    slug: "mate",
    title: {
      en: /Traditional Mate Experience/,
      es: /Experiencia Tradicional de Mate/,
      pt: /Experiência tradicional de mate/
    },
    h1: "mateonly_title",
    meta: "mate_meta_description",
    create: "#mateCreateBtn",
    price: /USD 40/
  },
  {
    slug: "bike",
    title: {
      en: /Guided Bike Tour in Colonia del Sacramento/,
      es: /Tour en bicicleta guiado en Colonia del Sacramento/,
      pt: /Passeio de bicicleta guiado em Colonia del Sacramento/
    },
    h1: "bike_title",
    meta: "bike_meta_description",
    create: "#createBikeGroupBtn",
    price: /USD 60/
  },
  {
    slug: "walkingtour",
    title: {
      en: /Guided Historic Quarter Walking Tour/,
      es: /Tour Guiado por el Barrio Histórico/,
      pt: /Tour guiado pelo Centro Histórico/
    },
    h1: "historic_title",
    meta: "walking_meta_description",
    create: "#createMenuBtn",
    price: /USD 18|USD 20/
  }
];

test.describe("Stage 1 prerendered HTML without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test.beforeEach(() => {
    if (isRemotePreview()) {
      test.info().annotations.push({
        type: "debt",
        description:
          "Netlify Deploy Preview serves a JS challenge interstitial when JavaScript is disabled"
      });
      test.skip();
    }
  });

  for (const exp of EXPERIENCES) {
    for (const lang of LOCALES) {
      test(`${exp.slug} ${lang} HTML is translated without JS`, async ({ page }) => {
        await page.goto(`/${lang}/actividades/${exp.slug}/`);
        await expect(page.locator("html")).toHaveAttribute("lang", lang);
        await expect(page).toHaveTitle(exp.title[lang]);
        await expect(page.locator(`h1[data-translate='${exp.h1}']`)).toBeVisible();
        await expect(page.locator(`meta[name="description"]`)).toHaveAttribute(
          "content",
          /.{40,}/
        );
        await expect(page.locator(exp.create)).toBeVisible();
      });
    }
  }
});

test.describe("Stage 1 SEO tags", () => {
  for (const exp of EXPERIENCES) {
    test(`${exp.slug} canonical and reciprocal hreflang`, async ({ request }) => {
      for (const lang of LOCALES) {
        const html = await (await request.get(`/${lang}/actividades/${exp.slug}/`)).text();
        expect(html).toContain(
          `href="${ORIGIN}/${lang}/actividades/${exp.slug}/" rel="canonical"`
        );
        expect(html).toContain(`href="${ORIGIN}/en/actividades/${exp.slug}/" hreflang="en"`);
        expect(html).toContain(`href="${ORIGIN}/es/actividades/${exp.slug}/" hreflang="es"`);
        expect(html).toContain(`href="${ORIGIN}/pt/actividades/${exp.slug}/" hreflang="pt"`);
        expect(html).toContain(
          `href="${ORIGIN}/en/actividades/${exp.slug}/" hreflang="x-default"`
        );
        expect(html).toContain("tracking-consent.js");
        expect(html).not.toMatch(/<script async src="https:\/\/www\.googletagmanager\.com\/gtag/);
        expect(html).toContain(`data-translate-content="${exp.meta}"`);
      }
    });
  }
});

test.describe("Stage 1 navigation and assets", () => {
  for (const viewport of VIEWPORTS) {
    test.describe(viewport.id, () => {
      test.use({ viewport: { width: viewport.width, height: viewport.height } });
      for (const exp of EXPERIENCES) {
        test(`${exp.slug} loads in EN with price and create control`, async ({ page }) => {
          const jsErrors = [];
          page.on("pageerror", (error) => jsErrors.push(error.message));
          await seedChosenLanguage(page, "en");
          await interceptPayments(page);
          await openExperience(page, exp.slug, "en");
          await expect(page.locator(`h1[data-translate='${exp.h1}']`)).toBeVisible();
          await expect(page.locator("body")).toContainText(exp.price);
          await expect(page.locator(exp.create)).toBeVisible();
          const logo = page.locator("a.logo");
          await expect(logo).toHaveAttribute("href", /\/en\/(?:\?.*)?(?:#.*)?$/);
          expect(jsErrors, jsErrors.join("\n")).toEqual([]);
        });
      }
    });
  }

  test("language switch keeps campaign params on kayak", async ({ page }) => {
    await seedChosenLanguage(page, "en");
    await page.goto(`/en/actividades/kayak/${CAMPAIGN_SEARCH}${CAMPAIGN_HASH}`);
    await page.locator('header .lang-btn[data-lang="es"]').click();
    await page.waitForURL(/\/es\/actividades\/kayak\/?/);
    expectCampaignAttribution(page.url());
    await expect(page.locator("html")).toHaveAttribute("lang", "es");
  });

  test("home kayak card points at the localized URL", async ({ page }) => {
    await seedChosenLanguage(page, "en");
    await openHome(page, "pt");
    const card = await revealHomeKayakCard(page);
    const href = await card.locator("a.btn").first().getAttribute("href");
    expect(href).toMatch(/\/pt\/actividades\/kayak\/?$/);
  });
});

async function expectMockedResolve(capture, { experience, amount, people }) {
  await expect.poll(() => capture.resolvePosts.length).toBeGreaterThan(0);
  const post = capture.resolvePosts[0];
  expect(post.url).toMatch(/\/api\/payments\/resolve/);
  expect(post.url).not.toMatch(/plexo/i);
  expect(post.payload).toMatchObject({ experience, amount, currency: "USD", people });
}

test.describe("Stage 1 mocked checkout isolation", () => {
  test("kayak reserve posts guests, time, transport extra, WhatsApp and mock checkout", async ({
    page
  }) => {
    test.setTimeout(45_000);
    const capture = await interceptPayments(page, { resolveBody: { paymentUrl: CHECKOUT_URL } });
    await seedChosenLanguage(page, "en");
    await openExperience(page, "kayak", "en");
    await stubWhatsAppOpener(page);
    await page.locator("#kayakCreateBtn").click();
    await page.locator("#popupKayakBooking").waitFor({ state: "visible" });
    await page.locator('input[name="kayakDeparture"][value="14:00"]').check();
    await page.locator("#kayakGuestsPlus").click();
    await page.locator('input[name="kayakTransport"][value="yes"]').check();
    await page.locator("#saveKayakBooking").click();
    await expect(page.locator("#kayakBookingSummary")).toContainText("USD 210");
    const popupPromise = page.waitForEvent("popup");
    await page.locator("#kayakFooterReserve").click();
    await popupPromise.catch(() => null);
    await expectMockedResolve(capture, { experience: "kayak", amount: 210, people: 2 });
    const wa = await capturedWhatsApp(page);
    expect(wa[0]?.text).toMatch(/14:00/);
    expect(wa[0]?.text).toMatch(/People:\s*2/);
    expect(wa[0]?.text).toMatch(/USD 210/);
    expect(wa[0]?.text).toMatch(/checkout\.example\.test/);
  });

  test("mate reserve posts guests, time, WhatsApp and mock checkout", async ({ page }) => {
    test.setTimeout(45_000);
    const capture = await interceptPayments(page, { resolveBody: { paymentUrl: CHECKOUT_URL } });
    await seedChosenLanguage(page, "en");
    await openExperience(page, "mate", "en");
    await stubWhatsAppOpener(page);
    await page.locator("#mateCreateBtn").click();
    await page.locator("#popupMateExperience").waitFor({ state: "visible" });
    await page.locator('input[name="mateExpTime"][value="12:00"]').check();
    await page.locator("#mateGuestsPlus").click();
    await expect(page.locator("#saveMateExperience")).toBeEnabled();
    await page.locator("#saveMateExperience").click();
    await expect(page.locator("#mateExperienceSummary")).toContainText("USD 80");
    const popupPromise = page.waitForEvent("popup");
    await page.locator("#mateBookBtn").click();
    await popupPromise.catch(() => null);
    await expectMockedResolve(capture, { experience: "mate", amount: 80, people: 2 });
    const wa = await capturedWhatsApp(page);
    expect(wa[0]?.text).toMatch(/12:00/);
    expect(wa[0]?.text).toMatch(/People:\s*2/);
    expect(wa[0]?.text).toMatch(/USD 80/);
    expect(wa[0]?.text).toMatch(/checkout\.example\.test/);
  });

  test("bike reserve posts duration, extra preference, passengers, WhatsApp and mock checkout", async ({
    page
  }) => {
    test.setTimeout(45_000);
    const capture = await interceptPayments(page, { resolveBody: { paymentUrl: CHECKOUT_URL } });
    await seedChosenLanguage(page, "en");
    await openExperience(page, "bike", "en");
    await stubWhatsAppOpener(page);
    await page.locator("#createBikeGroupBtn").click();
    await page.locator("#popupBikeGroup").waitFor({ state: "visible" });
    await page.locator('input[name="bikeTourRoute"][value="Long route 2hs"]').check();
    await page.locator('input[value="Include scenic photo stops"]').check();
    await page.locator("#saveBikeGroup").click();
    await page.locator('#bikeOrderSummary [data-action="plus-person"]').click();
    await expect(page.locator("#bikeOrderSummary")).toContainText("USD 120");
    const popupPromise = page.waitForEvent("popup");
    await page.locator("#bookWithOrder").click();
    await popupPromise.catch(() => null);
    await expectMockedResolve(capture, { experience: "bike", amount: 120, people: 2 });
    const wa = await capturedWhatsApp(page);
    expect(wa[0]?.text).toMatch(/People:\s*2/);
    expect(wa[0]?.text).toMatch(/USD 120/);
    expect(wa[0]?.text).toMatch(/2hs|2 hr|Long/i);
    expect(wa[0]?.text).toMatch(/checkout\.example\.test/);
  });

  test("walking tour reserve posts date-picker, time, mate extra, WhatsApp and mock checkout", async ({
    page
  }) => {
    test.setTimeout(45_000);
    const capture = await interceptPayments(page, { resolveBody: { paymentUrl: CHECKOUT_URL } });
    await seedChosenLanguage(page, "en");
    await openExperience(page, "walkingtour", "en");
    await stubWhatsAppOpener(page);
    const visitDate = await page.evaluate(() => {
      const input = document.getElementById("walkingTourVisitDate");
      const min = input.min || "";
      const d = new Date();
      d.setDate(d.getDate() + 3);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
        d.getDate()
      ).padStart(2, "0")}`;
      const value = min && iso < min ? min : iso;
      input.value = value;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return value;
    });
    await expect(page.locator("#walkingTourVisitDate")).toHaveValue(visitDate);
    await page.locator("#createMenuBtn").click();
    await page.locator("#popupBruma").waitFor({ state: "visible" });
    await page.locator('input[name="walkingTourDepartureTime"][value="14:00"]').check();
    await page.locator("#saveMenu").click();
    await page.locator('#orderSummary [data-action="plus-person"]').click();
    await page.locator('#orderSummary [data-action="toggle-mate"]').click();
    await expect(page.locator("#orderSummary")).toContainText("USD 76");
    const popupPromise = page.waitForEvent("popup");
    await page.locator("#bookWithOrder").click();
    await popupPromise.catch(() => null);
    await expectMockedResolve(capture, { experience: "walkingtour", amount: 76, people: 2 });
    const wa = await capturedWhatsApp(page);
    expect(wa[0]?.text).toMatch(/14:00/);
    expect(wa[0]?.text).toMatch(/People:\s*2/);
    expect(wa[0]?.text).toMatch(/USD 76/);
    expect(wa[0]?.text).toMatch(/Mate/i);
    expect(wa[0]?.text).toMatch(/checkout\.example\.test/);
  });
});
