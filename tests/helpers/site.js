const { expect } = require("@playwright/test");

const LANG_KEYS = {
  selected: "selectedLanguage",
  chosen: "sacramentoLanguageChosen",
  welcome: "sacramentoWelcomeSeen",
  cookies: "sacramentoCookieConsent",
  cabal: "cabal_booking_config",
  view: "sacramentoViewLang"
};

const COPY = {
  en: {
    hero: "Discover Colonia Like a Local",
    cabalHeading: "About this experience",
    waIntro: "Hello! I'd like to book the horseback riding experience:",
    mateTitle: "Traditional Mate Experience",
    kayakTitle: "Kayak Experience"
  },
  es: {
    hero: "Descubrí Colonia como un local",
    cabalHeading: "Sobre esta experiencia",
    waIntro: "¡Hola! Quiero reservar la cabalgata:",
    mateTitle: "Experiencia Tradicional de Mate",
    kayakTitle: "Paseo en Kayak"
  },
  pt: {
    hero: "Descubra Colonia",
    cabalHeading: "Sobre a experiência",
    waIntro: "Olá! Quero reservar o passeio a cavalo:",
    mateTitle: "Experiência tradicional de mate",
    kayakTitle: "Passeio de Caiaque"
  }
};

const NAV_READY = { waitUntil: "domcontentloaded" };

function isRemotePreview() {
  return Boolean(process.env.PLAYWRIGHT_BASE_URL);
}

async function dismissWelcomeIfPresent(page) {
  const dismiss = page.locator("#sacramentoWelcomeModal.active [data-welcome-dismiss]");
  if (!(await dismiss.isVisible().catch(() => false))) return;
  await dismiss.click();
  await expect(page.locator("#sacramentoWelcomeModal")).not.toHaveClass(/active/);
}

async function seedChosenLanguage(page, lang) {
  await seedLanguagePreference(page, {
    lang,
    chosen: true,
    cookies: "accepted"
  });
}

async function seedLanguagePreference(page, { lang, chosen = true, cookies } = {}) {
  await page.addInitScript(
    ({ lang, chosen, cookies, LANG_KEYS }) => {
      if (lang == null) {
        localStorage.removeItem(LANG_KEYS.selected);
      } else {
        localStorage.setItem(LANG_KEYS.selected, lang);
      }
      if (chosen) {
        localStorage.setItem(LANG_KEYS.chosen, "1");
      } else {
        localStorage.removeItem(LANG_KEYS.chosen);
      }
      localStorage.setItem(LANG_KEYS.welcome, "1");
      if (cookies) {
        localStorage.setItem(LANG_KEYS.cookies, cookies);
      } else {
        localStorage.removeItem(LANG_KEYS.cookies);
      }
    },
    { lang, chosen, cookies, LANG_KEYS }
  );
}

const TRACKING_URL =
  /googletagmanager\.com|google-analytics\.com|analytics\.google\.com|doubleclick\.net|googleadservices\.com|facebook\.com\/tr|connect\.facebook\.net|meta\.com\/tr/i;
/** Beacons and collect endpoints only. Library scripts must load so probes can observe gtag/fbq. */
const TRACKING_BEACON_URL =
  /google-analytics\.com\/(?:g\/)?collect|analytics\.google\.com\/g\/collect|doubleclick\.net|googleadservices\.com|facebook\.com\/tr|meta\.com\/tr/i;

const CAMPAIGN_SEARCH =
  "?utm_source=newsletter&utm_medium=email&utm_campaign=poc&gclid=gclid-test&fbclid=fbclid-test";
const CAMPAIGN_HASH = "#experiences";

function campaignParamsFromUrl(url) {
  const parsed = new URL(url);
  return {
    utm_source: parsed.searchParams.get("utm_source"),
    utm_medium: parsed.searchParams.get("utm_medium"),
    utm_campaign: parsed.searchParams.get("utm_campaign"),
    gclid: parsed.searchParams.get("gclid"),
    fbclid: parsed.searchParams.get("fbclid"),
    hash: parsed.hash
  };
}

