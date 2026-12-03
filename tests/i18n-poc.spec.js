const { test, expect } = require("./fixtures");
const {
  COPY,
  TRACKING_URL,
  seedChosenLanguage,
  openHome,
  openCabal,
  revealHomeKayakCard,
  isRemotePreview
} = require("./helpers/site");

const ORIGIN = "https://sacraadventures.com";

test.describe("i18n PoC HTML without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test.beforeEach(() => {
    if (isRemotePreview()) {
      test.info().annotations.push({
        type: "debt",
        description:
          "Netlify Deploy Preview serves a JS challenge interstitial when JavaScript is disabled; prerendered HTML is covered on the local static server"
      });
      test.skip();
    }
  });

  test("gateway is a language selector, not a commercial home duplicate", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("h1[data-translate='hero_title']")).toHaveCount(0);
    await expect(page.locator("#experiences")).toHaveCount(0);
    await expect(page.locator("#home-cabal-card")).toHaveCount(0);
    await expect(page.locator('a[href="/en/"]')).toBeVisible();
    await expect(page.locator('a[href="/es/"]')).toBeVisible();
    await expect(page.locator('a[href="/pt/"]')).toBeVisible();
  });

  test("localized homes expose translated copy in the initial HTML", async ({ page }) => {
    await page.goto("/es/");
    await expect(page.locator("h1[data-translate='hero_title']")).toHaveText(COPY.es.hero);
    await expect(page.locator("html")).toHaveAttribute("lang", "es");

    await page.goto("/pt/");
    await expect(page.locator("h1[data-translate='hero_title']")).toHaveText(COPY.pt.hero);
    await expect(page.locator("html")).toHaveAttribute("lang", "pt");

    await page.goto("/en/");
    await expect(page.locator("h1[data-translate='hero_title']")).toHaveText(COPY.en.hero);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  });

  test("localized cabalgata exposes translated copy and booking controls", async ({ page }) => {
    await page.goto("/es/actividades/cabal/");
    await expect(page.locator("[data-translate='cabal_about_heading']")).toHaveText(
      COPY.es.cabalHeading
    );
    await expect(page.locator("#cabalCreateBtn")).toBeVisible();
  });
});

test.describe("i18n PoC behavior with JavaScript", () => {
  test("URL locale wins over a different stored preference without rewriting it", async ({
    page
  }) => {
    await seedChosenLanguage(page, "en");
    await page.goto("/es/");
    await expect(page.locator("html")).toHaveAttribute("lang", "es");
    await expect(page.locator("h1[data-translate='hero_title']")).toHaveText(COPY.es.hero);
    expect(await page.evaluate(() => localStorage.getItem("selectedLanguage"))).toBe("en");
    expect(await page.evaluate(() => localStorage.getItem("sacramentoLanguageChosen"))).toBe("1");
  });

  test("legacy activity opened from a localized home keeps the view language", async ({
    page,
    context
  }) => {
    await seedChosenLanguage(page, "en");
    await openHome(page, "es");
    const card = await revealHomeKayakCard(page);
    const kayak = card.locator("a.btn").first();
    const href = await kayak.getAttribute("href");
    expect(href).toMatch(/\/es\/actividades\/kayak\/?$/);
    expect(href).not.toContain("sacramento_lang");
    expect(await kayak.getAttribute("rel")).toMatch(/noopener/);
    expect(await kayak.getAttribute("target")).toBe("_blank");

    const activity = await context.newPage();
    await activity.goto(href);
    await expect(activity.locator("html")).toHaveAttribute("lang", "es");
    expect(await activity.evaluate(() => localStorage.getItem("selectedLanguage"))).toBe("en");
    expect(await activity.evaluate(() => sessionStorage.getItem("sacramentoViewLang"))).toBe("es");
    expect(await activity.evaluate(() => localStorage.getItem("sacramentoViewLang"))).toBeNull();
    await activity.close();
  });

  test("preserves query and hash from the gateway into the localized home", async ({ page }) => {
    await page.goto("/?utm_source=test#experiences");
    await page.locator('#sacramentoLanguagePrompt [data-lang="pt"]').click();
    await page.waitForURL(/\/pt\/\?utm_source=test#experiences/);
    expect(new URL(page.url()).searchParams.get("utm_source")).toBe("test");
    expect(new URL(page.url()).hash).toBe("#experiences");
  });

  test("returning to / with a saved preference redirects to that locale", async ({ page }) => {
    await seedChosenLanguage(page, "pt");
    await page.goto("/?ref=1#top");
    await page.waitForURL(/\/pt\/\?ref=1#top/);
    await expect(page.locator("h1[data-translate='hero_title']")).toHaveText(COPY.pt.hero);
  });

  test("cabalgata WhatsApp float stays on wa.me and is not rewritten to a locale path", async ({
    page
  }) => {
    await seedChosenLanguage(page, "en");
    await openCabal(page, "pt");
    const wa = page.locator("a.whatsapp-float");
    await expect(wa).toHaveAttribute("href", /https:\/\/wa\.me\/59898945542/);
  });
});

test.describe("i18n PoC SEO tags", () => {
  test("home hreflang is reciprocal and x-default points at /", async ({ request }) => {
    for (const lang of ["en", "es", "pt"]) {
      const html = await (await request.get(`/${lang}/`)).text();
      expect(html).toContain(`href="${ORIGIN}/${lang}/" rel="canonical"`);
      expect(html).toContain(`href="${ORIGIN}/en/" hreflang="en"`);
      expect(html).toContain(`href="${ORIGIN}/es/" hreflang="es"`);
      expect(html).toContain(`href="${ORIGIN}/pt/" hreflang="pt"`);
      expect(html).toContain(`href="${ORIGIN}/" hreflang="x-default"`);
    }
    const gateway = await (await request.get("/")).text();
    expect(gateway).toContain(`href="${ORIGIN}/" rel="canonical"`);
    expect(gateway).toContain(`href="${ORIGIN}/" hreflang="x-default"`);
  });

  test("cabalgata hreflang is reciprocal and x-default points at EN", async ({ request }) => {
    for (const lang of ["en", "es", "pt"]) {
      const html = await (await request.get(`/${lang}/actividades/cabal/`)).text();
      expect(html).toContain(`href="${ORIGIN}/${lang}/actividades/cabal/" rel="canonical"`);
      expect(html).toContain(`href="${ORIGIN}/en/actividades/cabal/" hreflang="en"`);
      expect(html).toContain(`href="${ORIGIN}/es/actividades/cabal/" hreflang="es"`);
      expect(html).toContain(`href="${ORIGIN}/pt/actividades/cabal/" hreflang="pt"`);
      expect(html).toContain(`href="${ORIGIN}/en/actividades/cabal/" hreflang="x-default"`);
    }
  });
});

test.describe("i18n PoC tracking intercept", () => {
  test("records analytics and pixel requests instead of counting gtag config only", async ({
    page
  }) => {
    const hits = [];
    page.on("request", (request) => {
      if (TRACKING_URL.test(request.url())) hits.push(request.url());
    });

    await seedChosenLanguage(page, "en");
    const pending = page.waitForRequest((request) => TRACKING_URL.test(request.url()), {
      timeout: 15_000
    });
    await page.goto("/en/");
    await pending;

    const ga = hits.filter((u) => /googletagmanager|google-analytics|doubleclick/i.test(u));
    const pixel = hits.filter((u) => /facebook\.com\/tr|connect\.facebook\.net/i.test(u));
    expect(ga.length + pixel.length).toBeGreaterThan(0);
  });
});
