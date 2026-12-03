const { test, expect } = require("./fixtures");
const { seedChosenLanguage, openExperience, openHome } = require("./helpers/site");

const LOCALES = ["en", "es", "pt"];

const EXP_BODEGA = {
  en: {
    h1: /winery experience/i,
    about: /20 minutes from Colonia del Sacramento/,
    year: /2009/,
    friends: /Uruguayan/i
  },
  es: {
    h1: /experiencia en bodega/i,
    about: /20 minutos de Colonia del Sacramento/,
    year: /2009/,
    friends: /uruguayo/i
  },
  pt: {
    h1: /experiência na vinícola/i,
    about: /20 minutos de Colonia del Sacramento/,
    year: /2009/,
    friends: /uruguaio/i
  }
};

const BOUTIQUE = {
  en: "Family Winery: Guided Visit + Lunch or Tasting",
  es: "Bodega Familiar: Visita Guiada + Almuerzo o Degustación",
  pt: "Vinícola Familiar: Visita Guiada + Almoço ou Degustação"
};

const QUINTON = {
  en: "Family Winery with Olive Groves: Guided Visit + Tasting",
  es: "Bodega Familiar con Olivares: Visita Guiada + Degustación",
  pt: "Vinícola Familiar com Olivais: Visita Guiada + Degustação"
};

const LIEBRES = {
  en: { name: "Horseback ride and wine tasting", title: /Horseback ride and wine tasting/i },
  es: { name: "Cabalgata y degustación de vinos", title: /Cabalgata y degustación de vinos/i },
  pt: { name: "Cavalgada e degustação de vinhos", title: /Cavalgada e degustação de vinhos/i }
};

const MENU_STARTER = {
  en: "Mix of local gratin cheeses",
  es: "Mix de quesos locales gratinados",
  pt: "Mix de queijos locais gratinados"
};

test.describe("Stage 2 authorized commercial copy", () => {
  for (const lang of LOCALES) {
    test(`experiencia-bodega ${lang} keeps ES-source story in the selected language`, async ({
      page
    }) => {
      await seedChosenLanguage(page, lang);
      await openExperience(page, "experiencia-bodega", lang);
      const spec = EXP_BODEGA[lang];
      await expect(page.locator("h1").first()).toHaveText(spec.h1);
      const about = page.locator("[data-translate='exp_bodega_about_p']");
      await expect(about).toContainText(spec.about);
      await expect(about).toContainText(spec.year);
      await expect(about).toContainText(spec.friends);
      const html = await page.content();
      expect(html).not.toMatch(/Fripp/i);
    });

    test(`bodega-boutique ${lang} uses the generic commercial name and not Fripp`, async ({
      page
    }) => {
      await seedChosenLanguage(page, lang);
      await openExperience(page, "bodega-boutique", lang);
      await expect(page.locator("h1").first()).toHaveText(BOUTIQUE[lang]);
      expect(await page.title()).toContain(BOUTIQUE[lang]);
      const desc = await page.locator('meta[name="description"]').getAttribute("content");
      expect(desc || "").not.toMatch(/Fripp/i);
      expect(await page.locator("h1").innerText()).not.toMatch(/Fripp/i);
    });

    test(`quinton ${lang} stays generic and does not name El Quintón commercially`, async ({
      page
    }) => {
      await seedChosenLanguage(page, lang);
      await openHome(page, lang);
      const card = page.locator("[data-translate='home_quinton_title']").first();
      await expect(card).toHaveText(QUINTON[lang]);
      await openExperience(page, "quinton", lang);
      await expect(page.locator("h1").first()).toHaveText(QUINTON[lang]);
      expect(await page.title()).toContain(QUINTON[lang]);
      expect(await page.locator("h1").first().innerText()).not.toMatch(/El Quintón|\bQuinton\b/i);
      expect(await page.title()).not.toMatch(/El Quintón|\bQuinton\b/i);
      const alts = await page.locator("img[alt]").evaluateAll((imgs) =>
        imgs.map((img) => img.getAttribute("alt") || "").join(" | ")
      );
      expect(alts).not.toMatch(/Bodega Bodega|Vinícola Vinícola/);
    });

    test(`lasliebres ${lang} is horseback plus tasting across SEO and UI`, async ({ page }) => {
      await seedChosenLanguage(page, lang);
      await openHome(page, lang);
      await expect(page.locator("[data-translate='home_cabalgata_title']").first()).toHaveText(
        LIEBRES[lang].name
      );
      await openExperience(page, "lasliebres", lang);
      await expect(page.locator("h1").first()).toHaveText(LIEBRES[lang].title);
      expect(await page.title()).toMatch(LIEBRES[lang].title);
      const meta = await page.locator('meta[name="description"]').getAttribute("content");
      if (lang === "en") {
        expect(meta).toMatch(/Horseback ride/i);
        expect(meta).toMatch(/tasting/i);
      } else if (lang === "es") {
        expect(meta).toMatch(/Cabalgata/i);
        expect(meta).toMatch(/degustación/i);
      } else {
        expect(meta).toMatch(/Cavalgada/i);
        expect(meta).toMatch(/degustação/i);
      }
      await page.locator('[id="createMenuBtnrestaurante boutique"]').click();
      const popup = page.locator(".popup-overlay.active, [id^='popup']").first();
      await expect(popup).toBeVisible();
      const popupText = await popup.innerText();
      expect(popupText.toLowerCase()).toMatch(/cabalgata|horseback|cavalgada/);
    });

    test(`romantic ${lang} menu is fully localized at USD 140 per couple`, async ({ page }) => {
      await seedChosenLanguage(page, lang);
      await page.goto(`/${lang}/actividades/romantic/`);
      await expect(page.locator("h1").first()).toBeVisible();
      await expect(page.locator("[data-translate='romantic_price_pair']")).toContainText("USD 140");
      await page.evaluate(() => {
        const input = document.getElementById("bookingVisitDate");
        const d = new Date();
        d.setDate(d.getDate() + 5);
        input.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await page.locator("#createRomanticMenuBtn").click();
      await expect(page.locator("#popupRomantic")).toHaveClass(/active/);
      await expect(page.locator("#popupRomantic")).toContainText(MENU_STARTER[lang]);
      await expect(page.locator("#popupRomantic")).toContainText(/Los Cerros de San Juan/);
      if (lang !== "es") {
        await expect(page.locator("#popupRomantic")).not.toContainText("Entradas (1) a elección");
      }
    });
  }

  test("romantic EN prerender already carries localized chrome before JS", async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto("/en/actividades/romantic/");
    await expect(page.locator("h1").first()).toContainText(/Romantic/i);
    await expect(page.locator("[data-translate='romantic_price_pair']")).toContainText("USD 140");
    await context.close();
  });
});
