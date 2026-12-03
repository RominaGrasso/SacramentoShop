const { test, expect } = require("./fixtures");
const { seedChosenLanguage, openExperience, stubWhatsAppOpener } = require("./helpers/site");
const { interceptPayments, CHECKOUT_URL } = require("./helpers/payments");
const EXPECTED = require("./helpers/stage2-checkout-expected");
const {
  completeLowestCheckout,
  expectMockedCheckout,
  stubCheckoutHost
} = require("./helpers/stage2-checkout");

const PAYMENT = {
  "asado-boat": { create: "#createMenuBtnAsado", book: "#bookNowBottom" },
  barbot: { create: "#createBarbotTourBtn", book: "#bookNowBottomBarbotTour" },
  "barbot-brewpub": { create: "#barbotCreateBtn", book: "#barbotReserveBtn, a.btn" },
  "bodega-boutique": { create: "#createMenuBtnBodegaBoutique", book: "#bookNowBottomBodegaBoutique" },
  bruma: { create: "#createMenuBtn", book: "#bookNowBottom" },
  candombe: { create: "#createMenuBtnCandombe, #candombeCreateBtn, button.primary-btn", book: "#bookNowBottomCandombe, #bookWithOrderCandombe" },
  chivito: { create: "#createMenuBtnChivito", book: "#bookNowBottomChivito" },
  "colonia-wellness": { create: "#wellnessCreateBtn", book: "#wellnessBookBtn, a.btn" },
  "experiencia-bodega": { create: "#createMenuBtnExpBodega, #createMenuBtn", book: "#bookNowBottomExpBodega, #bookNowBottom" },
  food1: { create: "#createMenuBtn", book: "#bookNowBottom" },
  "fullday-colonia": { create: "#createFulldayColoniaBtn", book: "#bookNowBottom, a.btn" },
  "golden-mile": { create: "#createMenuBtnGoldenMile, #createMenuBtn", book: "#bookNowBottomGoldenMile, #bookNowBottom" },
  golfcart: { create: "#createMenuBtnGolfcart", book: "#bookNowBottomGolfcart" },
  "historic-lasliebres": { create: '[id="createMenuBtnHistoricrestaurante boutique"]', book: "#bookNowBottomHistoricLiebres, #bookNowBottom, a.btn" },
  lasliebres: { create: '[id="createMenuBtnrestaurante boutique"]', book: "#bookNowBottomLiebres, #bookNowBottom, a.btn" },
  "lasliebres-dining": { create: '[id="createMenuBtnrestaurante boutiqueDining"]', book: '[id="bookNowBottomrestaurante boutiqueDining"]' },
  legado: { create: "#createMenuBtnLegado", book: "#bookNowBottomLegado" },
  "montevideo-ciudad-vieja": { create: "#createMvdWalkingBtn", book: "#bookNowBottom, a.btn" },
  "night-walkingtour": { create: "#createMenuBtnNightWalking", book: "#bookNowBottom, a.btn" },
  plaza1: { create: "#createPlazaAnitaBtn", book: "#bookNowBottomPlazaAnita" },
  "private-walkingtour": { create: "#createMenuBtnPrivateWalking", book: "#bookNowBottomPrivateWalking, #bookNowBottom" },
  quinton: { create: "#createMenuBtnQuinton", book: "#bookNowBottomQuinton" },
  "s34-gin": { create: "#createS34Btn", book: "#bookNowBottomS34, #bookNowBottom, a.btn" },
  sio: { create: "#openSioSpecialMenuBtn", book: "#sioBookNowBottom" },
  "sunset-boat": { create: "#createMenuBtnSunsetBoat", book: "#bookNowBottom" },
  "traslado-plaza-letras": { create: "#createTrasladoPlazaLetrasBtn", book: "#bookNowBottom, a.btn" },
  vinos: { create: "#createMenuBtnVinos", book: "#bookNowBottomVinos" },
  "walking-asado": { create: "#createMenuBtnWalkingAsado", book: "#bookNowBottomWalkingAsado" },
  "walking-charco": { create: "#createMenuBtnWalkingCharco", book: "#bookNowBottomWalkingCharco" }
};

test.describe("Stage 2 mocked checkout for remaining payment experiences", () => {
  test("covers 29 payment experiences besides romantic", () => {
    expect(Object.keys(PAYMENT).sort()).toEqual(Object.keys(EXPECTED).sort());
    expect(Object.keys(PAYMENT)).toHaveLength(29);
  });

  for (const slug of Object.keys(PAYMENT)) {
    test(`${slug} mocked checkout posts frozen 1d19e2a commercial payload`, async ({ page }) => {
      test.setTimeout(90_000);
      const expected = EXPECTED[slug];
      const spec = PAYMENT[slug];
      const capture = await interceptPayments(page, { resolveBody: { paymentUrl: CHECKOUT_URL } });
      await stubCheckoutHost(page);
      await seedChosenLanguage(page, "en");
      await openExperience(page, slug, "en");
      await stubWhatsAppOpener(page);
      page.on("dialog", (dialog) => dialog.accept().catch(() => {}));
      await completeLowestCheckout(page, { slug, create: spec.create, book: spec.book });
      if (
        slug !== "walking-charco" &&
        capture.resolvePosts.length === 0
      ) {
        const fallback = page.locator("#bookWithOrder, a.total-btn").first();
        if (await fallback.count()) await fallback.click({ force: true });
        const bookBtn = page.locator(spec.book).first();
        if (await bookBtn.count()) await bookBtn.click({ force: true });
      }
      if (slug === "walking-charco") {
        // 1d19e2a Actividades/walking-charco.html has no dynamicPayment block;
        // checkout is WhatsApp after a saved USD 130 order. Do not invent a resolve call.
        await expect(page.locator("#orderSummaryWalkingCharco")).toContainText("USD 130");
        const wa = await page.evaluate(() => window.__SACRAMENTO_TEST_WA__ || []);
        expect(wa.some((row) => /59898945542/.test(String(row.phone || row.url || "")))).toBe(true);
        expect(capture.resolvePosts).toHaveLength(0);
        expect(JSON.stringify(wa)).not.toMatch(/plexo/i);
        return;
      }
      await expectMockedCheckout(capture, expected);
      const opened = await page.evaluate(() => window.__SACRAMENTO_TEST_WA_OPEN__ || []);
      expect(JSON.stringify(capture.resolvePosts)).not.toMatch(/plexo/i);
      expect(opened.join(" ")).not.toMatch(/plexo/i);
    });
  }
});
