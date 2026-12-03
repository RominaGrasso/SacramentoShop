const { test, expect } = require("./fixtures");
const {
  COPY,
  CAMPAIGN_SEARCH,
  CAMPAIGN_HASH,
  expectCampaignAttribution,
  seedChosenLanguage,
  openHome,
  revealHomeKayakCard,
  revealHomeMateCard,
  revealHomeCabalCard,
  expectLocalizedHome,
  expectActivityViewLang,
  simulateNetlifyI18nRedirects,
  isRemotePreview,
  NAV_READY
} = require("./helpers/site");
const { interceptPayments } = require("./helpers/payments");

const LOCALES = ["en", "es", "pt"];

async function openActivityFromHome(page, card, { simulateOnPopup = true } = {}) {
  const cta = card.locator("a.btn").first();
  const popupPromise = page.waitForEvent("popup");
  await cta.click();
  const activity = await popupPromise;
  if (simulateOnPopup) await simulateNetlifyI18nRedirects(activity);
  await activity.waitForURL(/\/(Actividades|actividades)\//i, NAV_READY);
  return activity;
}

async function expectLogoReturnsHome(activity, lang, pref) {
  const logo = activity.locator("a.logo");
  await expect(logo).toHaveAttribute("href", new RegExp(`/${lang}/(?:\\?.*)?(?:#.*)?$`));
  expect(await logo.getAttribute("href")).not.toMatch(/sacramento_lang=/);
  await logo.click();
  await expectLocalizedHome(activity, lang);
  expect(await activity.evaluate(() => localStorage.getItem("selectedLanguage"))).toBe(pref);
  expect(await activity.evaluate(() => sessionStorage.getItem("sacramentoViewLang"))).toBe(lang);
}

test.describe("Logo from legacy activities returns to the active Home locale", () => {
  for (const lang of LOCALES) {
    test(`Kayak logo returns to /${lang}/ with stored preference en`, async ({ page }) => {
      await simulateNetlifyI18nRedirects(page);
      await seedChosenLanguage(page, "en");
      await openHome(page, lang);
      const activity = await openActivityFromHome(page, await revealHomeKayakCard(page));
      await expectActivityViewLang(activity, lang, "kayak_about_heading", COPY[lang].cabalHeading);
      await expectLogoReturnsHome(activity, lang, "en");
      await activity.close();
    });

    test(`Mate logo returns to /${lang}/ with stored preference en`, async ({ page }) => {
      await simulateNetlifyI18nRedirects(page);
      await seedChosenLanguage(page, "en");
      await openHome(page, lang);
      const activity = await openActivityFromHome(page, await revealHomeMateCard(page));
      await expectActivityViewLang(activity, lang, "mateonly_title", COPY[lang].mateTitle);
      await expectLogoReturnsHome(activity, lang, "en");
      await activity.close();
    });

    test(`Cabalgata logo returns to /${lang}/ with stored preference en`, async ({ page }) => {
      await simulateNetlifyI18nRedirects(page);
      await seedChosenLanguage(page, "en");
      await openHome(page, lang);
      const activity = await openActivityFromHome(page, await revealHomeCabalCard(page));
      await expect(activity).toHaveURL(new RegExp(`/${lang}/actividades/cabal/?`));
      await expect(activity.locator("html")).toHaveAttribute("lang", lang);
      await expect(activity.locator("#cabalCreateBtn")).toBeVisible();
      await expectLogoReturnsHome(activity, lang, "en");
      await activity.close();
    });
  }
});

test.describe("Footer and payment logos", () => {
  for (const lang of LOCALES) {
    test(`footer home link from Kayak goes to /${lang}/`, async ({ page }) => {
      await simulateNetlifyI18nRedirects(page);
      await seedChosenLanguage(page, "en");
      await openHome(page, lang);
      const activity = await openActivityFromHome(page, await revealHomeKayakCard(page));
      const footerHome = activity.locator(".home-site-footer__logo-link");
      await footerHome.waitFor();
      await expect(footerHome).toHaveAttribute("href", new RegExp(`/${lang}/(?:\\?.*)?(?:#.*)?$`));
      await footerHome.click();
      await expectLocalizedHome(activity, lang);
      expect(await activity.evaluate(() => localStorage.getItem("selectedLanguage"))).toBe("en");
      await activity.close();
    });

    test(`payment success logo goes to /${lang}/ (mocked)`, async ({ page }) => {
      await simulateNetlifyI18nRedirects(page);
      await interceptPayments(page, { resultBody: { paymentStatus: "approved" } });
      await seedChosenLanguage(page, "en");
      await openHome(page, lang);
      await page.goto("/Home/payment-success.html");
      const logo = page.locator("a.payment-result-header__logo");
      await expect(logo).toHaveAttribute("href", new RegExp(`/${lang}/(?:\\?.*)?(?:#.*)?$`));
      expect(await logo.getAttribute("href")).not.toMatch(/sacramento_lang=/);
      await logo.click();
      await expectLocalizedHome(page, lang);
      expect(await page.evaluate(() => localStorage.getItem("selectedLanguage"))).toBe("en");
    });
  }
});

test.describe("Legacy recovery vs explicit localized URLs", () => {
  test("Home/index.html?sacramento_lang=es: local JS recovers /es/; Netlify 301 stays /en/", async ({
    page
  }) => {
    test.info().annotations.push({
      type: "debt",
      description:
        "netlify.toml 301 /Home/index.html → /en/ runs before language-init; sacramento_lang cannot change an explicit localized path"
    });
    await seedChosenLanguage(page, "en");
    await page.goto(`/Home/index.html${CAMPAIGN_SEARCH}&sacramento_lang=es${CAMPAIGN_HASH}`);
    if (isRemotePreview()) {
      await page.waitForURL((url) => {
        const parsed = new URL(url);
        return /^\/en\/?$/.test(parsed.pathname) && !parsed.searchParams.has("sacramento_lang");
      }, NAV_READY);
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await expect(page.locator("h1[data-translate='hero_title']")).toHaveText(COPY.en.hero);
      expectCampaignAttribution(page.url());
    } else {
      await expectLocalizedHome(page, "es");
      expectCampaignAttribution(page.url());
    }
    expect(await page.evaluate(() => localStorage.getItem("selectedLanguage"))).toBe("en");
  });

  test("legacy cabal.html?sacramento_lang=pt: local JS recovers /pt/; Netlify 301 stays /en/", async ({
    page
  }) => {
    test.info().annotations.push({
      type: "debt",
      description:
        "netlify.toml 301 /Actividades/cabal.html → /en/actividades/cabal/ runs before language-init"
    });
    await seedChosenLanguage(page, "en");
    await page.goto("/Actividades/cabal.html?sacramento_lang=pt");
    if (isRemotePreview()) {
      await page.waitForURL((url) => {
        const parsed = new URL(url);
        return (
          /\/en\/actividades\/cabal\/?$/.test(parsed.pathname) &&
          !parsed.searchParams.has("sacramento_lang")
        );
      }, NAV_READY);
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
    } else {
      await page.waitForURL(/\/pt\/actividades\/cabal\/?/, NAV_READY);
      expect(new URL(page.url()).searchParams.has("sacramento_lang")).toBe(false);
      await expect(page.locator("html")).toHaveAttribute("lang", "pt");
    }
    await expect(page.locator("#cabalCreateBtn")).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("selectedLanguage"))).toBe("en");
  });

  test("Pretty URL /home/ is rewritten to the active locale before navigation", async ({
    page
  }) => {
    await simulateNetlifyI18nRedirects(page);
    await seedChosenLanguage(page, "en");
    await openHome(page, "es");
    const activity = await openActivityFromHome(page, await revealHomeKayakCard(page));
    const rewritten = await activity.evaluate(() => {
      const logo = document.querySelector("a.logo");
      logo.setAttribute("href", "/home/?utm_source=pretty");
      window.sacramentoRewriteLocaleAwareInternalLinks(document);
      return logo.getAttribute("href");
    });
    expect(rewritten).toBe("/es/?utm_source=pretty");
    await activity.locator("a.logo").click();
    await expectLocalizedHome(activity, "es");
    expect(new URL(activity.url()).searchParams.get("utm_source")).toBe("pretty");
    await activity.close();
  });

  test("explicit /en/?sacramento_lang=es keeps EN and strips the param", async ({ page }) => {
    await seedChosenLanguage(page, "pt");
    await page.goto("/en/?sacramento_lang=es&utm_source=direct");
    await expectLocalizedHome(page, "en");
    expect(new URL(page.url()).searchParams.get("utm_source")).toBe("direct");
    expect(await page.evaluate(() => localStorage.getItem("selectedLanguage"))).toBe("pt");
    expect(await page.evaluate(() => sessionStorage.getItem("sacramentoViewLang"))).toBe("en");
  });

  test("invalid sacramento_lang is ignored on a localized URL", async ({ page }) => {
    await seedChosenLanguage(page, "en");
    await page.goto("/pt/?sacramento_lang=fr");
    await expectLocalizedHome(page, "pt");
    expect(await page.evaluate(() => localStorage.getItem("selectedLanguage"))).toBe("en");
  });

  test("invalid sacramento_lang on Kayak does not become a locale", async ({ page }) => {
    await seedChosenLanguage(page, "en");
    await openHome(page, "es");
    await page.goto("/Actividades/kayak.html?sacramento_lang=not-a-lang");
    if (isRemotePreview()) {
      await page.waitForURL((url) => {
        const parsed = new URL(url);
        return (
          /\/en\/actividades\/kayak\/?$/.test(parsed.pathname) &&
          !parsed.searchParams.has("sacramento_lang")
        );
      }, NAV_READY);
    } else {
      await page.waitForURL(/\/es\/actividades\/kayak\/?$/, NAV_READY);
      expect(new URL(page.url()).searchParams.has("sacramento_lang")).toBe(false);
      await expect(page.locator("html")).toHaveAttribute("lang", "es");
    }
    expect(await page.evaluate(() => localStorage.getItem("selectedLanguage"))).toBe("en");
  });

  test("direct localized home does not bounce between locales", async ({ page }) => {
    await seedChosenLanguage(page, "en");
    const hops = [];
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) hops.push(new URL(frame.url()).pathname);
    });
    await page.goto("/es/");
    await expectLocalizedHome(page, "es");
    await page.waitForLoadState("domcontentloaded");
    const locales = hops.filter((path) => /^\/(en|es|pt)\/?$/.test(path));
    expect(new Set(locales.map((path) => path.replace(/\/+$/, "") || path)).size).toBe(1);
  });
});
