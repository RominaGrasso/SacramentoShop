const { test, expect } = require("./fixtures");
const {
  seedChosenLanguage,
  seedLanguagePreference,
  openCabal,
  stubWhatsAppOpener,
  capturedWhatsApp
} = require("./helpers/site");
const {
  CHECKOUT_URL,
  interceptPayments,
  startCabalReserve,
  expectPaymentOutcomePage
} = require("./helpers/payments");

const LOCALES = ["en", "es", "pt"];

function originOf(page) {
  return new URL(page.url()).origin;
}

test.describe("Pending-tab static assets", () => {
  for (const lang of LOCALES) {
    test(`localized cabalgata ${lang} uses origin-root CSS and logo`, async ({ page }) => {
      await seedChosenLanguage(page, lang);
      await openCabal(page, lang);
      const assets = await page.evaluate(() => sacramentoBuildReservePendingTabAssets());
      const origin = originOf(page);
      expect(assets.stylesHref).toBe(`${origin}/Styles/styles.css`);
      expect(assets.logoSrc).toBe(`${origin}/Assets/images/sacramento-logo-new.svg`);
      expect(assets.stylesHref).not.toMatch(/\/(en|es|pt)\//);
      expect(assets.logoSrc).not.toMatch(/\/actividades\//i);
    });
  }

  test("legacy Actividades/cabal.html uses the same origin-root assets", async ({ page }) => {
    await seedLanguagePreference(page, { lang: "en", chosen: true, cookies: "accepted" });
    await page.goto("/Actividades/cabal.html");
    await page.locator("#cabalCreateBtn").waitFor();
    const assets = await page.evaluate(() => sacramentoBuildReservePendingTabAssets());
    const origin = originOf(page);
    expect(assets.stylesHref).toBe(`${origin}/Styles/styles.css`);
    expect(assets.logoSrc).toBe(`${origin}/Assets/images/sacramento-logo-new.svg`);
  });
});

test.describe("Cabalgata payment flow (mocked)", () => {
  test("opens the waiting tab with CSS and logo, then uses the checkout URL in WhatsApp", async ({
    page
  }) => {
    test.setTimeout(45_000);
    let releaseResolve;
    const gate = new Promise((resolve) => {
      releaseResolve = resolve;
    });
    const capture = await interceptPayments(page, {
      resolveBody: { paymentUrl: CHECKOUT_URL },
      onResolve: () => gate
    });
    await seedChosenLanguage(page, "en");
    await openCabal(page, "en");
    await stubWhatsAppOpener(page);

    const popupPromise = await startCabalReserve(page);
    const popup = await popupPromise;
    await expect.poll(async () => popup.content()).toMatch(/page-sac-reserve-pending/);
    const waitingHtml = await popup.content();
    const origin = originOf(page);
    expect(waitingHtml).toContain(`${origin}/Styles/styles.css`);
    expect(waitingHtml).toContain(`${origin}/Assets/images/sacramento-logo-new.svg`);

    const cssOk = await page.request.get(`${origin}/Styles/styles.css`);
    const logoOk = await page.request.get(`${origin}/Assets/images/sacramento-logo-new.svg`);
    expect(cssOk.ok()).toBeTruthy();
    expect(logoOk.ok()).toBeTruthy();

    releaseResolve();
    await expect.poll(async () => (await capturedWhatsApp(page)).length).toBeGreaterThan(0);
    const wa = (await capturedWhatsApp(page))[0];
    expect(wa.text).toContain(CHECKOUT_URL);
    expect(capture.resolvePosts.length).toBeGreaterThan(0);
    const posted = capture.resolvePosts[0].payload;
    expect(posted.experience).toBe("cabal");
    expect(posted.amount).toBeGreaterThan(0);
    expect(posted.currency).toBe("USD");
  });

  test("rejected resolve falls back to the WhatsApp instructions copy", async ({ page }) => {
    await interceptPayments(page, { resolveStatus: 503, resolveBody: { error: "mocked" } });
    await seedChosenLanguage(page, "es");
    await openCabal(page, "es");
    await stubWhatsAppOpener(page);
    const popupPromise = await startCabalReserve(page);
    await popupPromise;
    await expect.poll(async () => (await capturedWhatsApp(page)).length).toBeGreaterThan(0);
    const wa = (await capturedWhatsApp(page))[0];
    expect(wa.text).toMatch(/instrucciones de pago|payment instructions|instruções de pagamento/i);
    expect(wa.text).not.toContain(CHECKOUT_URL);
  });

  test("legacy cabalgata still posts resolve to the payments API and not a localized path", async ({
    page
  }) => {
    const capture = await interceptPayments(page, { resolveBody: { paymentUrl: CHECKOUT_URL } });
    await seedChosenLanguage(page, "pt");
    await page.goto("/Actividades/cabal.html");
    await page.locator("#cabalCreateBtn").waitFor();
    await stubWhatsAppOpener(page);
    const popupPromise = await startCabalReserve(page);
    await popupPromise;
    await expect.poll(() => capture.resolvePosts.length).toBeGreaterThan(0);
    expect(capture.resolvePosts[0].url).toMatch(/\/api\/payments\/resolve/);
    expect(capture.resolvePosts[0].url).not.toMatch(/\/(en|es|pt)\//);
  });
});

test.describe("Confirmation URL construction", () => {
  test("canonical confirmation page lives at /Home/payment-success.html", async ({ request }) => {
    const res = await request.get("/Home/payment-success.html");
    expect(res.ok()).toBeTruthy();
    const html = await res.text();
    expect(html).toMatch(/page-payment-success/);
  });

  test("localized cabalgata resolves confirmation to origin /Home/payment-success.html", async ({
    page
  }) => {
    await seedChosenLanguage(page, "en");
    await openCabal(page, "en");
    const built = await page.evaluate(() => sacramentoPaymentSuccessPageUrl());
    const parsed = new URL(built);
    expect(parsed.origin).toBe(originOf(page));
    expect(parsed.pathname).toBe("/Home/payment-success.html");
  });

  test("legacy cabalgata resolves confirmation to origin /Home/payment-success.html", async ({
    page
  }) => {
    await seedChosenLanguage(page, "en");
    await page.goto("/Actividades/cabal.html");
    await page.locator("#cabalCreateBtn").waitFor();
    const built = await page.evaluate(() => sacramentoPaymentSuccessPageUrl());
    const parsed = new URL(built);
    expect(parsed.origin).toBe(originOf(page));
    expect(parsed.pathname).toBe("/Home/payment-success.html");
  });

  test("retry after alreadyApproved navigates the pending tab to /Home/payment-success.html", async ({
    page
  }) => {
    await interceptPayments(page, {
      resolveBody: { alreadyApproved: true, paymentStatus: "approved" }
    });
    await seedChosenLanguage(page, "en");
    await openCabal(page, "en");
    const result = await page.evaluate(async () => {
      const navigations = [];
      const pendingTab = {
        closed: false,
        location: {
          set href(value) {
            navigations.push(value);
          },
          get href() {
            return navigations[navigations.length - 1] || "";
          }
        }
      };
      sacramentoStorePaymentRetryContext({
        dynamicPayment: {
          enabled: true,
          endpoint: "/api/payments/resolve",
          experienceId: "cabal",
          currency: "USD"
        },
        bodyPayload: { experience: "cabal", amount: 40, currency: "USD" },
        pendingTab,
        uniqueCandidates: [`${window.location.origin}/api/payments/resolve`],
        whatsappPhone: "59898945542",
        whatsappMessage: "retry-test",
        lastPaymentUrl: ""
      });
      await sacramentoRetryPaymentLinkFromPendingTab();
      return {
        navigations,
        successUrl: sacramentoPaymentSuccessPageUrl()
      };
    });
    expect(result.successUrl).toBe(`${originOf(page)}/Home/payment-success.html`);
    expect(result.navigations).toEqual([result.successUrl]);
    const res = await page.request.get(result.successUrl);
    expect(res.ok()).toBeTruthy();
    expect(await res.text()).toMatch(/page-payment-success/);
  });
});

test.describe("Payment return pages (mocked, /Home)", () => {
  test("approved result routes to payment-success.html", async ({ page }) => {
    const capture = await interceptPayments(page, {
      resultBody: { paymentStatus: "approved" }
    });
    await seedChosenLanguage(page, "en");
    await page.goto("/Home/payment-return.html?ref=poc-approved");
    await expectPaymentOutcomePage(page, "success");
    expect(capture.resultGets.some((url) => /ref=poc-approved/.test(url))).toBe(true);
    expect(capture.resolvePosts).toEqual([]);
  });

  test("pending result routes to payment-pending.html", async ({ page }) => {
    const capture = await interceptPayments(page, {
      resultBody: { paymentStatus: "pending" }
    });
    await seedChosenLanguage(page, "en");
    await page.goto("/Home/payment-return.html?ref=poc-pending");
    await expectPaymentOutcomePage(page, "pending", { ref: "poc-pending" });
    expect(capture.resultGets.some((url) => /ref=poc-pending/.test(url))).toBe(true);
  });

  test("rejected result routes to payment-failed.html", async ({ page }) => {
    const capture = await interceptPayments(page, {
      resultBody: { paymentStatus: "failed" }
    });
    await seedChosenLanguage(page, "en");
    await page.goto("/Home/payment-return.html?ref=poc-failed");
    await expectPaymentOutcomePage(page, "failed", { ref: "poc-failed" });
    expect(capture.resultGets.some((url) => /ref=poc-failed/.test(url))).toBe(true);
  });

  test("cancelled query routes to payment-failed.html without calling Plexo checkout", async ({
    page
  }) => {
    const capture = await interceptPayments(page, {
      resultBody: { paymentStatus: "approved" }
    });
    await seedChosenLanguage(page, "en");
    await page.goto("/Home/payment-return.html?ref=poc-cancel&cancel=1");
    await expectPaymentOutcomePage(page, "failed", { ref: "poc-cancel" });
    expect(capture.resultGets).toEqual([]);
    expect(capture.resolvePosts).toEqual([]);
  });
});

test.describe("Resolve already-approved (first attempt)", () => {
  test("returns no checkout URL and uses the WhatsApp fallback", async ({ page }) => {
    await interceptPayments(page, { resolveBody: { alreadyApproved: true, paymentStatus: "approved" } });
    await seedChosenLanguage(page, "pt");
    await openCabal(page, "pt");
    await stubWhatsAppOpener(page);
    const popupPromise = await startCabalReserve(page);
    await popupPromise;
    await expect.poll(async () => (await capturedWhatsApp(page)).length).toBeGreaterThan(0);
    const wa = (await capturedWhatsApp(page))[0];
    expect(wa.text).not.toContain(CHECKOUT_URL);
    expect(wa.text).toMatch(/instruções de pagamento|payment instructions|instrucciones de pago/i);
  });
});