function expectCampaignAttribution(url) {
  const params = campaignParamsFromUrl(url);
  expect(params.utm_source).toBe("newsletter");
  expect(params.utm_medium).toBe("email");
  expect(params.utm_campaign).toBe("poc");
  expect(params.gclid).toBe("gclid-test");
  expect(params.fbclid).toBe("fbclid-test");
  expect(params.hash).toBe(CAMPAIGN_HASH);
  return params;
}

const WHATSAPP_URL = /wa\.me|api\.whatsapp\.com/i;
const PAYMENTS_URL = /\/api\/payments\/|sacramento-payments/i;
const NETLIFY_PREVIEW_CHROME =
  /app\.netlify\.com|netlify\.com\/cdp|sessions\.bugsnag\.com|cdn\.segment\.com|api\.segment\.io|segment\.com\/analytics/i;
const PAYMENTS_HEALTH = /sacramento-payments-test\.onrender\.com\/health(?:[/?#]|$)/i;

async function fulfillEmpty(route) {
  await route.fulfill({
    status: 204,
    contentType: "text/plain",
    body: ""
  });
}

async function blockTracking(target) {
  await target.route(TRACKING_BEACON_URL, fulfillEmpty);
}

async function blockNetlifyPreviewChrome(target) {
  await target.route(NETLIFY_PREVIEW_CHROME, fulfillEmpty);
}

async function mockPaymentsHealth(target) {
  await target.route(PAYMENTS_HEALTH, fulfillEmpty);
}

const WITHDRAWN_EXPERIENCE_SLUGS = [
  "la-josefina",
  "coffee1",
  "corporate-boat",
  "toros-night",
  "sio-night"
];

function isWithdrawnPathname(pathname) {
  const p = String(pathname || "").replace(/\/+$/, "").toLowerCase();
  return WITHDRAWN_EXPERIENCE_SLUGS.some((id) => p.includes(`/actividades/${id}`));
}

async function attachAutomationRoutes(target) {
  await blockTracking(target);
  await blockNetlifyPreviewChrome(target);
  await mockPaymentsHealth(target);
  await target.route(WHATSAPP_URL, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/plain",
      body: "whatsapp-blocked-in-tests"
    });
  });
  await target.route(
    (url) => {
      try {
        return isWithdrawnPathname(new URL(url).pathname);
      } catch {
        return false;
      }
    },
    async (route) => {
      await route.fulfill({
        status: 410,
        headers: { "content-type": "text/html; charset=utf-8" },
        body: "<!DOCTYPE html><html><body><h1>This experience is no longer available</h1></body></html>"
      });
    }
  );
}

function patchNavigationToDomContentLoaded(page) {
  if (page.__sacramentoNavPatched) return;
  page.__sacramentoNavPatched = true;
  const goto = page.goto.bind(page);
  page.goto = (url, options = {}) => goto(url, { ...options, ...NAV_READY });
  const waitForURL = page.waitForURL.bind(page);
  page.waitForURL = (url, options = {}) => waitForURL(url, { ...options, ...NAV_READY });
  const reload = page.reload.bind(page);
  page.reload = (options = {}) => reload({ ...options, ...NAV_READY });
}

