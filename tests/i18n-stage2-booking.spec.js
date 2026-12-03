const fs = require("fs");
const path = require("path");
const { test, expect } = require("./fixtures");
const {
  seedChosenLanguage,
  openExperience,
  LOCALIZED_EXPERIENCE_SLUGS,
  stubWhatsAppOpener
} = require("./helpers/site");
const { interceptPayments, CHECKOUT_URL } = require("./helpers/payments");

const STAGE1 = new Set(["cabal", "kayak", "mate", "bike", "walkingtour"]);
const STAGE2_SLUGS = LOCALIZED_EXPERIENCE_SLUGS.filter((slug) => !STAGE1.has(slug));

const PAYMENT = {
  "asado-boat": { create: "#createMenuBtnAsado", book: "#bookNowBottom", experience: "asado_boat" },
  barbot: { create: "#createBarbotTourBtn", book: "#bookNowBottomBarbotTour", experience: "barbot" },
  "barbot-brewpub": { create: "#barbotCreateBtn", book: "#barbotReserveBtn, a.btn", experience: "barbot_brewpub" },
  "bodega-boutique": { create: "#createMenuBtnBodegaBoutique", book: "#bookNowBottomBodegaBoutique", experience: "bodega_boutique" },
  bruma: { create: "#createMenuBtn", book: "#bookNowBottom", experience: "bruma" },
  candombe: { create: "#createMenuBtnCandombe, #candombeCreateBtn, button.primary-btn", book: "#bookNowBottomCandombe, #bookWithOrderCandombe", experience: "candombe" },
  chivito: { create: "#createMenuBtnChivito", book: "#bookNowBottomChivito", experience: "chivito" },
  "colonia-wellness": { create: "#wellnessCreateBtn", book: "#wellnessBookBtn, a.btn", experience: "colonia-wellness" },
  "experiencia-bodega": { create: "#createMenuBtnExpBodega, #createMenuBtn", book: "#bookNowBottomExpBodega, #bookNowBottom", experience: "exp_bodega" },
  food1: { create: "#createMenuBtn", book: "#bookNowBottom", experience: "refugio" },
  "fullday-colonia": { create: "#createFulldayColoniaBtn", book: "#bookNowBottom, a.btn", experience: "fullday_colonia" },
  "golden-mile": { create: "#createMenuBtnGoldenMile, #createMenuBtn", book: "#bookNowBottomGoldenMile, #bookNowBottom", experience: "golden-mile" },
  golfcart: { create: "#createMenuBtnGolfcart", book: "#bookNowBottomGolfcart", experience: "golfcart" },
  "historic-lasliebres": { create: 'button.primary-btn', book: "#bookNowBottomHistoricLiebres, #bookNowBottom, a.btn", experience: "historic_lasliebres" },
  lasliebres: { create: 'button.primary-btn', book: "#bookNowBottomLiebres, #bookNowBottom, a.btn", experience: "lasliebres" },
  "lasliebres-dining": { create: "button.primary-btn", book: "a.btn", experience: "lasliebres_dining" },
  legado: { create: "#createMenuBtnLegado", book: "#bookNowBottomLegado", experience: "legado" },
  "montevideo-ciudad-vieja": { create: "#createMvdWalkingBtn", book: "#bookNowBottom, a.btn", experience: "mvd_walking" },
  "night-walkingtour": { create: "#createMenuBtnNightWalking", book: "#bookNowBottom, a.btn", experience: "night-walkingtour" },
  plaza1: { create: "#createPlazaAnitaBtn", book: "#bookNowBottomPlazaAnita", experience: "plaza_anita" },
  "private-walkingtour": { create: "#createMenuBtnPrivateWalking", book: "#bookNowBottomPrivateWalking, #bookNowBottom", experience: "private-walkingtour" },
  quinton: { create: "#createMenuBtnQuinton", book: "#bookNowBottomQuinton", experience: "quinton" },
  romantic: { create: "#createRomanticMenuBtn", book: "#bookNowBottomRomantic", experience: "romantic" },
  "s34-gin": { create: "#createS34Btn", book: "#bookNowBottomS34, #bookNowBottom, a.btn", experience: "s34_gin" },
  sio: { create: "#openSioSpecialMenuBtn", book: "#sioBookNowBottom", experience: "sio_special_night" },
  "sunset-boat": { create: "#createMenuBtnSunsetBoat", book: "#bookNowBottom", experience: "sunset_boat" },
  "traslado-plaza-letras": { create: "#createTrasladoPlazaLetrasBtn", book: "#bookNowBottom, a.btn", experience: "traslado_plaza_letras" },
  vinos: { create: "#createMenuBtnVinos", book: "#bookNowBottomVinos", experience: "vinos" },
  "walking-asado": { create: "#createMenuBtnWalkingAsado", book: "#bookNowBottomWalkingAsado", experience: "walking_asado" },
  "walking-charco": { create: "#createMenuBtnWalkingCharco", book: "#bookNowBottomWalkingCharco", experience: "walking_charco" }
};

