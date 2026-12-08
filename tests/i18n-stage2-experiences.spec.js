const { test, expect } = require("./fixtures");
const {
  seedChosenLanguage,
  openExperience,
  isRemotePreview,
  LOCALIZED_EXPERIENCE_SLUGS,
  CAMPAIGN_SEARCH,
  CAMPAIGN_HASH,
  expectCampaignAttribution,
  simulateNetlifyI18nRedirects
} = require("./helpers/site");
const { interceptPayments } = require("./helpers/payments");
const { expectSitemapMatchesCatalog, loadI18nCatalog } = require("./helpers/sitemap-catalog");

const ORIGIN = "https://sacraadventures.com";
const LOCALES = ["en", "es", "pt"];
const STAGE1 = new Set(["cabal", "kayak", "mate", "bike", "walkingtour"]);
const STAGE2_SLUGS = LOCALIZED_EXPERIENCE_SLUGS.filter((slug) => !STAGE1.has(slug));
const VIEWPORTS = [
  { id: "desktop", width: 1440, height: 900 },
  { id: "mobile", width: 390, height: 844 }
];
const SMOKE_SLUGS = [
  "bodega-boutique",
  "quinton",
  "legado",
  "bruma",
  "romantic",
  "sunset-boat",
  "montevideo-city-tour",
  "fullday-punta"
];

const DATE_RULES = [
  {
    slug: "bodega-boutique",
    selector: "#bookingVisitDateBodegaBoutique",
    attr: "data-booking-date-blocked-weekdays",
    value: "1,2"
  },
  {
    slug: "experiencia-bodega",
    selector: "#bookingVisitDateExpBodega",
    attr: "data-booking-date-blocked-weekdays",
    value: "1,2,3,4"
  },
  {
    slug: "sunset-boat",
    selector: "#bookingVisitDate",
    attr: "data-booking-date-weekends-only",
    value: "true"
  },
  {
    slug: "barbot",
    selector: "#bookingVisitDate",
    attr: "data-booking-date-weekends-only",
    value: "true"
  },
  {
    slug: "barbot-brewpub",
    selector: "#bookingVisitDate",
    attr: "data-booking-date-blocked-weekdays",
    value: "1"
  },
  {
    slug: "golden-mile",
    selector: "#bookingVisitDateGoldenMile",
    attr: "data-booking-date-blocked-weekdays",
    value: "0,1,2,3"
  }
];

test.describe("Stage 2 prerendered HTML without JavaScript", () => {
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

  for (const slug of STAGE2_SLUGS) {
    for (const lang of LOCALES) {
      test(`${slug} ${lang} HTML is translated without JS`, async ({ page }) => {
        await page.goto(`/${lang}/actividades/${slug}/`);
        await expect(page.locator("html")).toHaveAttribute("lang", lang);
        const title = await page.title();
        expect(title.length).toBeGreaterThan(20);
        expect(title).not.toMatch(/USD\s*\d/i);
        await expect(page.locator("h1").first()).toBeVisible();
        const desc = await page.locator('meta[name="description"]').getAttribute("content");
        expect(desc || "").toMatch(/.{70,}/);
        expect(desc || "").not.toMatch(/USD\s*\d/i);
      });
    }
  }
});

test.describe("Stage 2 prerender vs JavaScript", () => {
  test("romantic H1 and title stay aligned after JS", async ({ page, request }) => {
    const html = await (await request.get("/es/actividades/romantic/")).text();
    const prerenderTitle = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1].trim();
    const prerenderH1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1].replace(/<[^>]+>/g, "").trim();
    await seedChosenLanguage(page, "es");
    await openExperience(page, "romantic", "es");
    expect((await page.title()).trim()).toBe(prerenderTitle);
    await expect(page.locator("h1").first()).toHaveText(prerenderH1);
    await expect(page.locator("[data-translate='romantic_intro_h2']")).toContainText(/noche especial/i);
  });
});