async function installTrackingProbe(page) {
  await page.addInitScript(() => {
    window.__SACRAMENTO_TRACKING_LOG__ = [];
    const log = (entry) => {
      window.__SACRAMENTO_TRACKING_LOG__.push(entry);
    };

    const wrapPush = (layer) => {
      if (!layer || typeof layer.push !== "function" || layer.push.__sacramentoWrapped) {
        return layer;
      }
      const origPush = layer.push.bind(layer);
      layer.push = function () {
        const args = Array.from(arguments);
        const first = args[0];
        const command =
          first && typeof first === "object" && "0" in first ? first[0] : first;
        log({ source: "dataLayer", command, args });
        return origPush.apply(layer, args);
      };
      layer.push.__sacramentoWrapped = true;
      return layer;
    };

    let dataLayerRef = wrapPush(window.dataLayer || []);
    Object.defineProperty(window, "dataLayer", {
      configurable: true,
      get() {
        return dataLayerRef;
      },
      set(value) {
        dataLayerRef = wrapPush(value || []);
      }
    });
    window.dataLayer = dataLayerRef;

    let rawFbq = null;
    const wrapFbq = (fn) => {
      if (!fn || fn.__sacramentoWrapped) return fn;
      const wrapped = function () {
        log({ source: "fbq", args: Array.from(arguments) });
        if (typeof fn.callMethod === "function") {
          return fn.callMethod.apply(fn, arguments);
        }
        return fn.apply(this, arguments);
      };
      wrapped.__sacramentoWrapped = true;
      try {
        Object.keys(fn).forEach((key) => {
          wrapped[key] = fn[key];
        });
      } catch (_) {
        /* ignore */
      }
      return wrapped;
    };
    Object.defineProperty(window, "fbq", {
      configurable: true,
      set(value) {
        rawFbq = wrapFbq(value);
      },
      get() {
        return rawFbq;
      }
    });
  });
}

async function readTrackingLog(page) {
  return page.evaluate(() => window.__SACRAMENTO_TRACKING_LOG__ || []);
}

function documentPathFromRequest(request) {
  try {
    const frame = request.frame();
    if (!frame) return "";
    return new URL(frame.url()).pathname;
  } catch {
    return "";
  }
}

function isGatewayPathname(pathname) {
  const p = String(pathname || "").replace(/\/+$/, "") || "/";
  return p === "/" || p === "/index.html";
}

function isTrackingNetworkUrl(url) {
  return TRACKING_URL.test(url) || /\/Home\/meta-pixel\.js/i.test(url);
}

function attachTrackingRequestLog(page) {
  const hits = [];
  page.on("request", (request) => {
    const url = request.url();
    if (!isTrackingNetworkUrl(url)) return;
    hits.push({
      url,
      documentPath: documentPathFromRequest(request)
    });
  });
  return hits;
}

function trackingHitsOnGateway(hits) {
  return hits.filter((row) => isGatewayPathname(row.documentPath));
}

function trackingHitsOnLocale(hits, lang) {
  const prefix = `/${lang}/`;
  return hits.filter((row) => String(row.documentPath || "").startsWith(prefix));
}

function gtagConfigs(log) {
  return log.filter((row) => {
    if (row.source !== "dataLayer") return false;
    if (row.command === "config") return true;
    const args = row.args || [];
    return args[0] === "config" || (args[0] && args[0][0] === "config");
  });
}

function pixelInits(log) {
  return log.filter(
    (row) =>
      row.source === "fbq" && Array.isArray(row.args) && row.args[0] === "init"
  );
}

function pixelPageViews(log) {
  return log.filter(
    (row) =>
      row.source === "fbq" &&
      Array.isArray(row.args) &&
      (row.args[0] === "track" || row.args[1] === "PageView")
  );
}

function consentUpdates(log) {
  return log.filter((row) => {
    if (row.source !== "dataLayer") return false;
    if (row.command === "consent") return true;
    const args = row.args || [];
    return args[0] === "consent" || (args[0] && args[0][0] === "consent");
  });
}

function consentState(log) {
  const updates = consentUpdates(log);
  const last = updates[updates.length - 1];
  if (!last) return null;
  const args = last.args || [];
  const payload = args.find((item) => item && typeof item === "object" && !("0" in item) && ("analytics_storage" in item || "ad_storage" in item))
    || (args[0] && args[0][2]);
  return payload || null;
}

async function revealCookieBanner(page) {
  const banner = page.locator("#cookie-consent");
  if (await banner.isVisible().catch(() => false)) return;

  await page.evaluate(() => {
    const doc = document.documentElement;
    const scrollHeight = Math.max(0, doc.scrollHeight - window.innerHeight);
    window.scrollTo(0, Math.max(1, scrollHeight * 0.3));
    window.dispatchEvent(new Event("scroll"));
  });

  await banner.waitFor({ state: "visible" });
}

