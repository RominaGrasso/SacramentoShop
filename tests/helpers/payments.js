const { expect } = require("@playwright/test");

const CHECKOUT_URL = "https://checkout.example.test/pay/cabal-regression";

const PAYMENT_PAGES = {
  success: {
    path: /\/home\/payment-success(?:\.html)?$/i,
    bodyClass: "page-payment-success",
    title: /payment confirmed/i
  },
  pending: {
    path: /\/home\/payment-pending(?:\.html)?$/i,
    bodyClass: "page-payment-pending",
    title: /payment pending/i
  },
  failed: {
    path: /\/home\/payment-failed(?:\.html)?$/i,
    bodyClass: "page-payment-failed",
    title: /payment not completed/i
  }
};

function isPaymentReturnUrl(url) {
  return /\/home\/payment-return(?:\.html)?(?:[/?#]|$)/i.test(String(url || ""));
}

async function expectPaymentOutcomePage(page, outcome, { ref } = {}) {
  const spec = PAYMENT_PAGES[outcome];
  await page.waitForURL((url) => spec.path.test(url.pathname) && !isPaymentReturnUrl(url.href));
  const parsed = new URL(page.url());
  expect(isPaymentReturnUrl(parsed.href)).toBe(false);
  expect(parsed.pathname).toMatch(spec.path);
  const bodyClass = (await page.locator("body").getAttribute("class")) || "";
  const tokens = bodyClass.split(/\s+/).filter(Boolean);
  expect(tokens).toContain(spec.bodyClass);
  expect(tokens).not.toContain("page-payment-return");
  await expect(page.locator("h1.payment-result__title")).toBeVisible();
  await expect(page.locator("h1.payment-result__title")).toHaveText(spec.title);
  if (ref) {
    expect(parsed.searchParams.get("ref")).toBe(ref);
  }
}

async function interceptPayments(page, options = {}) {
  const capture = {
    resolvePosts: [],
    resultGets: [],
    checkoutNavigations: []
  };

  const fulfill = async (route) => {
    const request = route.request();
    const url = request.url();
    const method = request.method();

    if (/plexo-client-hints/i.test(url)) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: "{}"
      });
      return;
    }

    if (/\/api\/payments\/result/i.test(url) && method === "GET") {
      capture.resultGets.push(url);
      const body =
        typeof options.resultBody === "function" ? options.resultBody(request) : options.resultBody || {};
      await route.fulfill({
        status: options.resultStatus || 200,
        contentType: "application/json",
        body: JSON.stringify(body)
      });
      return;
    }

    if (/\/api\/payments\/resolve/i.test(url) && method === "POST") {
      let payload = null;
      try {
        payload = request.postDataJSON();
      } catch {
        payload = request.postData();
      }
      capture.resolvePosts.push({ url, payload });
      if (typeof options.onResolve === "function") {
        await options.onResolve();
      }
      const body =
        typeof options.resolveBody === "function"
          ? options.resolveBody(request)
          : options.resolveBody || { paymentUrl: CHECKOUT_URL };
      await route.fulfill({
        status: options.resolveStatus || 200,
        contentType: "application/json",
        body: JSON.stringify(body)
      });
      return;
    }

    if (/\/api\/payments\//i.test(url)) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: "{}"
      });
      return;
    }

    await route.continue();
  };

  await page.route(/\/api\/payments\//i, fulfill);
  await page.route(/localhost:8787/i, fulfill);
  await page.route(/127\.0\.0\.1:8787/i, fulfill);
  await page.route(/sacramento-payments-test\.onrender\.com/i, fulfill);

  return capture;
}

async function startCabalReserve(page) {
  await page.locator("#cabalCreateBtn").click();
  const dialog = page.locator("#popupCabalBooking");
  await dialog.waitFor({ state: "visible" });
  await page.locator("#saveCabalBooking").click();
  await dialog.waitFor({ state: "hidden" }).catch(() => {});
  const popupPromise = page.waitForEvent("popup");
  await page.locator("#cabalBookingSummary a.total-btn").click();
  return popupPromise;
}

module.exports = {
  CHECKOUT_URL,
  PAYMENT_PAGES,
  interceptPayments,
  startCabalReserve,
  isPaymentReturnUrl,
  expectPaymentOutcomePage
};