const WHATSAPP_ONLY = [
  {
    slug: "asado-experience-montevideo",
    open: "#bookNowBottomAsadoMvd",
    popup: "#popupAsadoMvd",
    lang: "#asadoMvdLangSelect",
    consult: "#asadoMvdConsultBtn"
  },
  {
    slug: "fullday-punta",
    open: "#bookNowBottomPunta",
    popup: "#popupFulldayPunta",
    lang: "#fulldayPuntaLangSelect",
    consult: "#fulldayPuntaConsultBtn"
  },
  {
    slug: "montevideo-city-tour",
    open: "#bookNowBottomMvdCity",
    popup: "#popupMvdCityTour",
    lang: "#mvdCityLangSelect",
    consult: "#mvdCityConsultBtn"
  }
];

test.describe("Stage 2 booking modalities", () => {
  test("catalog lists exactly 33 stage-2 experiences", () => {
    expect(STAGE2_SLUGS).toHaveLength(33);
    const covered = [...Object.keys(PAYMENT), ...WHATSAPP_ONLY.map((row) => row.slug)].sort();
    expect(covered).toEqual([...STAGE2_SLUGS].sort());
  });

  for (const slug of Object.keys(PAYMENT)) {
    test(`${slug} shows create and reserve controls and does not hit a real payment host`, async ({
      page
    }) => {
      test.setTimeout(45_000);
      const spec = PAYMENT[slug];
      await interceptPayments(page, { resolveBody: { paymentUrl: CHECKOUT_URL } });
      await seedChosenLanguage(page, "en");
      await openExperience(page, slug, "en");
      await expect(page.locator("h1").first()).toBeVisible();
      await expect(page.locator(spec.create).first()).toBeVisible();
      await expect(page.locator(spec.book).first()).toBeVisible();
    });
  }

  for (const row of WHATSAPP_ONLY) {
    test(`${row.slug} WhatsApp inquiry stays mocked`, async ({ page }) => {
      test.setTimeout(45_000);
      await interceptPayments(page);
      await seedChosenLanguage(page, "en");
      await openExperience(page, row.slug, "en");
      await page.evaluate(() => {
        window.__SACRAMENTO_TEST_WA_OPEN__ = [];
        window.open = (url) => {
          window.__SACRAMENTO_TEST_WA_OPEN__.push(String(url || ""));
          return { closed: true, close() {} };
        };
      });
      await page.locator(row.open).click();
      await expect(page.locator(row.popup)).toHaveClass(/active/);
      await page.locator(row.lang).selectOption("en");
      await page.locator(row.lang).dispatchEvent("change");
      await page.locator(row.consult).click();
      const waHits = await page.evaluate(() => window.__SACRAMENTO_TEST_WA_OPEN__ || []);
      expect(waHits.some((url) => /wa\.me\/59898945542/.test(url))).toBe(true);
      expect(waHits.join(" ")).not.toMatch(/plexo/i);
    });
  }

  test("romantic mocked checkout posts USD 140 for two guests after menu save", async ({ page }) => {
    test.setTimeout(60_000);
    const capture = await interceptPayments(page, { resolveBody: { paymentUrl: CHECKOUT_URL } });
    await seedChosenLanguage(page, "en");
    await stubWhatsAppOpener(page);
    await openExperience(page, "romantic", "en");
    await page.evaluate(() => {
      const input = document.getElementById("bookingVisitDate");
      const d = new Date();
      d.setDate(d.getDate() + 5);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      input.value = iso;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.locator("#createRomanticMenuBtn").click();
    await expect(page.locator("#popupRomantic")).toHaveClass(/active/);
    for (const person of [1, 2]) {
      for (const section of ["starter", "main", "dessert", "drink"]) {
        await page.locator(`input[name="romantic_p${person}_${section}"]`).first().check();
      }
      if (person === 1) await page.locator("#romanticNextStep").click();
    }
    await page.locator("#saveRomanticMenu").click();
    await expect(page.locator("#romanticOrderSummary")).toContainText("USD 140");
    const popupPromise = page.waitForEvent("popup");
    await page.locator("#bookRomanticWithOrder, #bookNowBottomRomantic").first().click();
    await popupPromise.catch(() => null);
    await expect.poll(() => capture.resolvePosts.length).toBeGreaterThan(0);
    expect(capture.resolvePosts[0].payload).toMatchObject({
      experience: "romantic",
      amount: 140,
      currency: "USD",
      people: 2
    });
    expect(capture.resolvePosts[0].url).not.toMatch(/plexo/i);
  });
});

test.describe("Authorized builder cleanup does not change active rates", () => {
  test("SKIP_SLUGS includes withdrawn builder slugs and BY_SLUG no longer prices them", () => {
    const builder = fs.readFileSync(path.join(__dirname, "../Home/packages-builder.js"), "utf8");
    const pricing = fs.readFileSync(
      path.join(__dirname, "../Home/packages-builder-pricing.js"),
      "utf8"
    );
    expect(builder).toMatch(/"sio-night\.html"/);
    expect(builder).toMatch(/"corporate-boat\.html"/);
    expect(pricing).not.toMatch(/"sio-night\.html"/);
    expect(pricing).not.toMatch(/"corporate-boat\.html"/);
    expect(pricing).toMatch(/"cabal\.html"/);
    expect(pricing).toMatch(/\["sio\.html", 70\]/);
    expect(pricing).toMatch(/\["romantic\.html", 70\]/);
    expect(pricing).toMatch(/\["sunset-boat\.html", 40\]/);
  });
});
