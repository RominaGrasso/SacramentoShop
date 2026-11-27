const LANG_KEYS = {
  selected: "selectedLanguage",
  chosen: "sacramentoLanguageChosen",
  welcome: "sacramentoWelcomeSeen",
  cookies: "sacramentoCookieConsent",
  cabal: "cabal_booking_config"
};

const COPY = {
  en: {
    hero: "Discover Colonia Like a Local",
    cabalHeading: "About this experience",
    waIntro: "Hello! I'd like to book the horseback riding experience:"
  },
  es: {
    hero: "Descubrí Colonia como un local",
    cabalHeading: "Sobre esta experiencia",
    waIntro: "¡Hola! Quiero reservar la cabalgata:"
  },
  pt: {
    hero: "Descubra Colonia",
    cabalHeading: "Sobre a experiência",
    waIntro: "Olá! Quero reservar o passeio a cavalo:"
  }
};

async function dismissWelcomeIfPresent(page) {
  const welcome = page.locator("#sacramentoWelcomeModal [data-welcome-dismiss]");
  if (await welcome.isVisible().catch(() => false)) {
    await welcome.click();
    await page.locator("#sacramentoWelcomeModal").waitFor({ state: "detached" });
  }
}

async function seedChosenLanguage(page, lang) {
  await page.addInitScript(
    ({ lang, LANG_KEYS }) => {
      localStorage.setItem(LANG_KEYS.selected, lang);
      localStorage.setItem(LANG_KEYS.chosen, "1");
      localStorage.setItem(LANG_KEYS.welcome, "1");
      localStorage.setItem(LANG_KEYS.cookies, "accepted");
    },
    { lang, LANG_KEYS }
  );
}

const TRACKING_URL =
  /googletagmanager\.com|google-analytics\.com|analytics\.google\.com|doubleclick\.net|googleadservices\.com|facebook\.com\/tr|connect\.facebook\.net|meta\.com\/tr/i;

const WHATSAPP_URL = /wa\.me|api\.whatsapp\.com/i;
const PAYMENTS_URL = /\/api\/payments\/|sacramento-payments/i;

async function blockTracking(page) {
  await page.route(TRACKING_URL, async (route) => {
    await route.fulfill({
      status: 204,
      contentType: "text/plain",
      body: ""
    });
  });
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

async function openHome(page) {
  await page.goto("/Home/index.html");
  await page.locator("h1[data-translate='hero_title']").waitFor();
}

async function openCabal(page) {
  await page.goto("/Actividades/cabal.html");
  await page.locator("#cabalCreateBtn").waitFor();
}

async function choosePromptLanguage(page, lang) {
  const prompt = page.locator("#sacramentoLanguagePrompt");
  await prompt.waitFor();
  await prompt.locator(`[data-lang="${lang}"]`).click();
  await prompt.waitFor({ state: "detached" });
}

module.exports = {
  LANG_KEYS,
  COPY,
  TRACKING_URL,
  dismissWelcomeIfPresent,
  seedChosenLanguage,
  blockTracking,
  revealCookieBanner,
  blockCustomerNotifications,
  stubWhatsAppOpener,
  capturedWhatsApp,
  openHome,
  openCabal,
  choosePromptLanguage
};