test.describe("Stage 2 SEO tags", () => {
  test("sitemap matches the active catalog, including unique stage-2 experience URLs", async ({
    request
  }) => {
    const xml = await (await request.get("/sitemap.xml")).text();
    const { locs, ORIGIN } = await expectSitemapMatchesCatalog(expect, xml);
    const { pages } = await loadI18nCatalog();
    const catalogExperienceIds = pages.filter((page) => page.kind === "experience").map((page) => page.id);
    expect(LOCALIZED_EXPERIENCE_SLUGS).toEqual(catalogExperienceIds);
    expect(STAGE2_SLUGS).toEqual(catalogExperienceIds.filter((slug) => !STAGE1.has(slug)));
    for (const slug of STAGE2_SLUGS) {
      for (const lang of LOCALES) {
        expect(locs).toContain(`${ORIGIN}/${lang}/actividades/${slug}/`);
      }
      expect(locs).not.toContain(`${ORIGIN}/Actividades/${slug}.html`);
    }
    expect(locs).not.toContain(`${ORIGIN}/Actividades/coffee1.html`);
    expect(locs).not.toContain(`${ORIGIN}/Actividades/corporate-boat.html`);
    expect(locs).not.toContain(`${ORIGIN}/Actividades/toros-night.html`);
    expect(locs).not.toContain(`${ORIGIN}/en/actividades/la-josefina/`);
    expect(locs).not.toContain(`${ORIGIN}/en/actividades/sio-night/`);
  });

  for (const slug of STAGE2_SLUGS) {
    test(`${slug} canonical, hreflang, consent and unique titles`, async ({ request }) => {
      const titles = [];
      for (const lang of LOCALES) {
        const res = await request.get(`/${lang}/actividades/${slug}/`);
        expect(res.status()).toBe(200);
        const html = await res.text();
        expect(html).toContain(`href="${ORIGIN}/${lang}/actividades/${slug}/" rel="canonical"`);
        expect(html).toContain(`href="${ORIGIN}/en/actividades/${slug}/" hreflang="en"`);
        expect(html).toContain(`href="${ORIGIN}/es/actividades/${slug}/" hreflang="es"`);
        expect(html).toContain(`href="${ORIGIN}/pt/actividades/${slug}/" hreflang="pt"`);
        expect(html).toContain(`href="${ORIGIN}/en/actividades/${slug}/" hreflang="x-default"`);
        expect(html).toContain("tracking-consent.js");
        expect(html).toContain("i18n-stage2-seo.js");
        expect(html).not.toMatch(/<script async src="https:\/\/www\.googletagmanager\.com\/gtag/);
        const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        expect(title?.[1].trim().length).toBeGreaterThan(20);
        titles.push(title[1].trim());
      }
      expect(new Set(titles).size).toBe(3);
    });
  }
});

test.describe("Stage 2 navigation", () => {
  for (const viewport of VIEWPORTS) {
    test.describe(viewport.id, () => {
      test.use({ viewport: { width: viewport.width, height: viewport.height } });
      for (const slug of SMOKE_SLUGS) {
        test(`${slug} loads in EN without page errors`, async ({ page }) => {
          const jsErrors = [];
          page.on("pageerror", (error) => jsErrors.push(error.message));
          await seedChosenLanguage(page, "en");
          await interceptPayments(page);
          await openExperience(page, slug, "en");
          await expect(page.locator("h1").first()).toBeVisible();
          const logo = page.locator("a.logo");
          await expect(logo).toHaveAttribute("href", /\/en\/(?:\?.*)?(?:#.*)?$/);
          expect(jsErrors, jsErrors.join("\n")).toEqual([]);
        });
      }
    });
  }

  test("language switch keeps campaign params on bodega-boutique", async ({ page }) => {
    await seedChosenLanguage(page, "en");
    await page.goto(`/en/actividades/bodega-boutique/${CAMPAIGN_SEARCH}${CAMPAIGN_HASH}`);
    await page.locator('header .lang-btn[data-lang="es"]').click();
    await page.waitForURL(/\/es\/actividades\/bodega-boutique\/?/);
    expectCampaignAttribution(page.url());
    await expect(page.locator("html")).toHaveAttribute("lang", "es");
  });

  test("pretty-URL aliases for stage-2 pages redirect to EN", async ({ page }) => {
    await simulateNetlifyI18nRedirects(page);
    for (const slug of ["bodega-boutique", "sunset-boat", "romantic"]) {
      await page.goto(`/actividades/${slug}.html`);
      await expect(page).toHaveURL(new RegExp(`/en/actividades/${slug}/?`));
    }
  });
});

test.describe("Stage 2 booking date rules", () => {
  for (const rule of DATE_RULES) {
    test(`${rule.slug} keeps ${rule.attr}=${rule.value}`, async ({ page }) => {
      await seedChosenLanguage(page, "en");
      await interceptPayments(page);
      await openExperience(page, rule.slug, "en");
      await expect(page.locator(rule.selector)).toHaveAttribute(rule.attr, rule.value);
    });
  }

  test("bodega-boutique create control stays available with a Wednesday date", async ({ page }) => {
    await seedChosenLanguage(page, "en");
    await interceptPayments(page);
    await openExperience(page, "bodega-boutique", "en");
    await page.evaluate(() => {
      const input = document.getElementById("bookingVisitDateBodegaBoutique");
      const d = new Date();
      d.setDate(d.getDate() + 1);
      while (d.getDay() === 1 || d.getDay() === 2) d.setDate(d.getDate() + 1);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
        d.getDate()
      ).padStart(2, "0")}`;
      input.value = iso;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await expect(page.locator("#createMenuBtnBodegaBoutique")).toBeVisible();
    await page.locator("#createMenuBtnBodegaBoutique").click();
    await expect(page.locator("#popupBodegaBoutique, .popup-overlay").first()).toBeVisible();
  });
});