async function blockCustomerNotifications(page, capture) {
  capture.whatsappUrls = [];
  capture.paymentUrls = [];

  await page.route(WHATSAPP_URL, async (route) => {
    capture.whatsappUrls.push(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: "text/plain",
      body: "whatsapp-blocked-in-tests"
    });
  });

  await page.route(PAYMENTS_URL, async (route) => {
    capture.paymentUrls.push(route.request().url());
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: "blocked-in-tests" })
    });
  });
}

async function stubWhatsAppOpener(page) {
  await page.evaluate(() => {
    window.__SACRAMENTO_TEST_WA__ = [];
    const original = window.sacramentoOpenWhatsApp;
    window.sacramentoOpenWhatsApp = function (phone, text, pendingTab) {
      const url =
        typeof window.sacramentoBuildWhatsAppUrl === "function"
          ? window.sacramentoBuildWhatsAppUrl(phone, text)
          : "";
      window.__SACRAMENTO_TEST_WA__.push({ phone, text, url });
      if (pendingTab && !pendingTab.closed) {
        try {
          pendingTab.close();
        } catch (_) {
          /* ignore */
        }
      }
      return url;
    };
    window.sacramentoOpenWhatsApp.__original = original;
  });
}

async function capturedWhatsApp(page) {
  return page.evaluate(() => window.__SACRAMENTO_TEST_WA__ || []);
}

async function expectImageDecoded(locator) {
  await expect(locator).toBeVisible();
  await locator.evaluate(async (img) => {
    img.loading = "eager";
    if (typeof img.decode === "function") {
      try {
        await img.decode();
      } catch (_) {
        /* broken image still fails the poll below */
      }
    }
  });
  await expect
    .poll(async () => locator.evaluate((img) => Boolean(img.complete && img.naturalWidth > 0)))
    .toBe(true);
}

async function openHome(page, lang = "en") {
  await page.goto(`/${lang}/`);
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  await expect(page.locator("h1[data-translate='hero_title']")).toHaveText(COPY[lang].hero);
}

async function openCabal(page, lang = "en") {
  await page.goto(`/${lang}/actividades/cabal/`);
  await page.locator("#cabalCreateBtn").waitFor();
}

async function openGateway(page) {
  await page.goto("/");
}

async function revealHomeCard(page, card) {
  const more = page.locator("#homeExperiencesMoreBtn");
  await page.locator("#experiences").waitFor();
  if (!(await card.isVisible().catch(() => false))) {
    await expect(more).toBeVisible();
    if ((await more.getAttribute("aria-expanded")) !== "true") {
      await more.click();
    }
  }
  await expect(card).toBeVisible();
  return card;
}

async function revealHomeKayakCard(page) {
  return revealHomeCard(page, page.locator("#home-kayak-card"));
}

async function revealHomeMateCard(page) {
  return revealHomeCard(page, page.locator(".card:has(#home-mateonly-meta-panel)"));
}

async function revealHomeCabalCard(page) {
  return revealHomeCard(page, page.locator("#home-cabal-card"));
}

async function expectLocalizedHome(page, lang) {
  await page.waitForURL(new RegExp(`/${lang}/(?:\\?.*)?(?:#.*)?$`), NAV_READY);
  expect(new URL(page.url()).pathname).toMatch(new RegExp(`^/${lang}/?$`));
  expect(new URL(page.url()).searchParams.has("sacramento_lang")).toBe(false);
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  await expect(page.locator("h1[data-translate='hero_title']")).toHaveText(COPY[lang].hero);
}

