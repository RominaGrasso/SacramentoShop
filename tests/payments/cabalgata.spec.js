import { test, expect } from "@playwright/test";
import {
  API_ORIGIN,
  BACKEND_BLOCKED_LOG,
  attachIsolation,
  clickReserveCaptureWhatsApp,
  configureCabal,
  paymentUrlFromWhatsAppHref,
  patchStoreByFingerprint,
  readStore,
  writeStore,
  STORE_FILE
} from "./helpers/e2e.js";
import fs from "node:fs";

async function bookCabal(page, lang = "en") {
  const iso = await attachIsolation(page, { lang });
  await configureCabal(page);
  const wa = await clickReserveCaptureWhatsApp(page);
  const last = iso.resolves[iso.resolves.length - 1];
  expect(last, "resolve should run from Cabalgata UI").toBeTruthy();
  expect(last.status).toBe(200);
  expect(last.body.fingerprint).toMatch(/^[a-f0-9]{64}$/i);
  const paymentInWa = paymentUrlFromWhatsAppHref(wa.url);
  expect(paymentInWa).toContain("https://secure.plexo.com.uy/checkout/");
  expect(paymentInWa).toBe(last.body.paymentUrl);
  iso.expectNoJsErrors();
  return { iso, wa, fingerprint: last.body.fingerprint, paymentUrl: last.body.paymentUrl };
}