async function expectActivityViewLang(page, lang, titleKey, titleText) {
  await page.waitForURL(/\/(Actividades|actividades)\//i, NAV_READY);
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  await expect(page.locator(`[data-translate='${titleKey}']`).first()).toHaveText(titleText);
}

/**
 * Netlify Pretty URL + i18n 301s from feature/seo-improvements.
 * If a click still targets /home or legacy cabal, the browser lands on /en/
 * and language-preserving tests fail — reproducing the DP defect locally.
 */
const LOCALIZED_EXPERIENCE_SLUGS = [
  "cabal",
  "kayak",
  "mate",
  "bike",
  "walkingtour",
  "asado-boat",
  "asado-experience-montevideo",
  "barbot",
  "barbot-brewpub",
  "bodega-boutique",
  "bruma",
  "candombe",
  "chivito",
  "colonia-wellness",
  "experiencia-bodega",
  "food1",
  "fullday-colonia",
  "fullday-punta",
  "golden-mile",
  "golfcart",
  "historic-lasliebres",
  "lasliebres",
  "lasliebres-dining",
  "legado",
  "montevideo-ciudad-vieja",
  "montevideo-city-tour",
  "night-walkingtour",
  "plaza1",
  "private-walkingtour",
  "quinton",
  "romantic",
  "s34-gin",
  "sio",
  "sunset-boat",
  "traslado-plaza-letras",
  "vinos",
  "walking-asado",
  "walking-charco"
];

const NETLIFY_I18N_ALIASES = {
  "/home": "/en/",
  "/home/index": "/en/",
  "/home/index.html": "/en/"
};
for (const slug of LOCALIZED_EXPERIENCE_SLUGS) {
  NETLIFY_I18N_ALIASES[`/actividades/${slug}`] = `/en/actividades/${slug}/`;
  NETLIFY_I18N_ALIASES[`/actividades/${slug}.html`] = `/en/actividades/${slug}/`;
}

async function openExperience(page, slug, lang = "en") {
  await page.goto(`/${lang}/actividades/${slug}/`);
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
}

async function simulateNetlifyI18nRedirects(page) {
  await page.route(
    (url) => {
      let path;
      try {
        path = new URL(url).pathname;
      } catch {
        return false;
      }
      const key = path.replace(/\/+$/, "").toLowerCase() || "/";
      return Object.prototype.hasOwnProperty.call(NETLIFY_I18N_ALIASES, key);
    },
    async (route) => {
      const current = new URL(route.request().url());
      const key = current.pathname.replace(/\/+$/, "").toLowerCase() || "/";
      const destPath = NETLIFY_I18N_ALIASES[key] || "/en/";
      await route.fulfill({
        status: 301,
        headers: {
          location: destPath + current.search + current.hash,
          "content-type": "text/plain"
        },
        body: ""
      });
    }
  );
}

async function choosePromptLanguage(page, lang) {
  const prompt = page.locator("#sacramentoLanguagePrompt");
  await prompt.waitFor();
  await prompt.locator(`[data-lang="${lang}"]`).click();
  await page.waitForURL(new RegExp(`/${lang}/(?:\\?.*)?(?:#.*)?$`));
  await prompt.waitFor({ state: "detached" }).catch(() => {});
}

module.exports = {
  LANG_KEYS,
  COPY,
  NAV_READY,
  isRemotePreview,
  TRACKING_URL,
  CAMPAIGN_SEARCH,
  CAMPAIGN_HASH,
  campaignParamsFromUrl,
  expectCampaignAttribution,
  installTrackingProbe,
  readTrackingLog,
  dismissWelcomeIfPresent,
  seedChosenLanguage,
  seedLanguagePreference,
  attachTrackingRequestLog,
  trackingHitsOnGateway,
  trackingHitsOnLocale,
  isGatewayPathname,
  gtagConfigs,
  pixelInits,
  pixelPageViews,
  consentUpdates,
  consentState,
  blockTracking,
  blockNetlifyPreviewChrome,
  mockPaymentsHealth,
  attachAutomationRoutes,
  patchNavigationToDomContentLoaded,
  revealCookieBanner,
  blockCustomerNotifications,
  stubWhatsAppOpener,
  capturedWhatsApp,
  openHome,
  openCabal,
  LOCALIZED_EXPERIENCE_SLUGS,
  WITHDRAWN_EXPERIENCE_SLUGS,
  isWithdrawnPathname,
  openExperience,
  openGateway,
  revealHomeCard,
  revealHomeKayakCard,
  revealHomeMateCard,
  revealHomeCabalCard,
  expectLocalizedHome,
  expectImageDecoded,
  expectActivityViewLang,
  simulateNetlifyI18nRedirects,
  choosePromptLanguage
};