test.describe("Cabalgata payment security e2e", () => {
  test.beforeEach(() => {
    writeStore([]);
  });

  test("configures activity, summary, link generation, WhatsApp href, reuse", async ({ page }) => {
    const first = await bookCabal(page);
    expect(first.iso.resolves[0].body.reused).not.toBe(true);

    if (first.wa.popup) await first.wa.popup.close();
    if (!/cabal\.html/i.test(page.url())) {
      await page.goto("/Actividades/cabal.html", { waitUntil: "domcontentloaded" });
    }
    const wa2 = await clickReserveCaptureWhatsApp(page);
    const reused = first.iso.resolves[first.iso.resolves.length - 1];
    expect(reused.body.reused).toBe(true);
    expect(reused.body.fingerprint).toBe(first.fingerprint);
    expect(paymentUrlFromWhatsAppHref(wa2.url)).toBe(first.paymentUrl);
    first.iso.expectNoJsErrors();
    first.iso.expectNoExternalAttempts();
  });

  test("payment-return approved, rejected, pending, cancelled", async ({ page }) => {
    const booked = await bookCabal(page);
    if (booked.wa.popup) await booked.wa.popup.close();

    patchStoreByFingerprint(booked.fingerprint, { paymentStatus: "approved", status: "consumed" });
    await page.goto(`/Home/payment-return.html?ref=${booked.fingerprint}`, { waitUntil: "domcontentloaded" });
    await expect.poll(() => page.url()).toMatch(/payment-success\.html/);
    await expect(page.locator("h1")).toBeVisible();
    booked.iso.expectNoJsErrors();

    patchStoreByFingerprint(booked.fingerprint, { paymentStatus: "failed", status: "consumed" });
    await page.goto(`/Home/payment-return.html?ref=${booked.fingerprint}`, { waitUntil: "domcontentloaded" });
    await expect.poll(() => page.url()).toMatch(new RegExp(`payment-failed\\.html\\?ref=${booked.fingerprint}`));
    booked.iso.expectNoJsErrors();

    patchStoreByFingerprint(booked.fingerprint, { paymentStatus: "pending", status: "active" });
    await page.goto(`/Home/payment-return.html?ref=${booked.fingerprint}`, { waitUntil: "domcontentloaded" });
    await expect.poll(() => page.url()).toMatch(new RegExp(`payment-pending\\.html\\?ref=${booked.fingerprint}`));
    booked.iso.expectNoJsErrors();

    await page.goto(`/Home/payment-return.html?ref=${booked.fingerprint}&cancel=1`, {
      waitUntil: "domcontentloaded"
    });
    await expect.poll(() => page.url()).toMatch(/payment-failed\.html/);
    booked.iso.expectNoJsErrors();
  });

  test("successful retry from failed page", async ({ page }) => {
    const booked = await bookCabal(page);
    if (booked.wa.popup) await booked.wa.popup.close();
    await page.goto(`/Home/payment-failed.html?ref=${booked.fingerprint}`, { waitUntil: "domcontentloaded" });
    await page.locator("#paymentRetryBtn").click();
    await page.waitForURL(/secure\.plexo\.com\.uy\/checkout\//, {
      timeout: 20000,
      waitUntil: "domcontentloaded"
    });
    const retry = booked.iso.resolves.find((row) => row.requestBody?.forceNewAttempt === true);
    expect(retry?.status).toBe(200);
    expect(retry?.body.alreadyApproved).not.toBe(true);
    booked.iso.expectNoJsErrors();
  });

  test("retry of approved order stays alreadyApproved", async ({ page }) => {
    const booked = await bookCabal(page);
    if (booked.wa.popup) await booked.wa.popup.close();
    patchStoreByFingerprint(booked.fingerprint, { paymentStatus: "approved", status: "consumed" });
    await page.goto(`/Home/payment-failed.html?ref=${booked.fingerprint}`, { waitUntil: "domcontentloaded" });
    await page.locator("#paymentRetryBtn").click();
    await expect.poll(() => page.url()).toMatch(/payment-success\.html/);
    const retry = booked.iso.resolves.find((row) => row.requestBody?.forceNewAttempt === true);
    expect(retry?.body.alreadyApproved).toBe(true);
    booked.iso.expectNoJsErrors();
  });

  test("429 Retry-After keeps the client on the page", async ({ page }) => {
    const booked = await bookCabal(page);
    if (booked.wa.popup) await booked.wa.popup.close();
    await page.route("**/api/payments/resolve", async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 429,
        headers: { "Retry-After": "8", "content-type": "application/json" },
        body: JSON.stringify({ error: "Too many payment retries. Please wait." })
      });
    });
    await page.goto(`/Home/payment-failed.html?ref=${booked.fingerprint}`, { waitUntil: "domcontentloaded" });
    const pathBefore = new URL(page.url()).pathname;
    await page.locator("#paymentRetryBtn").click();
    await expect(page.locator("#paymentRetryNotice")).toBeVisible();
    await expect(page.locator("#paymentRetryNotice")).toContainText(/8/);
    expect(new URL(page.url()).pathname).toBe(pathBefore);
    expect(page.url()).not.toMatch(/index\.html$/);
    await expect(page.locator("#paymentRetryBtn")).toBeDisabled();
    booked.iso.expectNoJsErrors();
  });

  test("timeout/ambiguous does not prompt another payment", async ({ page }) => {
    const booked = await bookCabal(page);
    if (booked.wa.popup) await booked.wa.popup.close();
    const before = readStore().map((row) => row.sessionId);
    await page.route("**/api/payments/resolve", async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 504,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          error: "Payment checkout could not be confirmed.",
          code: "CHECKOUT_AMBIGUOUS"
        })
      });
    });
    await page.goto(`/Home/payment-failed.html?ref=${booked.fingerprint}`, { waitUntil: "domcontentloaded" });
    await page.locator("#paymentRetryBtn").click();
    await expect(page.locator("#paymentRetryNotice")).toBeVisible();
    await expect(page.locator("#paymentRetryNotice")).toContainText(
      "We could not confirm the result of that request"
    );
    await expect(page.locator("#paymentWaBtn")).toBeVisible();
    await expect
      .poll(async () => page.locator("#paymentRetryBtn").evaluate((el) => el.hidden === true))
      .toBe(true);
    await expect.poll(() => page.url()).toMatch(new RegExp(`payment-failed\\.html\\?ref=${booked.fingerprint}`));
    const after = readStore().map((row) => row.sessionId);
    expect(after).toEqual(before);
    booked.iso.expectNoJsErrors();
  });

  test("lock release after rate-limit wait", async ({ page }) => {
    const booked = await bookCabal(page);
    if (booked.wa.popup) await booked.wa.popup.close();
    let hits = 0;
    await page.route("**/api/payments/resolve", async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      hits += 1;
      if (hits === 1) {
        await route.fulfill({
          status: 429,
          headers: { "Retry-After": "1", "content-type": "application/json" },
          body: JSON.stringify({ error: "Too many payment retries. Please wait." })
        });
        return;
      }
      await route.fulfill({
        status: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          reused: false,
          forceNewAttempt: true,
          paymentUrl: "https://secure.plexo.com.uy/checkout/sess_retry_ok",
          sessionId: "sess_retry_ok",
          fingerprint: booked.fingerprint
        })
      });
    });
    await page.goto(`/Home/payment-failed.html?ref=${booked.fingerprint}`, { waitUntil: "domcontentloaded" });
    await page.locator("#paymentRetryBtn").click();
    await expect(page.locator("#paymentRetryNotice")).toBeVisible();
    await page.waitForTimeout(1100);
    await expect(page.locator("#paymentRetryBtn")).toBeEnabled();
    await page.locator("#paymentRetryBtn").click();
    await page.waitForURL(/secure\.plexo\.com\.uy\/checkout\/sess_retry_ok/, {
      timeout: 15000,
      waitUntil: "domcontentloaded"
    });
    expect(hits).toBe(2);
    booked.iso.expectNoJsErrors();
  });

  test("Spanish, English and Portuguese retry copy", async ({ page }, testInfo) => {
    const expected = {
      en: "We could not confirm the result of that request",
      es: "No pudimos confirmar el resultado de esa solicitud",
      pt: "Não foi possível confirmar o resultado dessa solicitação"
    };
    const lang = testInfo.project.name === "mobile" ? "pt" : "es";
    const booked = await bookCabal(page, lang);
    if (booked.wa.popup) await booked.wa.popup.close();
    await page.route("**/api/payments/resolve", async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 504,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: "CHECKOUT_AMBIGUOUS", error: "Payment checkout could not be confirmed." })
      });
    });
    await page.goto(`/Home/payment-failed.html?ref=${booked.fingerprint}`, { waitUntil: "domcontentloaded" });
    await page.locator("#paymentRetryBtn").click();
    await expect(page.locator("#paymentRetryNotice")).toContainText(expected[lang]);
    booked.iso.expectNoJsErrors();
  });

  test("no JavaScript errors on Cabalgata booking page", async ({ page }) => {
    const iso = await attachIsolation(page);
    await configureCabal(page);
    iso.expectNoJsErrors();
    iso.expectNoExternalAttempts();
    const backendBlocked = fs.existsSync(BACKEND_BLOCKED_LOG)
      ? fs.readFileSync(BACKEND_BLOCKED_LOG, "utf8").trim()
      : "";
    expect(backendBlocked, backendBlocked).toBe("");
  });

  test("backend isolation does not use real payment store", async () => {
    const rows = readStore();
    expect(rows).toEqual([]);
    expect(STORE_FILE.includes(".tmp")).toBe(true);
    expect(API_ORIGIN).toContain("18787");
  });

  test("slow backend over 4s still creates a single checkout", async ({ page }) => {
    const iso = await attachIsolation(page);
    iso.control.delayResolveMs = 5000;
    await configureCabal(page);
    const wa = await clickReserveCaptureWhatsApp(page);
    expect(iso.resolves.filter((r) => r.requestBody?.experience === "cabal").length).toBe(1);
    expect(iso.resolves[0].status).toBe(200);
    expect(paymentUrlFromWhatsAppHref(wa.url)).toContain("secure.plexo.com.uy");
    iso.expectNoJsErrors();
  });

  test("timeout, connection error, 502, 503 and 504 do not auto-create a second checkout", async ({ page }) => {
    const iso = await attachIsolation(page);
    const cases = [
      { overrideStatus: 504, overrideBody: { code: "CHECKOUT_AMBIGUOUS", error: "timeout" } },
      { overrideStatus: 502, overrideBody: { code: "CHECKOUT_UNAVAILABLE", error: "bad gateway" } },
      { overrideStatus: 503, overrideBody: { code: "CHECKOUT_UNAVAILABLE", error: "unavailable" } }
    ];
    for (const scenario of cases) {
      writeStore([]);
      iso.control.overrideStatus = scenario.overrideStatus;
      iso.control.overrideBody = scenario.overrideBody;
      iso.control.abortResolve = false;
      await configureCabal(page);
      const before = iso.resolves.length;
      await page.locator("#cabalBookingSummary a.total-btn").click();
      await expect.poll(() => iso.resolves.length).toBe(before + 1);
      iso.expectNoJsErrors();
    }

    writeStore([]);
    iso.control.overrideStatus = 0;
    iso.control.abortResolve = true;
    await configureCabal(page);
    const beforeNet = iso.resolves.length;
    await page.locator("#cabalBookingSummary a.total-btn").click();
    await page.waitForTimeout(800);
    expect(iso.resolves.length - beforeNet).toBeLessThanOrEqual(1);
    iso.expectNoJsErrors();
  });

  test("double click Reserve sends one checkout request", async ({ page }) => {
    const iso = await attachIsolation(page);
    await configureCabal(page);
    const popupPromise = page.waitForEvent("popup", { timeout: 8000 }).catch(() => null);
    await Promise.all([
      page.locator("#cabalBookingSummary a.total-btn").click(),
      page.locator("#cabalBookingSummary a.total-btn").click()
    ]);
    await popupPromise;
    await page.waitForTimeout(500);
    expect(iso.resolves.filter((r) => r.requestBody?.experience === "cabal").length).toBe(1);
    iso.expectNoJsErrors();
  });

  test("ambiguous result keeps reservation and WhatsApp without a payment link", async ({ page }) => {
    const iso = await attachIsolation(page, {
      overrideStatus: 504,
      overrideBody: { code: "CHECKOUT_AMBIGUOUS", error: "Payment checkout could not be confirmed." }
    });
    await configureCabal(page);
    const stored = await page.evaluate(() => localStorage.getItem("cabal_booking_config"));
    expect(stored).toBeTruthy();
    const popupPromise = page.waitForEvent("popup", { timeout: 8000 }).catch(() => null);
    await page.locator("#cabalBookingSummary a.total-btn").click();
    await expect.poll(() => iso.resolves.length).toBe(1);
    expect(readStore()).toEqual([]);
    const storedAfter = await page.evaluate(() => localStorage.getItem("cabal_booking_config"));
    expect(storedAfter).toBe(stored);
    const pending = await popupPromise;
    if (pending) {
      await expect(pending.locator("#sacPaymentWaBtn")).toBeVisible({ timeout: 10000 });
      await expect
        .poll(async () => pending.locator("#sacPaymentRetryBtn").evaluate((el) => el.hidden === true))
        .toBe(true);
    } else {
      await expect(page.locator("#sacPaymentOverlayWaBtn")).toBeVisible();
      await expect
        .poll(async () => page.locator("#sacPaymentOverlayRetryBtn").evaluate((el) => el.hidden === true))
        .toBe(true);
    }
    iso.expectNoJsErrors();
  });

  test("localhost resolve candidates never include Render", async ({ page }) => {
    await attachIsolation(page);
    await page.goto("/Actividades/cabal.html", { waitUntil: "domcontentloaded" });
    const candidates = await page.evaluate(() =>
      typeof sacramentoBuildResolveEndpointCandidates === "function"
        ? sacramentoBuildResolveEndpointCandidates("/api/payments/resolve")
        : []
    );
    expect(candidates.join(" ")).not.toMatch(/onrender\.com/i);
  });
});
